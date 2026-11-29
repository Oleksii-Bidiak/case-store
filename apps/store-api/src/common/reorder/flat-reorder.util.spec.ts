import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { assertFlatReorder, reorderBucket } from './flat-reorder.util';
import { buildSortOrderUpdate } from './sort-order-sql.util';
import {
  ReorderDuplicateIdError,
  ReorderErrorCode,
  ReorderNotFoundError,
  ReorderStaleError,
  reorderErrorToHttp,
} from './reorder.errors';

/**
 * Unit tests for the shared FLAT reorder layer (TASK-295) — the primitives the banner,
 * blog-category and device-brand reorder endpoints are all built on. The three resources
 * therefore inherit these guarantees; their own specs only assert the wiring.
 */

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describe('assertFlatReorder', () => {
  it('accepts a complete permutation of the bucket', () => {
    expect(() => assertFlatReorder([A, B, C], [C, A, B])).not.toThrow();
  });

  it('accepts an empty payload for an empty bucket', () => {
    expect(() => assertFlatReorder([], [])).not.toThrow();
  });

  it('rejects a duplicate id with DUPLICATE_ID', () => {
    expect(() => assertFlatReorder([A, B], [A, A])).toThrow(ReorderDuplicateIdError);
  });

  it('rejects an id that is not in the bucket with NOT_FOUND', () => {
    expect(() => assertFlatReorder([A, B], [A, B, C])).toThrow(ReorderNotFoundError);
  });

  // The version-column-free optimistic-concurrency check: the snapshot holds a row the
  // payload never named, so another admin added/moved one into the bucket after the client
  // read it and the payload is only a PARTIAL ordering.
  it('rejects a snapshot SUPERSET (a row appeared underneath the client) with STALE', () => {
    expect(() => assertFlatReorder([A, B, C], [A, B])).toThrow(ReorderStaleError);
  });

  it('reports a payload that is BOTH duplicated and stale as DUPLICATE_ID (check order)', () => {
    expect(() => assertFlatReorder([A, B, C], [A, A])).toThrow(ReorderDuplicateIdError);
  });

  // TASK-2547: `expectedIds` is the order the client loaded. Without it a second tab's
  // permutation of the SAME set silently overwrites the first tab's saved order.
  describe('with expectedIds (the order the client loaded)', () => {
    it('accepts a permutation when the snapshot is still in the loaded order', () => {
      expect(() => assertFlatReorder([A, B, C], [C, A, B], [A, B, C])).not.toThrow();
    });

    it('rejects the same set in a different snapshot order with STALE', () => {
      expect(() => assertFlatReorder([B, A, C], [C, A, B], [A, B, C])).toThrow(ReorderStaleError);
    });

    it('rejects a row removed since the load with STALE, not NOT_FOUND', () => {
      expect(() => assertFlatReorder([A, C], [C, A, B], [A, B, C])).toThrow(ReorderStaleError);
    });

    it('still reports a duplicate as DUPLICATE_ID first', () => {
      expect(() => assertFlatReorder([B, A], [A, A], [A, B])).toThrow(ReorderDuplicateIdError);
    });

    it('still rejects a forged id with NOT_FOUND when the snapshot is as loaded', () => {
      expect(() => assertFlatReorder([A, B], [A, B, C], [A, B])).toThrow(ReorderNotFoundError);
    });
  });
});

describe('reorderErrorToHttp', () => {
  it('maps DUPLICATE_ID to a 400 carrying the stable code', () => {
    const http = reorderErrorToHttp(new ReorderDuplicateIdError());

    expect(http).toBeInstanceOf(BadRequestException);
    expect((http as BadRequestException).getResponse()).toMatchObject({
      error: ReorderErrorCode.DUPLICATE_ID,
      message: expect.any(String),
    });
  });

  it('maps NOT_FOUND to a 404 carrying the stable code', () => {
    const http = reorderErrorToHttp(new ReorderNotFoundError());

    expect(http).toBeInstanceOf(NotFoundException);
    expect((http as NotFoundException).getResponse()).toMatchObject({
      error: ReorderErrorCode.NOT_FOUND,
    });
  });

  it('maps STALE to a 409 carrying the stable code', () => {
    const http = reorderErrorToHttp(new ReorderStaleError());

    expect(http).toBeInstanceOf(ConflictException);
    expect((http as ConflictException).getResponse()).toMatchObject({
      error: ReorderErrorCode.STALE,
    });
  });

  it('returns a NON-domain error untouched so the global filter still reports a 500', () => {
    const boom = new Error('connection lost');

    expect(reorderErrorToHttp(boom)).toBe(boom);
  });
});

