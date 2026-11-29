/**
 * Which ids of an audit row name a record the admin panel can show by NAME
 * (TASK-2534).
 *
 * The log stores ids — the request body as it was, or the row a handler wrote —
 * and a person reading it wants «група «Чохли MagSafe»», not a uuid. Names are
 * resolved when the log is READ, not snapshotted when it is written: no
 * migration, and it works for every row already in the table. The cost is
 * honest and accepted: a renamed record shows its current name, a hard-deleted
 * one shows as deleted.
 *
 * ── Why an explicit map, and why it errs on «not claimed» ──────────────────
 * An id this map does not claim stays a technical detail in the panel. A WRONG
 * claim is worse: an image id looked up as a product is «not found», and the
 * panel would print «видалено» next to a record that exists. So a route whose
 * id is ambiguous (product images: the product's id on most routes, the image's
 * on upload) is not looked up at all.
 */

export const AUDIT_REF_TYPES = [
  'product',
  'productGroup',
  'category',
  'brand',
  'blogCategory',
  'blogPost',
  'banner',
  'deviceModel',
  'deviceBrand',
  'attributeDefinition',
  'addonService',
  'carousel',
  'pickupPoint',
  'user',
  'staff',
  'order',
  'return',
  'discount',
] as const;

export type AuditRefType = (typeof AUDIT_REF_TYPES)[number];

export interface AuditRefId {
  type: AuditRefType;
  id: string;
}

/** What `collectRefIds` needs of a row — the Prisma row satisfies it. */
export interface AuditRefSource {
  action: string;
  entityType: string | null;
  entityId: string | null;
  diff: unknown;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The deepest diff path walked — the sanitiser stops at four levels anyway. */
const MAX_DEPTH = 5;

/**
 * The row's own `entityId`, by entity type. `device`, `productImage`, `return`
 * are absent on purpose: the first holds two kinds of record (see
 * {@link OWN_BY_ACTION}), the second is ambiguous, and a return has no name
 * beyond the short id the panel already prints.
 */
const OWN_BY_ENTITY_TYPE: ReadonlyMap<string, AuditRefType> = new Map([
  ['product', 'product'],
  ['productGroup', 'productGroup'],
  ['category', 'category'],
  ['brand', 'brand'],
  ['banner', 'banner'],
  ['blog', 'blogPost'],
  ['carousel', 'carousel'],
  ['addonService', 'addonService'],
  ['attributeDefinition', 'attributeDefinition'],
  ['pickupPoints', 'pickupPoint'],
  ['user', 'user'],
  ['staff', 'staff'],
  ['order', 'order'],
  ['discount', 'discount'],
]);

/**
 * Actions whose `entityId` is NOT the entity type's own record — a route keyed by
 * a parent param (`templates/category/:categoryId`) — or whose controller owns two
 * kinds of record. `null` = do not look it up.
 */
const OWN_BY_ACTION: ReadonlyMap<string, AuditRefType | null> = new Map([
  ['addonService.setCategoryTemplate', 'category'],
  ['addonService.setProductDelta', 'product'],
  ['addonService.clearProductDelta', 'product'],
  ['attributeDefinition.reorder', 'category'],
  ['blog.createCategory', 'blogCategory'],
  ['blog.updateCategory', 'blogCategory'],
  ['blog.deleteCategory', 'blogCategory'],
  ['device.createModel', 'deviceModel'],
  ['device.updateModel', 'deviceModel'],
  ['device.activateModel', 'deviceModel'],
  ['device.deactivateModel', 'deviceModel'],
  ['device.createBrand', 'deviceBrand'],
  ['device.updateBrand', 'deviceBrand'],
  ['device.activateBrand', 'deviceBrand'],
  ['device.deactivateBrand', 'deviceBrand'],
  // `PUT /products/group/:groupId/device-compat` has no `:id`; whatever id the
  // interceptor took from the response is not reliably a product's.
  ['product.updateGroupDeviceCompat', null],
]);

/** The type of the row's own `entityId`, or `null` when it is not looked up. */
export function ownRefType(action: string, entityType: string | null): AuditRefType | null {
  if (OWN_BY_ACTION.has(action)) {
    return OWN_BY_ACTION.get(action) ?? null;
  }
  return entityType ? (OWN_BY_ENTITY_TYPE.get(entityType) ?? null) : null;
}

type FieldRule = AuditRefType | ((prefix: string) => AuditRefType | null);

const onlyFor =
  (type: AuditRefType, ...prefixes: string[]): FieldRule =>
  (prefix) =>
    prefixes.includes(prefix) ? type : null;

/**
 * A diff path — top-level key, or `parent.child` for objects inside it (array
 * elements keep their parent's path: `items[].productId` is `items.productId`) —
 * to the type it names. Anything not listed is technical: `orderedIds`,
 * `expectedIds`, `groups.parentId`, `items.id`, `mediaAssetId`, `paymentId`.
 */
const FIELD_RULES: ReadonlyMap<string, FieldRule> = new Map<string, FieldRule>([
  ['categoryId', (prefix) => (prefix === 'blog' ? 'blogCategory' : 'category')],
  ['groupId', 'productGroup'],
  ['brandId', 'brand'],
  ['parentId', onlyFor('category', 'category')],
  ['moveToId', onlyFor('category', 'category')],
  ['moveToNew.parentId', onlyFor('category', 'category')],
  // A bulk action's subjects are of the action's own kind. Reviews and messages
  // have no name to show, so their ids stay technical.
  [
    'ids',
    (prefix) => (prefix === 'product' ? 'product' : prefix === 'category' ? 'category' : null),
  ],
  ['skipped.id', onlyFor('product', 'product')],
  ['productId', 'product'],
  ['productIds', 'product'],
  ['items.productId', 'product'],
  ['deviceModelIds', 'deviceModel'],
  ['deviceBrandId', 'deviceBrand'],
  ['specs.definitionId', 'attributeDefinition'],
  ['addonServiceIds', 'addonService'],
  ['carouselId', 'carousel'],
  ['pickupPointId', 'pickupPoint'],
  ['userId', onlyFor('user', 'order')],
  ['targetUserId', 'staff'],
  ['copyOfOrderId', 'order'],
  ['returnId', 'return'],
]);

/** The type a diff path names in a row of `action`, or `null` (technical). */
export function fieldRefType(action: string, path: string): AuditRefType | null {
  const rule = FIELD_RULES.get(path);
  if (rule === undefined) {
    return null;
  }
  return typeof rule === 'function' ? rule(action.split('.')[0] ?? '') : rule;
}

/** `{ from?, to? }` — the interceptor's and own-audit routes' change shape. */
function isPair(value: unknown): value is { from?: unknown; to?: unknown } {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.prototype.hasOwnProperty.call(value, 'to') ||
      Object.prototype.hasOwnProperty.call(value, 'from'))
  );
}

