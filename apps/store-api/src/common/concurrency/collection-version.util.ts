import { createHash } from 'crypto';
import { AdvisoryLockClient, acquireAdvisoryLocks, lockKey } from '../reorder';
import { StaleWriteException } from './concurrency.errors';

/**
 * The version of a child list with no version column of its own (TASK-2537): sha256 hex
 * over its items, sorted. The caller canonicalises each item (`${key}=${value}`) so that
 * two reads of an unchanged list agree regardless of row order.
 *
 * The sorted list is JSON-encoded rather than joined with a separator, so an item that
 * contains the separator cannot collide with two items. Duplicates count.
 */
export function collectionVersion(items: readonly string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([...items].sort()))
    .digest('hex');
}

/**
 * Refuse a list write whose `expectedVersion` is not the list's current version.
 *
 * Takes an EXCLUSIVE transaction-scoped advisory lock on `lockKey(resource, scopeId)`
 * first, then reads. Under READ COMMITTED each statement sees everything committed before
 * it started, so the read after the lock sees the previous writer's committed list; and
 * the lock is held to COMMIT, so the caller's replace that follows cannot interleave with
 * another guarded writer of the same list. Every writer of the list must take this guard,
 * or the lock serialises nothing.
 *
 * The `resource` prefix shares the namespace of common/reorder: pick one no reorder uses
 * (e.g. `product-specs`), unless serialising against that reorder is intended.
 */
export async function assertCollectionVersion<Tx extends AdvisoryLockClient>(
  tx: Tx,
  [resource, scopeId]: readonly [resource: string, scopeId: string | null],
  readCurrent: (tx: Tx) => Promise<readonly string[]>,
  expectedVersion: string,
): Promise<void> {
  await acquireAdvisoryLocks(tx, [lockKey(resource, scopeId)]);
  const current = await readCurrent(tx);
  if (collectionVersion(current) !== expectedVersion) {
    throw new StaleWriteException();
  }
}