describe('reorderBucket', () => {
  const delegate = { updateMany: jest.fn() };
  const tx = {
    $executeRaw: jest.fn(),
    banner: delegate,
  };
  /** The raw sort-order statements (TASK-2667) — every `$executeRaw` call but the lock. */
  const sortWrites = () => tx.$executeRaw.mock.calls.slice(1).map(([query]) => query);
  const prisma = {
    $transaction: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation(async (fn: (client: unknown) => Promise<unknown>) =>
      fn(tx),
    );
    delegate.updateMany.mockResolvedValue({ count: 1 });
    tx.$executeRaw.mockResolvedValue(1);
  });

  const params = (orderedIds: string[], snapshotIds: string[]) => ({
    resource: 'banners',
    bucket: 'HERO_SLIDE',
    orderedIds,
    // The tab loaded exactly the snapshot, unless a test says otherwise (TASK-2606).
    expectedIds: snapshotIds,
    scope: { placement: 'HERO_SLIDE' },
    snapshot: jest.fn().mockResolvedValue(snapshotIds.map((id) => ({ id }))),
    table: 'banner' as const,
    result: jest.fn().mockResolvedValue(['refreshed']),
  });

  it('locks the bucket, writes index → sortOrder and returns the refreshed list', async () => {
    const p = params([C, A, B], [A, B, C]);

    const result = await reorderBucket(prisma as any, p);

    expect(result).toEqual(['refreshed']);
    // The advisory lock is taken BEFORE the snapshot is read.
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      p.snapshot.mock.invocationCallOrder[0],
    );
    expect(p.snapshot).toHaveBeenCalledTimes(1);

    // ONE raw statement, scoped to the placement, that never touches `updatedAt`
    // (TASK-2667) — and nothing through the Prisma delegate, which would.
    expect(sortWrites()).toEqual([
      buildSortOrderUpdate(
        'banner',
        [
          { id: C, sortOrder: 0 },
          { id: A, sortOrder: 1 },
          { id: B, sortOrder: 2 },
        ],
        { placement: 'HERO_SLIDE' },
      ),
    ]);
    expect(delegate.updateMany).not.toHaveBeenCalled();

    // The lock wait is charged to `timeout`, not `maxWait` — the raised values are part of
    // the contract, not an accident.
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 15_000,
      maxWait: 10_000,
    });
  });

  /**
   * TASK-429 / review finding #3 — the whole reason the snapshot now selects `sortOrder`.
   *
   * Before this, ONE drag rewrote the entire bucket and Prisma re-stamped `@updatedAt` on
   * every row. On `Page` the storefront publishes that column as the document's revision
   * date (sitemap `lastModified`, the «Оновлено …» line on `/legal` and `/legal/<slug>`),
   * so moving one page told customers the privacy policy, the terms AND the returns policy
   * had all been rewritten that day — irreversibly, there being no history column.
   */
  it('leaves the rows already at their target slot UNWRITTEN so @updatedAt survives', async () => {
    const p = params([A, C, B], [A, B, C]);
    p.snapshot.mockResolvedValue([
      { id: A, sortOrder: 0 },
      { id: B, sortOrder: 1 },
      { id: C, sortOrder: 2 },
    ]);

    await reorderBucket(prisma as any, p);

    // A never moved off slot 0 — the statement does not name it at all.
    expect(sortWrites()).toEqual([
      buildSortOrderUpdate(
        'banner',
        [
          { id: C, sortOrder: 1 },
          { id: B, sortOrder: 2 },
        ],
        { placement: 'HERO_SLIDE' },
      ),
    ]);
  });

  // Trimming the WRITES must never trim the VALIDATION: the snapshot is still compared
  // whole, so a payload that omits a row is a lost update (409) rather than a cheap no-op.
  it('still rejects a PARTIAL payload as stale when the named rows are all in place', async () => {
    const p = params([A, B], [A, B, C]);
    p.snapshot.mockResolvedValue([
      { id: A, sortOrder: 0 },
      { id: B, sortOrder: 1 },
      { id: C, sortOrder: 2 },
    ]);

    await expect(reorderBucket(prisma as any, p)).rejects.toBeInstanceOf(ReorderStaleError);
    expect(sortWrites()).toEqual([]);
  });

  it('accepts an empty payload for an empty bucket and writes nothing', async () => {
    await reorderBucket(prisma as any, params([], []));

    expect(sortWrites()).toEqual([]);
  });

  it('throws the domain error and writes NOTHING when the payload is stale', async () => {
    await expect(reorderBucket(prisma as any, params([A, B], [A, B, C]))).rejects.toBeInstanceOf(
      ReorderStaleError,
    );

    expect(sortWrites()).toEqual([]);
  });

  it('throws NOT_FOUND when the payload names a foreign id', async () => {
    await expect(reorderBucket(prisma as any, params([A, C], [A, B]))).rejects.toBeInstanceOf(
      ReorderNotFoundError,
    );

    expect(sortWrites()).toEqual([]);
  });

  // TASK-2606: the loaded order reaches the check — a second tab that only permuted the
  // same rows is STALE, and nothing is written.
  it('throws STALE and writes NOTHING when the bucket is no longer in the order the tab loaded', async () => {
    const p = { ...params([C, A, B], [B, A, C]), expectedIds: [A, B, C] };

    await expect(reorderBucket(prisma as any, p)).rejects.toBeInstanceOf(ReorderStaleError);

    expect(sortWrites()).toEqual([]);
  });
});
