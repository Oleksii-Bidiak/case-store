import { Injectable } from '@nestjs/common';
import { AuditLog, Prisma, UserRole } from '@prisma/client';
import { formatOrderNumber } from '../common/utils';
import { PrismaService } from '../prisma';
import { AUDIT_LOG_SORT_FIELDS } from './dto/audit-log-query.dto';
import type { AuditRefType } from './audit-refs';

/** Row shape written to `audit_log`. Every field except `action` is optional —
 *  a system action has no actor, a login has no entity, a delete has no diff. */
export interface CreateAuditLogInput {
  actorId?: string | null;
  actorEmail?: string | null;
  actorRole?: UserRole | null;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  summary?: string | null;
  diff?: Prisma.InputJsonValue;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * The person behind the latest entry of an action on an entity (TASK-1830). No email:
 * the admin list shows who did it to colleagues who may not see each other's addresses,
 * so the email the entry recorded is never part of this read.
 */
export interface LatestAuditActor {
  actorId: string;
  /** From the user record as it is now; null when unset or the user is gone. */
  firstName: string | null;
  lastName: string | null;
}

/** A referenced record's display name (TASK-2534). */
export interface AuditRefName {
  id: string;
  name: string;
  /** Soft-deleted — the name is kept. */
  deleted: boolean;
}

const NAME = { id: true, name: true } as const;
const TITLE = { id: true, title: true } as const;
const titleAsName = (row: { id: string; title: string }) => ({ id: row.id, name: row.title });

function personName(firstName: string | null, lastName: string | null): string | null {
  const full = [firstName, lastName]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return full || null;
}

/** `#7C1E4B2A` — a return's number as the panel prints it. */
const shortNumber = (id: string) => `#${id.slice(0, 8).toUpperCase()}`;

/** Filters for the admin log viewer. */
export interface FindAuditLogsParams {
  page: number;
  limit: number;
  actorId?: string;
  /** The role recorded ON THE ENTRY, not the actor's role today (TASK-430). */
  actorRole?: UserRole;
  action?: string;
  entityType?: string;
  entityId?: string;
  from?: Date;
  to?: Date;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

/**
 * Translate the requested sort into a Prisma `orderBy` (TASK-356).
 *
 * The unknown-field fallback duplicates the DTO's `@IsIn` on purpose: the DTO
 * guards the HTTP boundary, this guards every other caller, and a `sortBy`
 * string reaching Prisma unchecked is a query-shape injection.
 *
 * The trailing keys are what make paging honest. `action` has a few dozen
 * distinct values across a log with millions of rows, so under LIMIT/OFFSET
 * nearly every page boundary falls inside a tie group — and within a tie
 * Postgres promises no order, so the same entry can show up on two pages while
 * another is skipped entirely. On an append-only record of who did what, a row
 * that silently fails to appear is the worst failure this file has. `createdAt`
 * breaks the tie (an actor's entries still read as a timeline), then `id`,
 * because `createdAt` is not unique either: one request writes several entries
 * within the same millisecond.
 *
 * Note the cost: only `createdAt` and `(actorId, createdAt)` are indexed, so
 * sorting by `actorEmail` or `action` is a full sort of the filtered set. That
 * is acceptable for an owner-only diagnostic screen that is nearly always
 * filtered first; it needs an index before the log reaches millions of rows.
 */
function buildAuditOrderBy(
  sortBy: string | undefined,
  sortOrder: 'asc' | 'desc' = 'desc',
): Prisma.AuditLogOrderByWithRelationInput[] {
  const field = (AUDIT_LOG_SORT_FIELDS as readonly string[]).includes(sortBy ?? '')
    ? (sortBy as (typeof AUDIT_LOG_SORT_FIELDS)[number])
    : 'createdAt';

  return [
    { [field]: sortOrder },
    ...(field === 'createdAt' ? [] : [{ createdAt: 'desc' as const }]),
    { id: 'asc' },
  ];
}

@Injectable()
export class AuditRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(input: CreateAuditLogInput): Promise<AuditLog> {
    return this.prisma.auditLog.create({ data: input });
  }

