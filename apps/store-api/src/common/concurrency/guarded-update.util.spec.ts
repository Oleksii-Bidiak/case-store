import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StaleWriteException } from './concurrency.errors';
import { GuardedDelegate, guardedUpdate } from './guarded-update.util';

/**
 * The row-level stale-write guard (TASK-2537): a conditional `updateMany` whose WHERE
 * carries the version the client loaded, so the row lock — not a read outside the
 * transaction — decides who wins.
 */

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LOADED = '2026-11-28T10:15:30.123Z';

function makeDelegate(count: number, existing: unknown = null) {
  return {
    updateMany: jest.fn().mockResolvedValue({ count }),
    findFirst: jest.fn().mockResolvedValue(existing),
  };
}

describe('guardedUpdate', () => {
  it('writes only if the row still carries the loaded updatedAt', async () => {
    const delegate = makeDelegate(1);

    await guardedUpdate(delegate, { id: ID, expectedUpdatedAt: LOADED }, { name: 'New' });

    expect(delegate.updateMany).toHaveBeenCalledWith({
      where: { id: ID, updatedAt: new Date(LOADED) },
      data: { name: 'New' },
    });
    expect(delegate.findFirst).not.toHaveBeenCalled();
  });

  it('accepts the expected version as a Date as well as an ISO string', async () => {
    const delegate = makeDelegate(1);

    await guardedUpdate(delegate, { id: ID, expectedUpdatedAt: new Date(LOADED) }, { name: 'New' });

    expect(delegate.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: ID, updatedAt: new Date(LOADED) } }),
    );
  });

  it('throws StaleWriteException when the row exists but has moved on', async () => {
    const delegate = makeDelegate(0, { updatedAt: new Date() });

    await expect(
      guardedUpdate(delegate, { id: ID, expectedUpdatedAt: LOADED }, { name: 'New' }),
    ).rejects.toBeInstanceOf(StaleWriteException);
    expect(delegate.findFirst).toHaveBeenCalledWith({
      where: { id: ID },
      select: { updatedAt: true },
    });
  });

  it('throws NotFoundException by default when the row is gone', async () => {
    const delegate = makeDelegate(0, null);

    await expect(
      guardedUpdate(delegate, { id: ID, expectedUpdatedAt: LOADED }, { name: 'New' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('throws the caller-supplied not-found error when the row is gone', async () => {
    const delegate = makeDelegate(0, null);
    const coded = new NotFoundException({ error: 'PRODUCT_NOT_FOUND', message: 'gone' });

    await expect(
      guardedUpdate(
        delegate,
        { id: ID, expectedUpdatedAt: LOADED },
        { name: 'New' },
        { notFound: () => coded },
      ),
    ).rejects.toBe(coded);
  });

  it('guards a row addressed by a custom where (singletons, live-only rows)', async () => {
    const delegate = makeDelegate(0, { updatedAt: new Date() });
    const where = { key: 'storefront', deletedAt: null };

    await expect(
      guardedUpdate(delegate, { where, expectedUpdatedAt: LOADED }, { title: 'x' }),
    ).rejects.toBeInstanceOf(StaleWriteException);

    expect(delegate.updateMany).toHaveBeenCalledWith({
      where: { key: 'storefront', deletedAt: null, updatedAt: new Date(LOADED) },
      data: { title: 'x' },
    });
    expect(delegate.findFirst).toHaveBeenCalledWith({ where, select: { updatedAt: true } });
  });
});

/**
 * Compile-time only: a real transaction delegate must satisfy {@link GuardedDelegate},
 * and `data` must be type-checked against that model. Never executed — `tsc` on the
 * spec project is the assertion.
 */
export async function typeCheckRealDelegate(tx: Prisma.TransactionClient): Promise<void> {
  const delegate: GuardedDelegate = tx.product;
  void delegate;
  await guardedUpdate(tx.product, { id: ID, expectedUpdatedAt: LOADED }, { name: 'New' });
  // @ts-expect-error — not a Product column
  await guardedUpdate(tx.product, { id: ID, expectedUpdatedAt: LOADED }, { notAColumn: 1 });
}