/**
 * Every id of `entry` worth a name, own entity first, each `type:id` once.
 *
 * A diff field is a `{ from?, to }` pair (both halves are read) or a plain
 * value written by an own-audit route (`targetUserId`). A string that is not a
 * uuid — `"[120 items]"` from the sanitiser, a slug — is never claimed.
 */
export function collectRefIds(entry: AuditRefSource): AuditRefId[] {
  const result: AuditRefId[] = [];
  const seen = new Set<string>();
  const add = (type: AuditRefType, id: string) => {
    const key = `${type}:${id}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push({ type, id });
    }
  };

  const own = ownRefType(entry.action, entry.entityType);
  if (own && entry.entityId && UUID.test(entry.entityId)) {
    add(own, entry.entityId);
  }

  const walk = (value: unknown, path: string, depth: number): void => {
    if (depth > MAX_DEPTH || value === null || value === undefined) {
      return;
    }
    if (typeof value === 'string') {
      const type = UUID.test(value) ? fieldRefType(entry.action, path) : null;
      if (type) {
        add(type, value);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        walk(item, path, depth + 1);
      }
      return;
    }
    if (typeof value === 'object') {
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        walk(item, `${path}.${key}`, depth + 1);
      }
    }
  };

  if (entry.diff && typeof entry.diff === 'object' && !Array.isArray(entry.diff)) {
    for (const [field, change] of Object.entries(entry.diff as Record<string, unknown>)) {
      if (isPair(change)) {
        walk(change.from, field, 0);
        walk(change.to, field, 0);
      } else {
        walk(change, field, 0);
      }
    }
  }

  return result;
}
