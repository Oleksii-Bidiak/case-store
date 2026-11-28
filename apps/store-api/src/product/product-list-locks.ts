import { collectionVersion } from '../common/concurrency';
import { lockKey } from '../common/reorder';

/**
 * The versions and the advisory locks of a product's two child lists (TASK-2537): its
 * structured spec values and its device compatibility. Neither list has a version
 * column, so its version is a fingerprint of its rows ({@link collectionVersion}), and
 * the guard that compares it takes an advisory lock first.
 *
 * EVERY writer of a list takes its lock, inside its transaction, before it touches the
 * rows — the guarded admin saves (`PUT /products/:id/specs`, `…/device-compat`, the
 * group apply) and the writers that have no version to compare: the bulk colour
 * (`setColorMany`), the bulk compat (`PUT /admin/devices/compat/bulk`) and the catalog
 * import. A writer that skipped it would make the version check of the others
 * serialise nothing. No reorder uses these namespaces.
 *
 * The main form's `updatedAt` is a separate token on purpose: none of these writers
 * touches the product row, and the main save touches neither list, so the one page
 * that saves all of them from a single load never refuses itself.
 */
export const SPECS_LOCK_RESOURCE = 'product-specs';
export const COMPAT_LOCK_RESOURCE = 'product-compat';
export const GROUP_COMPAT_LOCK_RESOURCE = 'group-compat';

export const specsLockKey = (productId: string): string => lockKey(SPECS_LOCK_RESOURCE, productId);

export const compatLockKey = (productId: string): string =>
  lockKey(COMPAT_LOCK_RESOURCE, productId);

/** A spec row as it is stored: the definition and its canonical value. */
export interface StoredSpecValue {
  definitionId: string;
  value: string;
}

export function specItems(rows: readonly StoredSpecValue[]): string[] {
  return rows.map((row) => `${row.definitionId}=${row.value}`);
}

export function specsVersionOf(rows: readonly StoredSpecValue[]): string {
  return collectionVersion(specItems(rows));
}

export function deviceCompatVersionOf(deviceModelIds: readonly string[]): string {
  return collectionVersion([...new Set(deviceModelIds)]);
}

/** One live position of a group with its compat set. */
export interface GroupCompatState {
  productId: string;
  deviceModelIds: readonly string[];
}

/**
 * One item per live position — so a position with no compat, and a position that
 * joined or left the group, move the version too.
 */
export function groupCompatItems(positions: readonly GroupCompatState[]): string[] {
  return positions.map(
    (position) => `${position.productId}=${[...new Set(position.deviceModelIds)].sort().join(',')}`,
  );
}

export function groupDeviceCompatVersionOf(positions: readonly GroupCompatState[]): string {
  return collectionVersion(groupCompatItems(positions));
}