  /**
   * The actor's email and role at the moment of the action (TASK-318).
   *
   * Denormalised into the row rather than joined at read time because
   * `AuditLog.actorId` deliberately carries NO foreign key: system actions
   * (payment callbacks, cron) have no user, and the log must survive the
   * deletion of the account it describes. A join would turn "the admin who did
   * this has since been deleted" into a blank row — losing exactly the entry
   * someone would be looking for.
   *
   * Reads the user directly rather than through PermissionService: audit must
   * not depend on the auth module, or the two form an import cycle. It also
   * ignores `isActive`/`deletedAt` on purpose — recording who a now-banned
   * account was is the point.
   */
  async findActorSnapshot(userId: string): Promise<{ email: string; role: UserRole } | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, originalEmail: true, role: true },
    });

    if (!user) {
      return null;
    }

    // A soft-deleted user's `email` is mangled to `deleted:<id>:<address>`;
    // `originalEmail` holds the readable one.
    return { email: user.originalEmail ?? user.email, role: user.role };
  }

  /**
   * For each of `entityIds`, the actor of the LATEST `action` entry on it (TASK-1830) —
   * e.g. who deleted each product of the «Видалені» list. Entries without an actor
   * (system actions) are skipped, so an entity is missing from the result when no
   * person is on record. One indexed read (`entityType, entityId`) for the whole page,
   * plus one user read for the display names.
   *
   * The name comes from the user record as it is NOW («first last»); when the user has
   * no name or no longer exists the actor is still returned, by id alone — the email the
   * entry recorded is NOT a fallback (another employee's address is not shown to
   * colleagues), the client labels such an actor neutrally.
   */
  async findLatestActors(
    action: string,
    entityType: string,
    entityIds: string[],
  ): Promise<Map<string, LatestAuditActor>> {
    const result = new Map<string, LatestAuditActor>();
    if (entityIds.length === 0) {
      return result;
    }

    const entries = await this.prisma.auditLog.findMany({
      where: { action, entityType, entityId: { in: entityIds }, actorId: { not: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { entityId: true, actorId: true },
    });
    const latest = new Map<string, string>();
    for (const entry of entries) {
      if (entry.entityId && entry.actorId && !latest.has(entry.entityId)) {
        latest.set(entry.entityId, entry.actorId);
      }
    }
    if (latest.size === 0) {
      return result;
    }

    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(latest.values())] } },
      select: { id: true, firstName: true, lastName: true },
    });
    const userById = new Map(users.map((user) => [user.id, user]));
    for (const [entityId, actorId] of latest) {
      const user = userById.get(actorId);
      result.set(entityId, {
        actorId,
        firstName: user?.firstName ?? null,
        lastName: user?.lastName ?? null,
      });
    }
    return result;
  }

  /**
   * Display names for `ids` of one `type` (TASK-2534) — ONE query, whatever the
   * number of ids; the service calls it once per type for a whole page.
   *
   * Never filtered by `deletedAt`: the log is read exactly when someone asks what
   * happened to a record, and a soft-deleted product keeps its name — it comes
   * back with `deleted: true`. An id missing from the result is gone from the
   * database (a hard-deleted carousel); the service marks it so.
   */
  async findRefNames(type: AuditRefType, ids: string[]): Promise<AuditRefName[]> {
    if (ids.length === 0) {
      return [];
    }
    const where = { id: { in: ids } };
    const live = (rows: { id: string; name: string }[]) =>
      rows.map((row) => ({ id: row.id, name: row.name, deleted: false }));

    switch (type) {
      case 'product':
        return (
          await this.prisma.product.findMany({
            where,
            select: { id: true, name: true, deletedAt: true },
          })
        ).map((row) => ({ id: row.id, name: row.name, deleted: row.deletedAt !== null }));
      case 'category':
        return (
          await this.prisma.category.findMany({
            where,
            select: { id: true, name: true, deletedAt: true },
          })
        ).map((row) => ({ id: row.id, name: row.name, deleted: row.deletedAt !== null }));
      case 'productGroup':
        return live(await this.prisma.productGroup.findMany({ where, select: NAME }));
      case 'brand':
        return live(await this.prisma.brand.findMany({ where, select: NAME }));
      case 'blogCategory':
        return live(await this.prisma.blogCategory.findMany({ where, select: NAME }));
      case 'deviceModel':
        return live(await this.prisma.deviceModel.findMany({ where, select: NAME }));
      case 'deviceBrand':
        return live(await this.prisma.deviceBrand.findMany({ where, select: NAME }));
      case 'addonService':
        return live(await this.prisma.addonService.findMany({ where, select: NAME }));
      case 'pickupPoint':
        return live(await this.prisma.pickupPoint.findMany({ where, select: NAME }));
      case 'attributeDefinition':
        return (
          await this.prisma.attributeDefinition.findMany({
            where,
            select: { id: true, label: true },
          })
        ).map((row) => ({ id: row.id, name: row.label, deleted: false }));
      case 'blogPost':
        return live(
          (await this.prisma.blogPost.findMany({ where, select: TITLE })).map(titleAsName),
        );
      case 'banner':
        return live((await this.prisma.banner.findMany({ where, select: TITLE })).map(titleAsName));
      case 'carousel':
        return live(
          (await this.prisma.carousel.findMany({ where, select: TITLE })).map(titleAsName),
        );
      case 'discount':
        return (
          await this.prisma.discount.findMany({ where, select: { id: true, code: true } })
        ).map((row) => ({ id: row.id, name: row.code, deleted: false }));
      case 'user':
      case 'staff':
        return (
          await this.prisma.user.findMany({
            where,
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              originalEmail: true,
              deletedAt: true,
            },
          })
        ).map((row) => ({
          id: row.id,
          // A soft-deleted user's `email` is mangled to `deleted:<id>:<address>`;
          // `originalEmail` holds the readable one (see findActorSnapshot).
          name: personName(row.firstName, row.lastName) ?? row.originalEmail ?? row.email,
          deleted: row.deletedAt !== null,
        }));
      case 'order':
        // The human number, as the storefront and the admin print it (TASK-2051).
        return (
          await this.prisma.order.findMany({
            where,
            select: { id: true, number: true, deletedAt: true },
          })
        ).map((row) => ({
          id: row.id,
          name: formatOrderNumber(row.number),
          deleted: row.deletedAt !== null,
        }));
      case 'return':
        return (await this.prisma.return.findMany({ where, select: { id: true } })).map((row) => ({
          id: row.id,
          name: shortNumber(row.id),
          deleted: false,
        }));
    }
  }

  async findMany(params: FindAuditLogsParams): Promise<{ entries: AuditLog[]; total: number }> {
    const { page, limit, actorId, actorRole, action, entityType, entityId, from, to } = params;

    const where: Prisma.AuditLogWhereInput = {};
    if (actorId) where.actorId = actorId;
    // Matched against the entry's own snapshot of the role. A row with a NULL
    // actorRole is a system action (payment callback, cron) and is therefore
    // excluded by any role filter, which is what "who did this" means here.
    if (actorRole) where.actorRole = actorRole;
    if (action) where.action = action;
    if (entityType) where.entityType = entityType;
    if (entityId) where.entityId = entityId;
    if (from || to) {
      where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
    }

    const [entries, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: buildAuditOrderBy(params.sortBy, params.sortOrder),
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return { entries, total };
  }
}
