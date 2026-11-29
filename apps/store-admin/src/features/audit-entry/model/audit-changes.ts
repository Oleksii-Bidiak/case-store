import type { AuditEntry, AuditRef } from "@/entities/audit";
import {
  moneyKindLabel,
  orderStatusLabel,
  paymentStatusLabel,
} from "@/entities/order";
import { returnStatusLabel } from "@/entities/return";
import { roleLabel } from "@/entities/user";
import { dict } from "@/shared/config";
import {
  countLabel,
  formatCurrency,
  formatDateTime,
  formatKop,
} from "@/shared/lib";
import { refHref, type CanFn } from "./ref-links";

const d = dict.auditLog;

// Looked up by a runtime string — the one place a wider index type is right.
const FIELD_LABELS: Record<string, string | undefined> = d.fieldLabels;

/** No links — the default for callers that render plain text. */
export const NO_LINKS: CanFn = () => false;

/** Permission key → its catalogue label (`orders:read` → «Переглядати…»). */
export type PermissionLabels = ReadonlyMap<string, string>;

/** No catalogue loaded: every permission key stays technical. */
const NO_PERMISSION_LABELS: PermissionLabels = new Map();

/** Fields whose values are permission keys — said only by catalogue label. */
const PERMISSION_FIELDS = new Set(["permissions"]);

/** One piece of a value: a name, a link to it, or the plain text between. */
export interface AuditValuePart {
  text: string;
  href?: string;
}

/** A value in words — several parts when it names records. */
export type AuditValue = AuditValuePart[];

export interface AuditChange {
  field: string;
  /** «Ціна» — every row has one: an unnamed field is technical. */
  label: string;
  /** `null` when the entry did not record the value before the change. */
  from: AuditValue | null;
  to: AuditValue;
}

/** A field kept out of the table, shown raw under «Технічні деталі». */
export interface AuditTechnicalField {
  field: string;
  value: string;
}

export interface AuditChanges {
  /** «Поле · Було · Стало» — only labelled fields with human values. */
  rows: AuditChange[];
  /** Everything else, raw: unnamed fields, unresolved ids, version tokens. */
  technical: AuditTechnicalField[];
}

/**
 * Request plumbing that says nothing to a person, however it is named: the
 * optimistic-lock tokens every editor sends (`expected*`), reorder lists, and
 * ids of things without a name (a media file, a payment).
 */
const TECHNICAL_FIELDS = new Set(["orderedIds", "mediaAssetId", "paymentId"]);
const VERSION_TOKEN = /^expected[A-Z]/;

