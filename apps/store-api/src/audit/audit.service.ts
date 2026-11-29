import { Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { Prisma, UserRole } from '@prisma/client';
import { AuditRepository, type FindAuditLogsParams } from './audit.repository';
import { AuditLogEntity, type AuditRefEntity } from './entities';
import { collectRefIds, type AuditRefId, type AuditRefType } from './audit-refs';
import { sanitizeForAudit } from './audit.sanitize';
import type { Paginated } from '../common/pagination';

/** A looked-up name, keyed `type:id`; `undefined` = looked up and not found. */
type ResolvedName = { name: string; deleted: boolean };

/** One entry to record. Everything but `action` is optional — see the model. */
export interface RecordAuditParams {
  /** Who. Omitted for system actions (cron, payment callback). */
  actorId?: string | null;
  /** Pre-resolved actor identity — skips the lookup when the caller already has it. */
  actorEmail?: string | null;
  actorRole?: UserRole | null;
  /** Verb-shaped and stable, e.g. `product.update`. */
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  summary?: string | null;
  /** Changed fields only. Sanitised again here — never trust the caller. */
  diff?: unknown;
  ip?: string | null;
  userAgent?: string | null;
}

@Injectable()
export class AuditService {
  constructor(
    private readonly repository: AuditRepository,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(AuditService.name);
  }

  /**
   * Write one audit entry (TASK-318).
   *
   * NEVER THROWS. The mutation this describes has already committed by the time
   * we get here; letting a failed log write turn a successful price change into
   * a 500 would mean the operator retries an action that already happened. The
   * failure is logged at error level instead, where an operator can alert on it
   * — a silently empty audit log is its own incident, and this is the line that
   * makes it visible.
   *
   * `diff` is sanitised here even when the caller already sanitised it: this is
   * the last line before the row is written, and "the caller definitely did it"
   * is how secrets end up in logs.
   */
  async record(params: RecordAuditParams): Promise<void> {
    try {
      let actorEmail = params.actorEmail ?? null;
      let actorRole = params.actorRole ?? null;

      if (params.actorId && (!actorEmail || !actorRole)) {
        const snapshot = await this.repository.findActorSnapshot(params.actorId);
        actorEmail = actorEmail ?? snapshot?.email ?? null;
        actorRole = actorRole ?? snapshot?.role ?? null;
      }

      const diff = sanitizeForAudit(params.diff);

      await this.repository.create({
        actorId: params.actorId ?? null,
        actorEmail,
        actorRole,
        action: params.action,
        entityType: params.entityType ?? null,
        entityId: params.entityId ?? null,
        summary: params.summary ?? null,
        diff: diff === undefined ? undefined : (diff as Prisma.InputJsonValue),
        ip: params.ip ?? null,
        userAgent: params.userAgent ?? null,
      });
    } catch (err) {
      this.logger.error(
        { event: 'audit.writeFailed', action: params.action, err },
        'Failed to write audit log entry',
      );
    }
  }

  /**
   * Paginated read for the admin log viewer, each entry with the names of the
   * records it refers to (TASK-2534).
   */
  async findMany(params: FindAuditLogsParams): Promise<Paginated<AuditLogEntity>> {
    const { entries, total } = await this.repository.findMany(params);
    const refIds = entries.map((entry) => collectRefIds(entry));
    const names = await this.resolveRefNames(refIds.flat());

    return {
      items: entries.map((entry, index) =>
        AuditLogEntity.fromPrisma(entry, this.toRefs(refIds[index], names)),
      ),
      meta: {
        total,
        page: params.page,
        limit: params.limit,
        totalPages: Math.ceil(total / params.limit),
      },
    };
  }

  /**
   * Names for every id of a page: ONE query per type, run in parallel — at most
   * one per {@link AuditRefType}, never one per row. Keyed `type:id`; a type
   * whose lookup failed is absent (an unknown is not «deleted»), so the log
   * still opens and those ids stay technical in the panel.
   */
  private async resolveRefNames(
    refs: AuditRefId[],
  ): Promise<Map<string, ResolvedName | undefined> | null> {
    const idsByType = new Map<AuditRefType, Set<string>>();
    for (const ref of refs) {
      const ids = idsByType.get(ref.type) ?? new Set<string>();
      ids.add(ref.id);
      idsByType.set(ref.type, ids);
    }
    if (idsByType.size === 0) {
      return null;
    }

    const failed = new Set<AuditRefType>();
    const results = await Promise.all(
      [...idsByType].map(async ([type, ids]) => {
        try {
          return { type, rows: await this.repository.findRefNames(type, [...ids]) };
        } catch (err) {
          failed.add(type);
          this.logger.warn(
            { event: 'audit.refNamesFailed', type, err },
            'Failed to resolve audit entry names',
          );
          return { type, rows: [] };
        }
      }),
    );

    const names = new Map<string, ResolvedName | undefined>();
    for (const { type, rows } of results) {
      if (failed.has(type)) continue;
      const found = new Map(rows.map((row) => [row.id, row]));
      for (const id of idsByType.get(type) ?? []) {
        const row = found.get(id);
        names.set(`${type}:${id}`, row && { name: row.name, deleted: row.deleted });
      }
    }
    return names;
  }

  /** An entry's refs: found → its name; looked up and missing → gone (`deleted`). */
  private toRefs(
    refs: AuditRefId[],
    names: Map<string, ResolvedName | undefined> | null,
  ): AuditRefEntity[] {
    if (!names) return [];
    const result: AuditRefEntity[] = [];
    for (const ref of refs) {
      const key = `${ref.type}:${ref.id}`;
      if (!names.has(key)) continue; // its lookup failed
      const found = names.get(key);
      result.push({
        type: ref.type,
        id: ref.id,
        name: found?.name ?? null,
        deleted: found ? found.deleted : true,
      });
    }
    return result;
  }

  /**
   * Who did `action` last to each of `entityIds` (TASK-1830), as `{ id, name }` — the
   * actor line of an admin list («видалено … · Олена К.»). `name` is «first last» from
   * the user record, or `null` when the user has no name or is gone: the email the log
   * recorded is deliberately NOT a fallback — it would show another employee's address
   * to colleagues — so the client labels a nameless actor neutrally («співробітник»).
   * An entity with no person on record (never logged, or only system actions) is
   * absent from the map.
   *
   * Reads the action log rather than a column on the entity on purpose: the log is
   * already the record of who did what, and it survives the account being deleted.
   */
  async findLatestActors(
    action: string,
    entityType: string,
    entityIds: string[],
  ): Promise<Map<string, { id: string; name: string | null }>> {
    const actors = await this.repository.findLatestActors(action, entityType, entityIds);
    const result = new Map<string, { id: string; name: string | null }>();
    for (const [entityId, actor] of actors) {
      const fullName = [actor.firstName, actor.lastName]
        .map((part) => part?.trim())
        .filter(Boolean)
        .join(' ');
      result.set(entityId, { id: actor.actorId, name: fullName || null });
    }
    return result;
  }
}
