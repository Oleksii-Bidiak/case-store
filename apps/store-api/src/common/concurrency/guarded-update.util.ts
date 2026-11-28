import { NotFoundException } from '@nestjs/common';
import { StaleWriteException } from './concurrency.errors';

/**
 * The subset of a Prisma model delegate {@link guardedUpdate} needs. Structural, like
 * `SortableDelegate` in common/reorder — any `tx.<model>` with an `updatedAt` column fits.
 */
export interface GuardedDelegate {
  updateMany(args: {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  }): PromiseLike<{ count: number }>;
  findFirst(args: {
    where: Record<string, unknown>;
    select: { updatedAt: true };
  }): PromiseLike<unknown>;
}

/** Which row to guard: by `id`, or by any `where` (a singleton key, `deletedAt: null`). */
export type GuardTarget = { expectedUpdatedAt: string | Date } & (
  { id: string } | { where: Record<string, unknown> }
);

export interface GuardedUpdateOptions {
  /** The error for a row that does not exist (or no longer matches `where`). */
  notFound?: () => Error;
}

/**
 * Update one row only if it still carries the `updatedAt` the client loaded; otherwise
 * throw 409 {@link StaleWriteException} (or `notFound` when the row is gone).
 *
 * Why this is atomic under Postgres READ COMMITTED: the version lives in the UPDATE's own
 * WHERE, and the UPDATE takes the row lock. A concurrent transaction updating the same
 * row blocks on that lock; when the first commits, Postgres re-evaluates the WHERE
 * against the NEW row version, whose `updatedAt` has moved on (Prisma's `@updatedAt`
 * bumps it on every write), so the second matches 0 rows. A version compared in a
 * separate read beforehand gives no such guarantee — both writers pass it.
 *
 * Call it with a delegate of the caller's transaction (`tx.product`), first thing in it:
 * the row lock it takes is held to COMMIT, so a child-list replace that follows in the
 * same transaction is atomic with the guard and serialised against other guarded writes.
 *
 * The existence check runs only after a miss, to tell "gone" (404) from "moved on" (409).
 */
export async function guardedUpdate<D extends GuardedDelegate>(
  delegate: D,
  target: GuardTarget,
  data: Parameters<D['updateMany']>[0]['data'],
  options: GuardedUpdateOptions = {},
): Promise<void> {
  const where = 'where' in target ? target.where : { id: target.id };
  const { count } = await delegate.updateMany({
    where: { ...where, updatedAt: new Date(target.expectedUpdatedAt) },
    data,
  });
  if (count > 0) return;

  const existing = await delegate.findFirst({ where, select: { updatedAt: true } });
  if (existing === null) {
    throw options.notFound ? options.notFound() : new NotFoundException();
  }
  throw new StaleWriteException();
}