/** Money in hryvnias, printed as «1 299 ₴». */
const MONEY_FIELDS = new Set([
  "price",
  "compareAtPrice",
  "refundedAmount",
  "minSpend",
  "amount",
  "total",
  "shippingCost",
]);
/** Money in kopecks (the order money journal, R2). */
const MONEY_KOP_FIELDS = new Set(["amountKop"]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** What `sanitizeForAudit` leaves of an array longer than 50. */
const FOLDED_LIST = /^\[(\d+) items\]$/;
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const DECIMAL = /^-?\d+(\.\d+)?$/;
/**
 * Fields whose value is an enum on the wire (`SHIPPED`, `PERCENTAGE`,
 * `rejected`): human only once translated, technical otherwise.
 */
const ENUM_FIELDS = new Set([
  "status",
  "paymentStatus",
  "role",
  "kind",
  "mode",
  "type",
  "outcome",
]);

/** How many names a list shows before «ще N». */
const MAX_LIST = 5;

const text = (value: string): AuditValue => [{ text: value }];

/** The value as one plain line — for the line under the sentence. */
export function auditValueText(value: AuditValue): string {
  return value.map((part) => part.text).join("");
}

interface ValueContext {
  /** The entry's entity type — `status` means a different thing per type. */
  type: string;
  refs: ReadonlyMap<string, AuditRef>;
  can: CanFn;
  permissionLabels: PermissionLabels;
}

/** A referenced record by name — `undefined` when the API did not name it. */
function refPart(id: string, ctx: ValueContext): AuditValuePart | undefined {
  const ref = ctx.refs.get(id);
  if (!ref) return undefined;
  if (ref.name === null) return { text: d.refDeleted };
  if (ref.deleted) return { text: d.refDeletedName(ref.name) };
  return { text: ref.name, href: refHref(ref.type, id, ctx.can) };
}

/** «Чохол A, Чохол B, ще 3» — or `null` when any id has no name. */
function refList(ids: string[], ctx: ValueContext): AuditValue | null {
  const parts: AuditValuePart[] = [];
  for (const id of ids) {
    const part = refPart(id, ctx);
    if (!part) return null;
    parts.push(part);
  }
  const shown = parts.slice(0, MAX_LIST);
  const value: AuditValue = [];
  shown.forEach((part, index) => {
    if (index > 0) value.push({ text: ", " });
    value.push(part);
  });
  if (parts.length > MAX_LIST) {
    value.push({ text: `, ${d.moreChanges(parts.length - MAX_LIST)}` });
  }
  return value;
}

/** An enum value in words — `undefined` when the field is not an enum here. */
function enumLabel(field: string, value: string, type: string) {
  if (field === "status") {
    if (type === "order") return orderStatusLabel(value);
    if (type === "return") return returnStatusLabel(value);
  }
  if (field === "paymentStatus") return paymentStatusLabel(value);
  if (field === "role") return roleLabel(value);
  if (field === "kind" && type === "order") return moneyKindLabel(value);
  if (field === "mode") return bulkCompatModeLabel(value);
  return undefined;
}

function bulkCompatModeLabel(mode: string): string {
  switch (mode) {
    case "add":
      return dict.bulkCompat.modeAdd;
    case "remove":
      return dict.bulkCompat.modeRemove;
    case "replace":
      return dict.bulkCompat.modeReplace;
    default:
      return mode;
  }
}

/**
 * One value in words, or `null` when it cannot be said in words — which sends
 * its field to the technical details. Ids become names (with a link), money
 * gets «₴», enums their labels, instants a Kyiv date, objects a count.
 */
function formatValue(
  field: string,
  value: unknown,
  ctx: ValueContext,
): AuditValue | null {
  if (value === null || value === undefined || value === "") return text("—");
  if (typeof value === "boolean") return text(value ? d.valueYes : d.valueNo);
  if (typeof value === "number") {
    if (MONEY_KOP_FIELDS.has(field)) return text(formatKop(value));
    if (MONEY_FIELDS.has(field)) return text(formatCurrency(value));
    return text(value.toLocaleString("uk-UA"));
  }
  if (typeof value === "string") {
    if (UUID.test(value)) {
      const part = refPart(value, ctx);
      return part ? [part] : null;
    }
    const folded = FOLDED_LIST.exec(value);
    if (folded) return text(countLabel(Number(folded[1]), d.listItemForms));
    if (PERMISSION_FIELDS.has(field)) {
      const label = ctx.permissionLabels.get(value);
      return label ? text(label) : null;
    }
    if (ENUM_FIELDS.has(field)) {
      const label = enumLabel(field, value, ctx.type);
      return label === undefined || label === value ? null : text(label);
    }
    if (MONEY_FIELDS.has(field) && DECIMAL.test(value)) {
      return text(formatCurrency(value));
    }
    if (ISO_DATE_TIME.test(value)) return text(formatDateTime(value));
    return text(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return text("—");
    if (value.every((item) => typeof item === "string" && UUID.test(item))) {
      return refList(value as string[], ctx);
    }
    if (value.every((item) => item !== null && typeof item === "object")) {
      // `items[].productId`, `skipped[].id`, `specs[].definitionId`: a list of
      // records when each element names one the API resolved.
      const ids = value.map((item) =>
        Object.values(item as Record<string, unknown>).find(
          (inner): inner is string =>
            typeof inner === "string" && ctx.refs.has(inner),
        ),
      );
      if (ids.every((id): id is string => id !== undefined)) {
        return refList(ids, ctx);
      }
      return text(d.changedCount(value.length));
    }
    const parts = value.map((item) => formatValue(field, item, ctx));
    if (parts.some((part) => part === null)) return null;
    return text(parts.map((part) => auditValueText(part ?? [])).join(", "));
  }
  if (typeof value === "object") {
    return text(d.changedCount(Object.keys(value).length));
  }
  return null;
}

/** Whether the entry names permission keys — only then is the catalogue read. */
export function auditNamesPermissions(entry: AuditEntry): boolean {
  return Object.keys(entry.diff ?? {}).some((field) =>
    PERMISSION_FIELDS.has(field),
  );
}

/** `{ from?, to? }` — anything else is a plain value (TASK-2562). */
function isPair(value: unknown): value is { from?: unknown; to?: unknown } {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.prototype.hasOwnProperty.call(value, "to") ||
      Object.prototype.hasOwnProperty.call(value, "from"))
  );
}

