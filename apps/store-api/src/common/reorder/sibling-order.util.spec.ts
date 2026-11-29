import {
  acquireAdvisoryLocks,
  acquireSharedAdvisoryLocks,
  applySortOrderWrites,
  lockKey,
  resolveSiblingOrderWrites,
  treeLockKey,
  writeSiblingOrder,
} from './sibling-order.util';
import { buildSortOrderUpdate } from './sort-order-sql.util';

/**
 * Unit spec for the shared reorder primitive (TASK-291-E, plan 158 §4).
 *
 * The advisory-lock helper and the index→`sortOrder` writer are extracted from
 * `CategoryRepository.applyTreeMoves` so the four flat sortable admins
 * (banners / blog-categories / device-brands / product-groups) can reuse them without
 * re-deriving the rules and getting them subtly wrong.
 */
describe('sibling-order.util', () => {
  // ─── lock keys ──────────────────────────────────────────────────────────────

  describe('lockKey', () => {
    it('namespaces the key by resource', () => {
      expect(lockKey('categories', 'cat-1')).toBe('categories:cat-1');
      expect(lockKey('banners', 'cat-1')).toBe('banners:cat-1');
    });

    // Advisory locks are DATABASE-GLOBAL and every resource has a `__root__` bucket —
    // without the prefix a banner reorder would serialise against a root-category one.
    it('maps the root bucket (null parent) to a namespaced sentinel, never a bare one', () => {
      expect(lockKey('categories', null)).toBe('categories:__root__');
      expect(lockKey('banners', null)).toBe('banners:__root__');
      expect(lockKey('categories', null)).not.toBe(lockKey('banners', null));
    });

    it('exposes the tree-scoped key, distinct from every bucket key', () => {
      expect(treeLockKey('categories')).toBe('categories:__tree__');
      expect(treeLockKey('categories')).not.toBe(lockKey('categories', null));
    });
  });

  // ─── advisory locks ─────────────────────────────────────────────────────────

  describe('acquireAdvisoryLocks / acquireSharedAdvisoryLocks', () => {
    const sqlOf = (call: unknown[]): string => (call[0] as TemplateStringsArray).join('?');

    it('takes exclusive locks once per key, in sorted order', async () => {
      const client = { $executeRaw: jest.fn().mockResolvedValue(1) };

      await acquireAdvisoryLocks(client, ['b', 'a', 'b']);

      expect(client.$executeRaw.mock.calls.map((call) => call[1])).toEqual(['a', 'b']);
      expect(sqlOf(client.$executeRaw.mock.calls[0])).toContain('pg_advisory_xact_lock(');
    });

    // TASK-1772: a product write takes the category tree key SHARED — ordered against a
    // category delete (exclusive) without serialising product saves against each other.
    it('takes SHARED locks once per key, in sorted order, with the same key hashing', async () => {
      const client = { $executeRaw: jest.fn().mockResolvedValue(1) };

      await acquireSharedAdvisoryLocks(client, ['b', 'a', 'a']);

      expect(client.$executeRaw.mock.calls.map((call) => call[1])).toEqual(['a', 'b']);
      const sql = sqlOf(client.$executeRaw.mock.calls[0]);
      expect(sql).toContain('pg_advisory_xact_lock_shared(');
      expect(sql).toContain('hashtextextended(');
    });
  });

  // ─── writeSiblingOrder ──────────────────────────────────────────────────────

  describe('writeSiblingOrder', () => {
    let client: { $executeRaw: jest.Mock };

    beforeEach(() => {
      client = { $executeRaw: jest.fn().mockResolvedValue(1) };
    });

    // TASK-2667: ONE raw statement naming only `sort_order` — never `updateMany`, which
    // would re-stamp `@updatedAt`, the version token every edit form carries.
    it('writes the array index as sortOrder, in ONE raw statement', async () => {
      await writeSiblingOrder(client, 'banner', ['b', 'a', 'c']);

      expect(client.$executeRaw).toHaveBeenCalledTimes(1);
      expect(client.$executeRaw).toHaveBeenCalledWith(
        buildSortOrderUpdate('banner', [
          { id: 'b', sortOrder: 0 },
          { id: 'a', sortOrder: 1 },
          { id: 'c', sortOrder: 2 },
        ]),
      );
    });

    // The scope guard: an id forged from another scope matches nothing.
    it('merges the scope guard into the WHERE clause', async () => {
      await writeSiblingOrder(client, 'banner', ['a'], { placement: 'HERO_SLIDE' });

      expect(client.$executeRaw).toHaveBeenCalledWith(
        buildSortOrderUpdate('banner', [{ id: 'a', sortOrder: 0 }], { placement: 'HERO_SLIDE' }),
      );
    });

    it('is a no-op for an empty list (a parent losing its last child is legal)', async () => {
      await writeSiblingOrder(client, 'banner', []);

      expect(client.$executeRaw).not.toHaveBeenCalled();
    });

    // TASK-429 / review finding #3: a row that did not move is not even named.
    it('does NOT write a row the snapshot already shows at its target index', async () => {
      await writeSiblingOrder(client, 'page', ['a', 'c', 'b'], {}, [
        { id: 'a', sortOrder: 0 },
        { id: 'b', sortOrder: 1 },
        { id: 'c', sortOrder: 2 },
      ]);

      expect(client.$executeRaw).toHaveBeenCalledWith(
        buildSortOrderUpdate('page', [
          { id: 'c', sortOrder: 1 },
          { id: 'b', sortOrder: 2 },
        ]),
      );
    });
  });

  // ─── resolveSiblingOrderWrites (TASK-429) ───────────────────────────────────

  describe('resolveSiblingOrderWrites', () => {
    it('keeps only the rows whose slot actually changes', () => {
      const writes = resolveSiblingOrderWrites(
        ['a', 'c', 'b'],
        [
          { id: 'a', sortOrder: 0 },
          { id: 'b', sortOrder: 1 },
          { id: 'c', sortOrder: 2 },
        ],
      );

      expect(writes).toEqual([
        { id: 'c', sortOrder: 1 },
        { id: 'b', sortOrder: 2 },
      ]);
    });

    it('writes nothing at all when the payload restates the order the bucket is already in', () => {
      expect(
        resolveSiblingOrderWrites(
          ['a', 'b'],
          [
            { id: 'a', sortOrder: 0 },
            { id: 'b', sortOrder: 1 },
          ],
        ),
      ).toEqual([]);
    });

    /**
     * The pre-TASK-428 state of every list: every row still at the `@default(0)` slot. Only
     * the row that genuinely belongs at 0 may be skipped — the rest must be resequenced or
     * the duplicate `sortOrder` values would survive the reorder and the list would keep
     * falling back to its `createdAt` tiebreaker.
     */
    it('resequences a bucket whose rows all share sortOrder 0, skipping only the first', () => {
      const writes = resolveSiblingOrderWrites(
        ['a', 'b', 'c'],
        [
          { id: 'a', sortOrder: 0 },
          { id: 'b', sortOrder: 0 },
          { id: 'c', sortOrder: 0 },
        ],
      );

      expect(writes).toEqual([
        { id: 'b', sortOrder: 1 },
        { id: 'c', sortOrder: 2 },
      ]);
    });

    // Backward compatibility for the callers whose snapshot still selects `id` alone: an
    // ABSENT `sortOrder` means "unknown", never "slot 0", so the full rewrite is kept.
    it('writes every row when the snapshot carries no sortOrder (or is omitted entirely)', () => {
      expect(resolveSiblingOrderWrites(['a', 'b'], [{ id: 'a' }, { id: 'b' }])).toEqual([
        { id: 'a', sortOrder: 0 },
        { id: 'b', sortOrder: 1 },
      ]);
      expect(resolveSiblingOrderWrites(['a', 'b'])).toEqual([
        { id: 'a', sortOrder: 0 },
        { id: 'b', sortOrder: 1 },
      ]);
    });
  });

  // ─── applySortOrderWrites ───────────────────────────────────────────────────

  describe('applySortOrderWrites', () => {
    let client: { $executeRaw: jest.Mock };

    beforeEach(() => {
      client = { $executeRaw: jest.fn().mockResolvedValue(1) };
    });

    it('writes every resolved row in one statement, including a parent change', async () => {
      const writes = [
        { id: 'a', parentId: 'p-2', sortOrder: 0 },
        { id: 'b', parentId: null, sortOrder: 1 },
      ];

      await applySortOrderWrites(client, 'category', writes);

      expect(client.$executeRaw).toHaveBeenCalledTimes(1);
      expect(client.$executeRaw).toHaveBeenCalledWith(buildSortOrderUpdate('category', writes));
    });

    it('writes nothing when there are no resolved rows (an idempotent replay)', async () => {
      await applySortOrderWrites(client, 'category', []);

      expect(client.$executeRaw).not.toHaveBeenCalled();
    });
  });
});
