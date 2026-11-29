import type { AuditLogEntity } from "@/shared/api";

/**
 * An audit-log row in the shape the UI actually needs.
 *
 * WHY THIS ADAPTER EXISTS: `AuditLogEntity`'s nullable fields are annotated on
 * the API as `@ApiProperty({ nullable: true })` with no `type`, so the OpenAPI
 * schema carries no type at all and Orval renders them as
 * `{ [key: string]: unknown } | null`. At runtime they are plain strings (and
 * `diff` a plain object). Rendering the generated type directly does not
 * compile, and casting at each of the six use sites would scatter six silent
 * lies through the view.
 *
 * So the coercion happens exactly once, here, and it is defensive rather than a
 * blind cast: a value that is not a string becomes `null` instead of being
 * stringified into `[object Object]`. The real fix is widening the
 * `@ApiProperty` annotations in `apps/store-api/src/audit/entities` — out of
 * this branch's scope, logged in docs/manual-qa-pending.md §TASK-334.
 */
export interface AuditEntry {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  summary: string | null;
  diff: Record<string, AuditDiffValue> | null;
  createdAt: string;
  /**
   * Names of the records the entry refers to — its own entity and the ids in
   * `diff` (TASK-2534). An id missing here has no name to show.
   */
  refs: AuditRef[];
}

/**
 * A referenced record by name, resolved by the API when the log is read. `name`
 * is null when the record is gone from the database; `deleted` is also true for
 * a soft-deleted one, whose name is kept.
 */
export interface AuditRef {
  id: string;
  /** `AuditRefType` on the wire — kept a string so a new type degrades, not breaks. */
  type: string;
  name: string | null;
  deleted: boolean;
}

/**
 * A `diff` field: usually a `{ from?, to }` pair, but own-audit routes also
 * write plain context values (e.g. `user.changeEmail` → `reason`, TASK-2562),
 * so readers must narrow it before touching `from`/`to`.
 */
export type AuditDiffValue = unknown;

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asDiff(value: unknown): Record<string, AuditDiffValue> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, AuditDiffValue>;
}

export function toAuditEntry(row: AuditLogEntity): AuditEntry {
  return {
    id: row.id,
    actorId: asString(row.actorId),
    actorEmail: asString(row.actorEmail),
    actorRole: asString(row.actorRole),
    action: row.action,
    entityType: asString(row.entityType),
    entityId: asString(row.entityId),
    summary: asString(row.summary),
    diff: asDiff(row.diff),
    createdAt: row.createdAt,
    // Defensive like the rest: an older API (or a test fixture) sends no refs.
    refs: Array.isArray(row.refs)
      ? row.refs.map((ref) => ({
          id: ref.id,
          type: ref.type,
          name: asString(ref.name),
          deleted: ref.deleted === true,
        }))
      : [],
  };
}