/** Summarised as «змінено (N)» in the table — the raw shape stays in details. */
function isStructured(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => item !== null && typeof item === "object");
  }
  return value !== null && typeof value === "object";
}

const MAX_RAW = 400;

function raw(value: unknown): string {
  const json = typeof value === "string" ? value : JSON.stringify(value);
  return json.length > MAX_RAW ? `${json.slice(0, MAX_RAW - 1)}…` : json;
}

/** The type an entry is about — its own field, else the action's first half. */
export function entityTypeOf(entry: Pick<AuditEntry, "action" | "entityType">) {
  return entry.entityType ?? entry.action.split(".")[0] ?? "";
}

/**
 * «Поле · Було · Стало» (Ж2) from the entry's `diff`, split by one invariant
 * (TASK-2534): a field reaches the table only with a Ukrainian label AND a value
 * said in words. Everything else — an unnamed key, an id the API did not name,
 * a version token — goes to {@link AuditChanges.technical}, raw. So no raw key
 * or uuid can surface in the table, by construction.
 *
 * Most entries record the request body only — `{ field: { to } }` — so «Було»
 * is often unknown; own-audit routes write both halves, and some write plain
 * context values (`user.changeEmail` → `reason`, TASK-2562), read as «Стало».
 */
export function auditChanges(
  entry: AuditEntry,
  can: CanFn = NO_LINKS,
  permissionLabels: PermissionLabels = NO_PERMISSION_LABELS,
): AuditChanges {
  const rows: AuditChange[] = [];
  const technical: AuditTechnicalField[] = [];
  if (!entry.diff) return { rows, technical };

  const ctx: ValueContext = {
    type: entityTypeOf(entry),
    refs: new Map(entry.refs.map((ref) => [ref.id, ref])),
    can,
    permissionLabels,
  };

  for (const [field, change] of Object.entries(entry.diff)) {
    const label = FIELD_LABELS[field];
    if (!label || TECHNICAL_FIELDS.has(field) || VERSION_TOKEN.test(field)) {
      technical.push({ field, value: raw(change) });
      continue;
    }
    const pair = isPair(change);
    const hasFrom =
      pair && Object.prototype.hasOwnProperty.call(change, "from");
    // An object that is not a `{ from, to }` pair is a plain value too.
    const toValue = pair ? (change as { to?: unknown }).to : change;
    const to = formatValue(field, toValue, ctx);
    const from = hasFrom
      ? formatValue(field, (change as { from?: unknown }).from, ctx)
      : null;
    if (to === null || (hasFrom && from === null)) {
      technical.push({ field, value: raw(change) });
      continue;
    }
    rows.push({ field, label, from, to });
    if (isStructured(toValue)) technical.push({ field, value: raw(change) });
  }
  return { rows, technical };
}

const MAX_INLINE = 3;
const MAX_VALUE = 60;

const clip = (value: string) =>
  value.length > MAX_VALUE ? `${value.slice(0, MAX_VALUE - 1)}…` : value;

/** «Статус → Відправлено · Ціна: 1 599 ₴ → 1 299 ₴ · ще 2» — under the sentence. */
export function auditChangesLine(changes: readonly AuditChange[]): string {
  const shown = changes.slice(0, MAX_INLINE).map((change) => {
    const to = clip(auditValueText(change.to));
    return change.from === null
      ? d.changeTo(change.label, to)
      : d.changeFromTo(change.label, clip(auditValueText(change.from)), to);
  });
  const more = changes.length - MAX_INLINE;
  if (more > 0) shown.push(d.moreChanges(more));
  return shown.join(" · ");
}
