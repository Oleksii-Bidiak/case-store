import { Test, TestingModule } from '@nestjs/testing';
import { Prisma, SlugRedirectEntity } from '@prisma/client';
import { CategoryRepository, branchFingerprint } from './category.repository';
import {
  CategoryMoveTargetHiddenError,
  CategoryMoveTargetInSubtreeError,
  CategoryMoveTargetNotFoundError,
  CategoryMoveTargetRequiredError,
  CategoryNotFoundError,
  CategorySlugConflictError,
  CategoryTreeStaleError,
} from './category.errors';
import { PrismaService } from '../prisma';
import { SlugRedirectRepository } from '../slug-redirect';
import { PUBLIC_PRODUCT_WHERE } from '../product/product-visibility';

/**
 * Unit tests for the recursive traversal helpers added in TASK-236
 * (`findSubtreeIds` / `findAncestorIds`). Prisma's `$queryRaw` is mocked, so
 * these cover the JS wrapper contract — self-id inclusion, de-duplication, and
 * the graceful non-existent-id fallback. The SQL correctness itself (siblings
 * must not leak, real recursion at depth) is proven end-to-end against a real
 * Postgres tree in `test/category.repository.int-spec.ts`.
 */
const txMock = {
  $executeRaw: jest.fn(),
  category: {
    update: jest.fn(),
    findUnique: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    findFirst: jest.fn(),
    findMany: jest.fn(),
    updateMany: jest.fn(),
  },
};

const slugRedirectRepositoryMock = {
  recordRename: jest.fn(),
};

describe('CategoryRepository — subtree/ancestor traversal (TASK-236)', () => {
  let repo: CategoryRepository;
  const queryRaw = jest.fn();
  const findMany = jest.fn();
  const update = jest.fn();
  const findUnique = jest.fn();
  const findFirst = jest.fn();
  const count = jest.fn();
  const productCount = jest.fn();
  const productGroupBy = jest.fn();
  const $transaction = jest.fn((cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock));

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CategoryRepository,
        {
          provide: PrismaService,
          useValue: {
            $queryRaw: queryRaw,
            category: { findMany, update, findUnique, findFirst, count },
            product: { count: productCount, groupBy: productGroupBy },
            $transaction,
          },
        },
        { provide: SlugRedirectRepository, useValue: slugRedirectRepositoryMock },
      ],
    }).compile();
    repo = module.get(CategoryRepository);
  });

  describe('update (slug rename TASK-285-H, stale-write guard TASK-2537)', () => {
    const LOADED_AT = '2026-01-01T00:00:00.000Z';
    /** The guarded write's WHERE: the live row, at the version the form loaded. */
    const guardedWhere = { id: 'cat-1', deletedAt: null, updatedAt: new Date(LOADED_AT) };

    it('writes through the version guard and records no redirect when slugRename is absent', async () => {
      txMock.category.updateMany.mockResolvedValue({ count: 1 });
      txMock.category.findUniqueOrThrow.mockResolvedValue({ id: 'cat-1' });

      const result = await repo.update('cat-1', { name: 'Renamed' }, undefined, LOADED_AT);

      expect(result).toEqual({ category: { id: 'cat-1' }, reparented: false });
      expect(txMock.category.updateMany).toHaveBeenCalledWith({
        where: guardedWhere,
        data: { name: 'Renamed' },
      });
      // A rename touches no visibility: no tree lock, no recompute.
      expect(txMock.$executeRaw).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(slugRedirectRepositoryMock.recordRename).not.toHaveBeenCalled();
    });

    it('refuses a stale form with 409 STALE_WRITE and writes nothing else', async () => {
      txMock.category.updateMany.mockResolvedValue({ count: 0 });
      txMock.category.findFirst.mockResolvedValue({ updatedAt: new Date() }); // moved on

      await expect(
        repo.update(
          'cat-1',
          { slug: 'new-slug' },
          { oldSlug: 'old-slug', newSlug: 'new-slug' },
          LOADED_AT,
        ),
      ).rejects.toMatchObject({ response: { error: 'STALE_WRITE' } });
      expect(slugRedirectRepositoryMock.recordRename).not.toHaveBeenCalled();
    });

    it('answers CategoryNotFoundError (404) when the row is gone rather than moved on', async () => {
      txMock.category.updateMany.mockResolvedValue({ count: 0 });
      txMock.category.findFirst.mockResolvedValue(null);

      await expect(
        repo.update('cat-1', { name: 'Late' }, undefined, LOADED_AT),
      ).rejects.toBeInstanceOf(CategoryNotFoundError);
    });

    // Plan 158 §3.10.4: the whole-tree lock is for an ACTUAL parent change. A full-object
    // PUT re-sending the unchanged current parent must stay off the tree lock — and must
    // never write `parentId` back outside the locks.
    it('takes no tree lock when parentId is present but unchanged', async () => {
      findFirst.mockResolvedValue({ parentId: 'parent-1' });
      txMock.category.updateMany.mockResolvedValue({ count: 1 });
      txMock.category.findUniqueOrThrow.mockResolvedValue({ id: 'cat-1', parentId: 'parent-1' });

      const result = await repo.update(
        'cat-1',
        { name: 'Renamed', parentId: 'parent-1' },
        undefined,
        LOADED_AT,
      );

      // The unlocked parent hint reads live rows only (TASK-653).
      expect(findFirst).toHaveBeenCalledWith({
        where: { id: 'cat-1', deletedAt: null },
        select: { parentId: true },
      });
      expect(result.reparented).toBe(false);
      expect(txMock.$executeRaw).not.toHaveBeenCalled();
      expect(txMock.category.updateMany).toHaveBeenCalledWith({
        where: guardedWhere,
        data: { name: 'Renamed' }, // parentId dropped — it is not changing
      });
    });

    it('opens the locked transaction when parentId actually differs from the current one', async () => {
      findFirst.mockResolvedValue({ parentId: 'parent-1' });
      txMock.category.findFirst.mockResolvedValue(null); // prepareReparent's in-tx re-read

      await expect(
        repo.update('cat-1', { parentId: 'parent-2' }, undefined, LOADED_AT),
      ).rejects.toBeInstanceOf(CategoryNotFoundError);
      // Authoritative, under the tree lock: a deleted node cannot be moved (TASK-653).
      expect(txMock.category.findFirst).toHaveBeenCalledWith({
        where: { id: 'cat-1', deletedAt: null },
        select: { parentId: true },
      });

      // The locked path WAS entered (the tree lock was taken before the in-tx re-read).
      expect($transaction).toHaveBeenCalledTimes(1);
      expect(txMock.$executeRaw).toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });

    it('runs the category update + recordRename inside one transaction when slugRename is given', async () => {
      const renamed = { id: 'cat-1', slug: 'new-slug' };
      txMock.category.updateMany.mockResolvedValue({ count: 1 });
      txMock.category.findUniqueOrThrow.mockResolvedValue(renamed);

      const result = await repo.update(
        'cat-1',
        { slug: 'new-slug' },
        { oldSlug: 'old-slug', newSlug: 'new-slug' },
        LOADED_AT,
      );

      expect(result.category).toBe(renamed);
      expect(result.reparented).toBe(false);
      expect($transaction).toHaveBeenCalledTimes(1);
      expect(txMock.category.updateMany).toHaveBeenCalledWith({
        where: guardedWhere,
        data: expect.objectContaining({ slug: 'new-slug' }),
      });
      expect(slugRedirectRepositoryMock.recordRename).toHaveBeenCalledWith(
        txMock,
        SlugRedirectEntity.CATEGORY,
        'old-slug',
        'new-slug',
      );
      expect(update).not.toHaveBeenCalled();
    });
  });

  // ─── findBySlug: active-only by DEFAULT (TASK-297) ─────────────────────────
  //
  // The public category page reads through this, so the default decides whether a
  // withdrawn category still has a live URL. `findFirst`, not `findUnique` — the
  // `isActive` guard is not part of the unique index.
  describe('findBySlug', () => {
    it('filters to active categories by default (public read → 404 for a withdrawn one)', async () => {
      findFirst.mockResolvedValue(null);

      const result = await repo.findBySlug('phone-cases');

      expect(result).toBeNull();
      expect(findFirst).toHaveBeenCalledWith({
        // …and for an active one under a withdrawn ancestor (TASK-1032 cascade).
        where: { slug: 'phone-cases', deletedAt: null, isActive: true, ancestorsActive: true },
      });
    });

    it('sees INACTIVE categories when activeOnly is false (slug-uniqueness check)', async () => {
      // A deactivated category still owns its slug. If this guard could not see it,
      // create/update would sail past the ConflictException into a raw DB unique
      // violation (a 500 instead of a 409).
      findFirst.mockResolvedValue({ id: 'cat-off', slug: 'phone-cases', isActive: false });

      const result = await repo.findBySlug('phone-cases', { activeOnly: false });

      expect(result).not.toBeNull();
      expect(findFirst).toHaveBeenCalledWith({ where: { slug: 'phone-cases', deletedAt: null } });
    });

    // TASK-653: a tombstone's slug is mangled to `deleted:<id>:<slug>` (invariant I3),
    // so it can never collide with a live slug — not even the uniqueness check needs it.
    it('never returns a deleted category, whatever activeOnly says', async () => {
      findFirst.mockResolvedValue(null);

      await repo.findBySlug('phone-cases', { activeOnly: false });
      await repo.findBySlug('phone-cases');

      for (const [args] of findFirst.mock.calls as Array<[{ where: object }]>) {
        expect(args.where).toEqual(expect.objectContaining({ deletedAt: null }));
      }
    });
  });

  describe('findSubtreeIds', () => {
    it('returns self + all descendant ids for a 3-level tree', async () => {
      // root → child → grandchild (as the recursive CTE would yield)
      queryRaw.mockResolvedValue([{ id: 'root' }, { id: 'child' }, { id: 'grandchild' }]);

      const ids = await repo.findSubtreeIds('root');

      expect(new Set(ids)).toEqual(new Set(['root', 'child', 'grandchild']));
    });

    it('returns [categoryId] for a leaf with no children', async () => {
      queryRaw.mockResolvedValue([{ id: 'leaf' }]);

      expect(await repo.findSubtreeIds('leaf')).toEqual(['leaf']);
    });

    it('returns [categoryId] (no throw) for a non-existent category', async () => {
      // The CTE base row is empty when the id does not exist.
      queryRaw.mockResolvedValue([]);

      expect(await repo.findSubtreeIds('ghost')).toEqual(['ghost']);
    });

    it('de-duplicates and always includes the self id', async () => {
      queryRaw.mockResolvedValue([{ id: 'root' }, { id: 'child' }, { id: 'root' }]);

      const ids = await repo.findSubtreeIds('root');

      expect(ids).toHaveLength(2);
      expect(new Set(ids)).toEqual(new Set(['root', 'child']));
    });
  });

  describe('findAncestorIds', () => {
    it('returns self + all ancestor ids up to the root', async () => {
      queryRaw.mockResolvedValue([{ id: 'grandchild' }, { id: 'child' }, { id: 'root' }]);

      const ids = await repo.findAncestorIds('grandchild');

      expect(new Set(ids)).toEqual(new Set(['grandchild', 'child', 'root']));
    });

    it('returns [categoryId] for a root category (no parent)', async () => {
      queryRaw.mockResolvedValue([{ id: 'root' }]);

      expect(await repo.findAncestorIds('root')).toEqual(['root']);
    });

    it('returns [categoryId] (no throw) for a non-existent category', async () => {
      queryRaw.mockResolvedValue([]);

      expect(await repo.findAncestorIds('ghost')).toEqual(['ghost']);
    });
  });

  // ─── Ordered ancestor chains (TASK-174) ──────────────────────────────────────
  //
  // The add-on applicability resolver needs the chain NEAREST-FIRST to implement
  // "nearest ancestor wins"; `findAncestorIds` deliberately guarantees no order.
  describe('findAncestorChainOrdered', () => {
    it('returns the chain nearest-first: self, parent, grandparent, root', async () => {
      queryRaw.mockResolvedValue([
        { start_id: 'grandchild', id: 'grandchild', depth: 0 },
        { start_id: 'grandchild', id: 'child', depth: 1 },
        { start_id: 'grandchild', id: 'root', depth: 2 },
      ]);

      expect(await repo.findAncestorChainOrdered('grandchild')).toEqual([
        'grandchild',
        'child',
        'root',
      ]);
    });

    it('returns [categoryId] for a root category (no parent)', async () => {
      queryRaw.mockResolvedValue([{ start_id: 'root', id: 'root', depth: 0 }]);

      expect(await repo.findAncestorChainOrdered('root')).toEqual(['root']);
    });

    it('returns [categoryId] (no throw) for a non-existent category', async () => {
      queryRaw.mockResolvedValue([]);

      expect(await repo.findAncestorChainOrdered('ghost')).toEqual(['ghost']);
    });

    it('keeps only the nearest occurrence of an id if the tree somehow cycles', async () => {
      queryRaw.mockResolvedValue([
        { start_id: 'a', id: 'a', depth: 0 },
        { start_id: 'a', id: 'b', depth: 1 },
        { start_id: 'a', id: 'a', depth: 2 },
        { start_id: 'a', id: 'b', depth: 3 },
      ]);

      expect(await repo.findAncestorChainOrdered('a')).toEqual(['a', 'b']);
    });
  });

  describe('findAncestorChainsOrdered (batched, no-N+1)', () => {
    it('resolves many categories in ONE query, partitioned by the starting id', async () => {
      queryRaw.mockResolvedValue([
        { start_id: 'c1', id: 'c1', depth: 0 },
        { start_id: 'c1', id: 'root', depth: 1 },
        { start_id: 'c2', id: 'c2', depth: 0 },
        { start_id: 'c2', id: 'mid', depth: 1 },
        { start_id: 'c2', id: 'root', depth: 2 },
      ]);

      const chains = await repo.findAncestorChainsOrdered(['c1', 'c2']);

      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(chains.get('c1')).toEqual(['c1', 'root']);
      expect(chains.get('c2')).toEqual(['c2', 'mid', 'root']);
    });

    it('collapses duplicate input ids and still maps every requested id', async () => {
      queryRaw.mockResolvedValue([{ start_id: 'c1', id: 'c1', depth: 0 }]);

      const chains = await repo.findAncestorChainsOrdered(['c1', 'c1', 'ghost']);

      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(chains.size).toBe(2);
      expect(chains.get('c1')).toEqual(['c1']);
      expect(chains.get('ghost')).toEqual(['ghost']);
    });

    it('issues no query at all for an empty id list', async () => {
      const chains = await repo.findAncestorChainsOrdered([]);

      expect(queryRaw).not.toHaveBeenCalled();
      expect(chains.size).toBe(0);
    });
  });

  // ─── findCategoryTree — SEO meta pass-through (TASK-247) ─────────────────────
  //
  // The tree read uses Prisma `include` (no narrowing `select`), so every row —
  // root and nested child — already carries the full Category columns, including
  // the `metaTitle`/`metaDescription` admin overrides. These tests pin that
  // contract so a future `select` narrowing that drops the columns is caught.
  describe('findCategoryTree — SEO meta columns', () => {
    it('returns metaTitle/metaDescription at both root and nested-child level', async () => {
      findMany.mockResolvedValue([
        {
          id: 'root',
          name: 'Phone Cases',
          slug: 'phone-cases',
          description: null,
          image: null,
          parentId: null,
          isActive: true,
          sortOrder: 0,
          metaTitle: 'Phone Cases — Premium',
          metaDescription: 'Root override description.',
          children: [
            {
              id: 'child',
              name: 'iPhone Cases',
              slug: 'iphone-cases',
              description: null,
              image: null,
              parentId: 'root',
              isActive: true,
              sortOrder: 0,
              metaTitle: 'iPhone Cases | Store',
              metaDescription: 'Child override description.',
              children: [],
            },
          ],
        },
      ]);

      const tree = await repo.findCategoryTree();

      expect(tree[0].metaTitle).toBe('Phone Cases — Premium');
      expect(tree[0].metaDescription).toBe('Root override description.');
      expect(tree[0].children[0].metaTitle).toBe('iPhone Cases | Store');
      expect(tree[0].children[0].metaDescription).toBe('Child override description.');
    });

    // TASK-277: the sitemap's `lastModified` needs `updatedAt` on every tree
    // node — pinned the same way as the SEO meta columns above so a future
    // `select` narrowing that drops the column is caught.
    it('returns updatedAt at both root and nested-child level', async () => {
      const rootUpdatedAt = new Date('2026-07-01T10:00:00.000Z');
      const childUpdatedAt = new Date('2026-07-02T11:00:00.000Z');
      findMany.mockResolvedValue([
        {
          id: 'root',
          name: 'Phone Cases',
          slug: 'phone-cases',
          description: null,
          image: null,
          parentId: null,
          isActive: true,
          sortOrder: 0,
          metaTitle: null,
          metaDescription: null,
          updatedAt: rootUpdatedAt,
          children: [
            {
              id: 'child',
              name: 'iPhone Cases',
              slug: 'iphone-cases',
              description: null,
              image: null,
              parentId: 'root',
              isActive: true,
              sortOrder: 0,
              metaTitle: null,
              metaDescription: null,
              updatedAt: childUpdatedAt,
              children: [],
            },
          ],
        },
      ]);

      const tree = await repo.findCategoryTree();

      expect(tree[0].updatedAt).toEqual(rootUpdatedAt);
      expect(tree[0].children[0].updatedAt).toEqual(childUpdatedAt);
    });

    it('does not narrow the query with a `select` clause (relies on `include` full rows)', async () => {
      findMany.mockResolvedValue([]);

      await repo.findCategoryTree();

      expect(findMany).toHaveBeenCalledTimes(1);
      const arg = findMany.mock.calls[0][0];
      expect(arg).toHaveProperty('include');
      expect(arg).not.toHaveProperty('select');
    });
  });

  // ─── activate / deactivate (list row, TASK-2673) ───────────────────────────

  describe('activate / deactivate', () => {
    const LOADED_AT = '2026-01-01T00:00:00.000Z';

    it('writes through the version guard, then recomputes the branch visibility', async () => {
      txMock.category.updateMany.mockResolvedValue({ count: 1 });
      txMock.category.findUniqueOrThrow.mockResolvedValue({ id: 'cat-1', isActive: false });

      const result = await repo.deactivate('cat-1', LOADED_AT);

      expect(result).toEqual({ id: 'cat-1', isActive: false });
      expect(txMock.category.updateMany).toHaveBeenCalledWith({
        where: { id: 'cat-1', deletedAt: null, updatedAt: new Date(LOADED_AT) },
        data: { isActive: false },
      });
      expect(txMock.category.update).not.toHaveBeenCalled();
      // The tree lock and the raw recompute: no neighbour's `updatedAt` moves.
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(2);
    });

    it('refuses a stale row with 409 STALE_WRITE before the recompute', async () => {
      txMock.category.updateMany.mockResolvedValue({ count: 0 });
      txMock.category.findFirst.mockResolvedValue({ updatedAt: new Date() });

      await expect(repo.activate('cat-1', LOADED_AT)).rejects.toMatchObject({
        response: { error: 'STALE_WRITE' },
      });
      // Only the tree lock ran.
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      expect(txMock.category.findUniqueOrThrow).not.toHaveBeenCalled();
    });

    it('answers CategoryNotFoundError for a row gone meanwhile', async () => {
      txMock.category.updateMany.mockResolvedValue({ count: 0 });
      txMock.category.findFirst.mockResolvedValue(null);

      await expect(repo.activate('cat-1', LOADED_AT)).rejects.toBeInstanceOf(CategoryNotFoundError);
    });
  });

  // ─── setActiveMany (bulk status, TASK-293) ─────────────────────────────────

  describe('setActiveMany', () => {
    it('writes exactly the named ids and returns the refreshed tree with the row count', async () => {
      txMock.category.findMany
        .mockResolvedValueOnce([{ id: 'cat-1' }, { id: 'cat-2' }]) // existence check
        .mockResolvedValueOnce([]); // the in-tx admin-tree read
      txMock.category.updateMany.mockResolvedValue({ count: 2 });

      const result = await repo.setActiveMany(['cat-1', 'cat-2'], false);

      expect($transaction).toHaveBeenCalledTimes(1);
      // Deleted ids are unknown here (TASK-653): never flip a tombstone back on.
      expect(txMock.category.findMany).toHaveBeenNthCalledWith(1, {
        where: { id: { in: ['cat-1', 'cat-2'] }, deletedAt: null },
        select: { id: true },
      });
      expect(txMock.category.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['cat-1', 'cat-2'] }, deletedAt: null },
        data: { isActive: false },
      });
      expect(result.updatedCount).toBe(2);
      expect(result.tree).toEqual([]);
    });

    // All-or-nothing: a partially valid selection must not half-apply, or the panel would
    // report more rows changed than exist.
    it('rejects the whole batch when an id is unknown, naming the missing ones', async () => {
      txMock.category.findMany.mockResolvedValueOnce([{ id: 'cat-1' }]);

      await expect(repo.setActiveMany(['cat-1', 'ghost'], true)).rejects.toThrow(
        expect.objectContaining({
          constructor: CategoryNotFoundError,
          message: expect.stringContaining('ghost'),
        }) as Error,
      );

      expect(txMock.category.updateMany).not.toHaveBeenCalled();
    });

    it('never touches parentId or sortOrder (a status change is not a move)', async () => {
      txMock.category.findMany.mockResolvedValueOnce([{ id: 'cat-1' }]).mockResolvedValueOnce([]);
      txMock.category.updateMany.mockResolvedValue({ count: 1 });

      await repo.setActiveMany(['cat-1'], true);

      const data = txMock.category.updateMany.mock.calls[0][0].data;
      expect(data).toEqual({ isActive: true });
      // Only raw statements: the tree lock and the branch recompute (TASK-1032) —
      // no row write of `parentId` / `sortOrder` anywhere.
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(2);
      expect(txMock.category.update).not.toHaveBeenCalled();
    });
  });

  // ─── product-count rollup (TASK-408) ────────────────────────────────────────

  /**
   * The storefront lists a category's WHOLE subtree (TASK-236); the admin counted
   * only what a category filed directly. So the demo stand showed «Товари: 0» on a
   * parent whose page listed 19 products — two numbers about the same category
   * that could never agree. Both are now returned, and these tests pin which is
   * which: `productCount` direct, `subtreeProductCount` self + descendants.
   */
  describe('product counts — direct vs subtree', () => {
    const row = (
      id: string,
      parentId: string | null,
      products: number,
    ): Record<string, unknown> => ({
      id,
      name: id,
      slug: id,
      description: null,
      image: null,
      parentId,
      isActive: true,
      sortOrder: 0,
      metaTitle: null,
      metaDescription: null,
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      _count: { products },
    });

    describe('findCategoryTreeForAdmin', () => {
      // The headline case from the live run: a parent files nothing of its own.
      it('shows a childless-of-its-own parent the subtree total AND its direct 0', async () => {
        findMany.mockResolvedValue([row('root', null, 0), row('child', 'root', 19)]);

        const [rootNode] = await repo.findCategoryTreeForAdmin();

        expect(rootNode.productCount).toBe(0);
        expect(rootNode.subtreeProductCount).toBe(19);
        expect(rootNode.children[0].productCount).toBe(19);
        expect(rootNode.children[0].subtreeProductCount).toBe(19);
      });

      it('accumulates through every level and across sibling branches', async () => {
        findMany.mockResolvedValue([
          row('root', null, 1),
          row('mid', 'root', 0),
          row('leaf', 'mid', 3),
          row('sibling', 'root', 2),
        ]);

        const [rootNode] = await repo.findCategoryTreeForAdmin();
        const mid = rootNode.children.find((n) => n.id === 'mid')!;

        expect(mid.subtreeProductCount).toBe(3);
        expect(rootNode.subtreeProductCount).toBe(6);
      });

      // Same rule the tree structure already follows: a node unreachable from any
      // root is not in the tree, so it cannot contribute to anyone's total either.
      it('never counts a node that a parent cycle made unreachable', async () => {
        findMany.mockResolvedValue([row('root', null, 1), row('a', 'b', 10), row('b', 'a', 100)]);

        const tree = await repo.findCategoryTreeForAdmin();

        expect(tree.map((n) => n.id)).toEqual(['root']);
        expect(tree[0].subtreeProductCount).toBe(1);
      });
    });

    describe('findAllWithProductCount', () => {
      /**
       * The page read and the rollup read both go through `category.findMany`; the
       * rollup one is the bare `{ select: { id, parentId } }` projection.
       */
      const wireReads = (page: Array<Record<string, unknown>>): void => {
        findMany.mockImplementation((args: { select?: unknown }) =>
          Promise.resolve(
            args?.select
              ? [
                  { id: 'root', parentId: null },
                  { id: 'child', parentId: 'root' },
                ]
              : page,
          ),
        );
      };

      it('carries the subtree total for a parent whose descendants are off-page', async () => {
        // One row on the page — the child that holds the products is NOT on it,
        // which is exactly why the rollup cannot be computed from the page alone.
        wireReads([row('root', null, 0)]);
        count.mockResolvedValue(1);
        productGroupBy.mockResolvedValue([{ categoryId: 'child', _count: { _all: 19 } }]);

        const result = await repo.findAllWithProductCount({ page: 1, limit: 20 });

        expect(result.categories[0].productCount).toBe(0);
        expect(result.categories[0].subtreeProductCount).toBe(19);
      });

      it('leaves a leaf category with the same number in both fields', async () => {
        wireReads([row('child', 'root', 19)]);
        count.mockResolvedValue(1);
        productGroupBy.mockResolvedValue([{ categoryId: 'child', _count: { _all: 19 } }]);

        const result = await repo.findAllWithProductCount({ page: 1, limit: 20 });

        expect(result.categories[0].productCount).toBe(19);
        expect(result.categories[0].subtreeProductCount).toBe(19);
      });
    });

    describe('findWithProductCount', () => {
      it('adds up the whole subtree when the category has descendants', async () => {
        findFirst.mockResolvedValue({ id: 'root', name: 'Root' });
        queryRaw.mockResolvedValue([{ id: 'root' }, { id: 'child' }]);
        productCount.mockResolvedValueOnce(0).mockResolvedValueOnce(19);

        const result = await repo.findWithProductCount('root');

        expect(result!.productCount).toBe(0);
        expect(result!.subtreeProductCount).toBe(19);
      });

      // TASK-653: defence in depth — a tombstone is not found, even by id.
      it('reads live categories only', async () => {
        findFirst.mockResolvedValue(null);

        await expect(repo.findWithProductCount('gone')).resolves.toBeNull();
        expect(findFirst).toHaveBeenCalledWith({ where: { id: 'gone', deletedAt: null } });
        expect(productCount).not.toHaveBeenCalled();
      });

      // TASK-781: the number must equal what the listing below it shows — so a
      // product in a deactivated CHILD of the subtree, or a soft-deleted one, is
      // not counted. Both counts go through the one shared predicate.
      it('counts only publicly visible products, both directly and across the subtree', async () => {
        findFirst.mockResolvedValue({ id: 'root', name: 'Root' });
        queryRaw.mockResolvedValue([{ id: 'root' }, { id: 'child' }]);
        productCount.mockResolvedValue(0);

        await repo.findWithProductCount('root');

        expect(productCount).toHaveBeenNthCalledWith(1, {
          where: { categoryId: 'root', ...PUBLIC_PRODUCT_WHERE },
        });
        expect(productCount).toHaveBeenNthCalledWith(2, {
          where: { categoryId: { in: ['root', 'child'] }, ...PUBLIC_PRODUCT_WHERE },
        });
      });

      // A leaf's subtree is itself, so the second count would be the first one
      // re-run — skipping it keeps the common read exactly as cheap as it was.
      it('skips the second count for a leaf and reuses the direct one', async () => {
        findFirst.mockResolvedValue({ id: 'leaf', name: 'Leaf' });
        queryRaw.mockResolvedValue([{ id: 'leaf' }]);
        productCount.mockResolvedValue(4);

        const result = await repo.findWithProductCount('leaf');

        expect(result!.productCount).toBe(4);
        expect(result!.subtreeProductCount).toBe(4);
        expect(productCount).toHaveBeenCalledTimes(1);
      });
    });
  });
});

/**
 * `deleteSubtreeWithMove` (TASK-652) against a mocked transaction client — the
 * ORDER and SHAPE of what the transaction does. That it is actually atomic, that
 * the locks and raw CTEs work and that every read path then hides the tombstones is
 * proven on a real Postgres in `test/category-deletion.int-spec.ts`.
 */
describe('CategoryRepository — deleteSubtreeWithMove (TASK-652)', () => {
  let repo: CategoryRepository;
  const calls: string[] = [];

  const tx = {
    // Advisory locks and the branch-visibility recompute (TASK-1032) are both raw
    // statements — told apart by their SQL so the ordering assertions stay exact.
    $executeRaw: jest.fn((strings: TemplateStringsArray, ..._values: unknown[]) => {
      calls.push(strings.join('').includes('pg_advisory') ? 'lock' : 'refresh');
      return Promise.resolve(1);
    }),
    $queryRaw: jest.fn(),
    category: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      aggregate: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    product: { updateMany: jest.fn(), count: jest.fn(), findMany: jest.fn() },
    carousel: {
      updateMany: jest.fn(),
      count: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };

  const NOW = new Date('2026-09-26T12:00:00.000Z');
  const SUBTREE = [{ id: 'node' }, { id: 'child' }, { id: 'grandchild' }];
  /** The branch the mocks below describe, as the dialog's preview saw it (TASK-2551). */
  const SEEN = branchFingerprint(['node', 'child', 'grandchild'], ['p1', 'p2', 'p3'], []);
  const lockKeys = (): unknown[] => tx.$executeRaw.mock.calls.map((args) => args[1]);
  const liveUnless =
    (missing: string[], hidden: string[] = [], underHidden: string[] = []) =>
    ({ where }: { where: { id: string } }): Promise<unknown> =>
      Promise.resolve(
        missing.includes(where.id)
          ? null
          : where.id === 'node'
            ? { id: 'node', parentId: 'parent' }
            : {
                id: where.id,
                isActive: !hidden.includes(where.id),
                ancestorsActive: !underHidden.includes(where.id),
              },
      );

  beforeEach(async () => {
    jest.clearAllMocks();
    calls.length = 0;

    tx.category.findFirst.mockImplementation(liveUnless([]));
    tx.$queryRaw.mockResolvedValue(SUBTREE);
    tx.category.findMany.mockResolvedValue([
      { id: 'node', slug: 'cases' },
      { id: 'child', slug: 'iphone-cases' },
      { id: 'grandchild', slug: 'iphone-15-cases' },
    ]);
    // 3 live products and 1 soft-deleted one in the subtree.
    tx.product.updateMany.mockImplementation(({ where }: { where: { deletedAt: unknown } }) => {
      calls.push('products');
      return Promise.resolve({ count: where.deletedAt === null ? 3 : 1 });
    });
    tx.carousel.updateMany.mockImplementation(() => {
      calls.push('carousels');
      return Promise.resolve({ count: 1 });
    });
    tx.category.update.mockImplementation(() => {
      calls.push('tombstone');
      return Promise.resolve({});
    });
    tx.category.aggregate.mockResolvedValue({ _max: { sortOrder: 6 } });
    tx.category.create.mockResolvedValue({ id: 'new-target' });
    // The 3 live products of the subtree, as the fingerprint reads them (TASK-2551).
    tx.product.findMany.mockResolvedValue([{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CategoryRepository,
        {
          provide: PrismaService,
          useValue: {
            $transaction: jest.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
          },
        },
        { provide: SlugRedirectRepository, useValue: slugRedirectRepositoryMock },
      ],
    }).compile();
    repo = module.get(CategoryRepository);
  });

  it('moves products and carousels BEFORE tombstoning, and reports the counts', async () => {
    const result = await repo.deleteSubtreeWithMove(
      'node',
      { kind: 'existing', id: 'target' },
      SEEN,
      NOW,
    );

    expect(result).toEqual({
      targetId: 'target',
      targetCreated: false,
      subtreeIds: ['node', 'child', 'grandchild'],
      movedProducts: 4,
      movedLiveProducts: 3,
      switchedCarousels: 1,
    });
    // Locks first, then the moves (live, then soft-deleted), then the three tombstones,
    // then the branch-visibility recompute (TASK-1032) inside the same transaction.
    expect(calls.filter((c) => c !== 'lock')).toEqual([
      'products',
      'products',
      'carousels',
      'tombstone',
      'tombstone',
      'tombstone',
      'refresh',
    ]);
    expect(calls.lastIndexOf('lock')).toBeLessThan(calls.indexOf('products'));
  });

  // The hardest condition of decision B-2: no product is deleted or deactivated, and a
  // soft-deleted one moves too (the two statements together cover every deletedAt), so a
  // later restore never points at a tombstone.
  it('re-files EVERY product of the subtree and touches nothing but categoryId', async () => {
    await repo.deleteSubtreeWithMove('node', { kind: 'existing', id: 'target' }, SEEN, NOW);

    expect(tx.product.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.product.updateMany).toHaveBeenNthCalledWith(1, {
      where: { categoryId: { in: ['node', 'child', 'grandchild'] }, deletedAt: null },
      data: { categoryId: 'target' },
    });
    expect(tx.product.updateMany).toHaveBeenNthCalledWith(2, {
      where: { categoryId: { in: ['node', 'child', 'grandchild'] }, deletedAt: { not: null } },
      data: { categoryId: 'target' },
    });
    expect(tx.carousel.updateMany).toHaveBeenCalledWith({
      where: { categoryId: { in: ['node', 'child', 'grandchild'] } },
      data: { categoryId: 'target' },
    });
  });

  it('tombstones every subtree row: deletedAt, isActive=false, mangled slug', async () => {
    await repo.deleteSubtreeWithMove('node', { kind: 'existing', id: 'target' }, SEEN, NOW);

    expect(tx.category.update).toHaveBeenCalledWith({
      where: { id: 'child' },
      data: { deletedAt: NOW, isActive: false, slug: 'deleted:child:iphone-cases' },
    });
    expect(tx.category.update).toHaveBeenCalledTimes(3);
  });

  it('takes the tree lock first, then the sorted bucket locks of the node and its subtree', async () => {
    await repo.deleteSubtreeWithMove('node', { kind: 'existing', id: 'target' }, SEEN, NOW);

    const keys = lockKeys();
    expect(keys[0]).toBe('categories:__tree__');
    expect(keys.slice(1)).toEqual(
      ['categories:parent', 'categories:node', 'categories:child', 'categories:grandchild'].sort(),
    );
  });

  it('refuses a node that is missing or already deleted', async () => {
    tx.category.findFirst.mockImplementation(liveUnless(['node']));

    await expect(
      repo.deleteSubtreeWithMove('node', { kind: 'existing', id: 'target' }, SEEN, NOW),
    ).rejects.toBeInstanceOf(CategoryNotFoundError);
    expect(tx.category.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'node', deletedAt: null } }),
    );
    expect(tx.product.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a target inside the subtree — decided under the lock', async () => {
    await expect(
      repo.deleteSubtreeWithMove('node', { kind: 'existing', id: 'grandchild' }, SEEN, NOW),
    ).rejects.toBeInstanceOf(CategoryMoveTargetInSubtreeError);
    expect(tx.product.updateMany).not.toHaveBeenCalled();
    expect(tx.category.update).not.toHaveBeenCalled();
  });

  it('refuses a target that is missing or deleted', async () => {
    tx.category.findFirst.mockImplementation(liveUnless(['target']));

    await expect(
      repo.deleteSubtreeWithMove('node', { kind: 'existing', id: 'target' }, SEEN, NOW),
    ).rejects.toBeInstanceOf(CategoryMoveTargetNotFoundError);
    expect(tx.category.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'target', deletedAt: null } }),
    );
    expect(tx.product.updateMany).not.toHaveBeenCalled();
  });

  // TASK-1837: a hidden target takes every moved product off the storefront.
  describe('hidden existing target', () => {
    beforeEach(() => {
      tx.category.findFirst.mockImplementation(liveUnless([], ['target']));
    });

    it('refuses it without consent — decided under the lock, nothing written', async () => {
      await expect(
        repo.deleteSubtreeWithMove('node', { kind: 'existing', id: 'target' }, SEEN, NOW),
      ).rejects.toBeInstanceOf(CategoryMoveTargetHiddenError);
      expect(tx.category.findFirst).toHaveBeenCalledWith({
        where: { id: 'target', deletedAt: null },
        select: { id: true, isActive: true, ancestorsActive: true },
      });
      expect(lockKeys()[0]).toBe('categories:__tree__');
      expect(tx.product.updateMany).not.toHaveBeenCalled();
      expect(tx.carousel.updateMany).not.toHaveBeenCalled();
      expect(tx.category.update).not.toHaveBeenCalled();
    });

    it('refuses it when consent is explicitly false', async () => {
      await expect(
        repo.deleteSubtreeWithMove(
          'node',
          { kind: 'existing', id: 'target', allowHidden: false },
          SEEN,
          NOW,
        ),
      ).rejects.toBeInstanceOf(CategoryMoveTargetHiddenError);
      expect(tx.product.updateMany).not.toHaveBeenCalled();
    });

    it('moves into it with consent, exactly as into a visible one', async () => {
      const result = await repo.deleteSubtreeWithMove(
        'node',
        { kind: 'existing', id: 'target', allowHidden: true },
        SEEN,
        NOW,
      );

      expect(result.targetId).toBe('target');
      expect(result.movedProducts).toBe(4);
      expect(result.movedLiveProducts).toBe(3);
      expect(tx.product.updateMany).toHaveBeenCalledWith({
        where: { categoryId: { in: ['node', 'child', 'grandchild'] }, deletedAt: null },
        data: { categoryId: 'target' },
      });
      expect(tx.category.update).toHaveBeenCalledTimes(3);
    });

    it('does not need consent for a visible target', async () => {
      tx.category.findFirst.mockImplementation(liveUnless([]));

      await expect(
        repo.deleteSubtreeWithMove('node', { kind: 'existing', id: 'target' }, SEEN, NOW),
      ).resolves.toEqual(expect.objectContaining({ targetId: 'target' }));
    });
  });

  // TASK-2624: the storefront hides a category under a hidden ancestor too
  // (`isCategoryOnSale`), so such a target is a hidden target.
  describe('shown target under a hidden ancestor', () => {
    beforeEach(() => {
      tx.category.findFirst.mockImplementation(liveUnless([], [], ['target']));
    });

    it('refuses it without consent — nothing written', async () => {
      await expect(
        repo.deleteSubtreeWithMove('node', { kind: 'existing', id: 'target' }, SEEN, NOW),
      ).rejects.toBeInstanceOf(CategoryMoveTargetHiddenError);
      expect(tx.product.updateMany).not.toHaveBeenCalled();
      expect(tx.carousel.updateMany).not.toHaveBeenCalled();
      expect(tx.category.update).not.toHaveBeenCalled();
    });

    it('moves into it with consent', async () => {
      const result = await repo.deleteSubtreeWithMove(
        'node',
        { kind: 'existing', id: 'target', allowHidden: true },
        SEEN,
        NOW,
      );

      expect(result.targetId).toBe('target');
      expect(result.movedLiveProducts).toBe(3);
    });

    it('does not need consent when the whole chain is shown', async () => {
      tx.category.findFirst.mockImplementation(liveUnless([]));

      await expect(
        repo.deleteSubtreeWithMove('node', { kind: 'existing', id: 'target' }, SEEN, NOW),
      ).resolves.toEqual(expect.objectContaining({ targetId: 'target' }));
    });
  });

  it('refuses with TREE_STALE when a child appeared between the two subtree reads', async () => {
    tx.$queryRaw.mockResolvedValueOnce(SUBTREE).mockResolvedValueOnce([...SUBTREE, { id: 'new' }]);

    await expect(
      repo.deleteSubtreeWithMove('node', { kind: 'existing', id: 'target' }, SEEN, NOW),
    ).rejects.toBeInstanceOf(CategoryTreeStaleError);
    expect(tx.product.updateMany).not.toHaveBeenCalled();
  });

  describe('new target', () => {
    const newTarget = {
      kind: 'new' as const,
      name: 'Other',
      slug: 'other',
      parentId: 'elsewhere',
    };

    it('creates it at the end of its live bucket and moves everything into it', async () => {
      const result = await repo.deleteSubtreeWithMove('node', newTarget, SEEN, NOW);

      expect(tx.category.aggregate).toHaveBeenCalledWith({
        where: { parentId: 'elsewhere', deletedAt: null },
        _max: { sortOrder: true },
      });
      expect(tx.category.create).toHaveBeenCalledWith({
        data: { name: 'Other', slug: 'other', parentId: 'elsewhere', sortOrder: 7 },
        select: { id: true },
      });
      expect(result).toEqual(
        expect.objectContaining({ targetId: 'new-target', targetCreated: true }),
      );
      expect(tx.product.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { categoryId: 'new-target' } }),
      );
    });

    it('also locks the destination bucket', async () => {
      await repo.deleteSubtreeWithMove('node', newTarget, SEEN, NOW);

      expect(lockKeys()).toContain('categories:elsewhere');
    });

    it('refuses a parent inside the subtree', async () => {
      await expect(
        repo.deleteSubtreeWithMove('node', { ...newTarget, parentId: 'child' }, SEEN, NOW),
      ).rejects.toBeInstanceOf(CategoryMoveTargetInSubtreeError);
      expect(tx.category.create).not.toHaveBeenCalled();
    });

    it('refuses a missing or deleted parent', async () => {
      tx.category.findFirst.mockImplementation(liveUnless(['elsewhere']));

      await expect(repo.deleteSubtreeWithMove('node', newTarget, SEEN, NOW)).rejects.toBeInstanceOf(
        CategoryMoveTargetNotFoundError,
      );
      expect(tx.category.create).not.toHaveBeenCalled();
    });

    it('turns a slug collision at the unique index into CategorySlugConflictError', async () => {
      tx.category.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      await expect(repo.deleteSubtreeWithMove('node', newTarget, SEEN, NOW)).rejects.toBeInstanceOf(
        CategorySlugConflictError,
      );
      expect(tx.product.updateMany).not.toHaveBeenCalled();
    });
  });

  // TASK-655 (ДН-2.9): no target at all — only a TRULY empty leaf, decided under the lock.
  describe('no target (kind "none")', () => {
    const NONE = { kind: 'none' as const };
    /** An empty leaf: no subcategory, no live product. */
    const LEAF = branchFingerprint(['node'], [], []);

    beforeEach(() => {
      tx.$queryRaw.mockResolvedValue([{ id: 'node' }]);
      tx.product.findMany.mockResolvedValue([]);
      tx.category.findMany.mockResolvedValue([{ id: 'node', slug: 'cases' }]);
      tx.product.count.mockImplementation(() => {
        calls.push('count-products');
        return Promise.resolve(0);
      });
      tx.carousel.count.mockImplementation(() => {
        calls.push('count-carousels');
        return Promise.resolve(0);
      });
    });

    it('tombstones the single empty leaf without moving anything', async () => {
      const result = await repo.deleteSubtreeWithMove('node', NONE, LEAF, NOW);

      expect(result).toEqual({
        targetId: null,
        targetCreated: false,
        subtreeIds: ['node'],
        movedProducts: 0,
        movedLiveProducts: 0,
        switchedCarousels: 0,
      });
      expect(tx.product.updateMany).not.toHaveBeenCalled();
      expect(tx.carousel.updateMany).not.toHaveBeenCalled();
      expect(tx.category.create).not.toHaveBeenCalled();
      expect(tx.category.update).toHaveBeenCalledTimes(1);
      expect(tx.category.update).toHaveBeenCalledWith({
        where: { id: 'node' },
        data: { deletedAt: NOW, isActive: false, slug: 'deleted:node:cases' },
      });
      // The emptiness checks run under the locks, before the tombstone.
      expect(calls.lastIndexOf('lock')).toBeLessThan(calls.indexOf('count-products'));
      expect(calls.indexOf('count-carousels')).toBeLessThan(calls.indexOf('tombstone'));
    });

    // Invariant I1: a soft-deleted product must not be left on a tombstone, so the count
    // has NO deletedAt filter.
    it('counts products of every state — no deletedAt filter', async () => {
      await repo.deleteSubtreeWithMove('node', NONE, LEAF, NOW);

      expect(tx.product.count).toHaveBeenCalledWith({ where: { categoryId: 'node' } });
      expect(tx.carousel.count).toHaveBeenCalledWith({ where: { categoryId: 'node' } });
    });

    it('refuses a category with a live subcategory', async () => {
      tx.$queryRaw.mockResolvedValue(SUBTREE);
      const seenWithChildren = branchFingerprint(['node', 'child', 'grandchild'], [], []);

      await expect(
        repo.deleteSubtreeWithMove('node', NONE, seenWithChildren, NOW),
      ).rejects.toBeInstanceOf(CategoryMoveTargetRequiredError);
      expect(tx.category.update).not.toHaveBeenCalled();
    });

    it('refuses a category that still holds a product (even a soft-deleted one)', async () => {
      tx.product.count.mockResolvedValue(1);

      await expect(repo.deleteSubtreeWithMove('node', NONE, LEAF, NOW)).rejects.toBeInstanceOf(
        CategoryMoveTargetRequiredError,
      );
      expect(tx.category.update).not.toHaveBeenCalled();
    });

    it('refuses a category a carousel points at', async () => {
      tx.carousel.count.mockResolvedValue(1);

      await expect(repo.deleteSubtreeWithMove('node', NONE, LEAF, NOW)).rejects.toBeInstanceOf(
        CategoryMoveTargetRequiredError,
      );
      expect(tx.category.update).not.toHaveBeenCalled();
    });

    it('still refuses with TREE_STALE before checking emptiness', async () => {
      tx.$queryRaw
        .mockResolvedValueOnce([{ id: 'node' }])
        .mockResolvedValueOnce([{ id: 'node' }, { id: 'new' }]);

      await expect(repo.deleteSubtreeWithMove('node', NONE, LEAF, NOW)).rejects.toBeInstanceOf(
        CategoryTreeStaleError,
      );
      expect(tx.product.count).not.toHaveBeenCalled();
      expect(tx.category.update).not.toHaveBeenCalled();
    });
  });
});

describe('CategoryRepository — deleteSubtreeWithMove × the previewed branch (TASK-2551)', () => {
  let repo: CategoryRepository;
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn(),
    category: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
    },
    product: { updateMany: jest.fn(), findMany: jest.fn() },
    carousel: { updateMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
  };
  const NOW = new Date('2026-11-25T12:00:00.000Z');
  const TARGET = { kind: 'existing', id: 'target' } as const;
  /** What the dialog's preview saw: 3 categories, 3 live products. */
  const PREVIEW = branchFingerprint(['node', 'child', 'grandchild'], ['p1', 'p2', 'p3'], []);
  const products = (...ids: string[]) => ids.map((id) => ({ id }));

  beforeEach(async () => {
    jest.clearAllMocks();
    tx.category.findFirst.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve(
        where.id === 'node'
          ? { id: 'node', parentId: 'parent' }
          : { id: where.id, isActive: true, ancestorsActive: true },
      ),
    );
    tx.$queryRaw.mockResolvedValue([{ id: 'node' }, { id: 'child' }, { id: 'grandchild' }]);
    tx.category.findMany.mockResolvedValue([
      { id: 'node', slug: 'a' },
      { id: 'child', slug: 'b' },
      { id: 'grandchild', slug: 'c' },
    ]);
    tx.product.findMany.mockResolvedValue(products('p1', 'p2', 'p3'));
    tx.product.updateMany.mockResolvedValue({ count: 0 });
    tx.carousel.updateMany.mockResolvedValue({ count: 0 });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CategoryRepository,
        {
          provide: PrismaService,
          useValue: {
            $transaction: jest.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
          },
        },
        { provide: SlugRedirectRepository, useValue: slugRedirectRepositoryMock },
      ],
    }).compile();
    repo = module.get(CategoryRepository);
  });

  const expectNothingWritten = () => {
    expect(tx.product.updateMany).not.toHaveBeenCalled();
    expect(tx.carousel.updateMany).not.toHaveBeenCalled();
    expect(tx.category.update).not.toHaveBeenCalled();
  };

  it('deletes when the branch is exactly what the preview saw — in any read order', async () => {
    tx.product.findMany.mockResolvedValue(products('p3', 'p1', 'p2'));
    tx.$queryRaw.mockResolvedValue([{ id: 'grandchild' }, { id: 'node' }, { id: 'child' }]);

    await expect(repo.deleteSubtreeWithMove('node', TARGET, PREVIEW, NOW)).resolves.toEqual(
      expect.objectContaining({ targetId: 'target' }),
    );
    // Fingerprinted under the locks, on the transaction client, live products only.
    expect(tx.product.findMany).toHaveBeenCalledWith({
      where: { categoryId: { in: ['grandchild', 'node', 'child'] }, deletedAt: null },
      select: { id: true },
    });
    expect(tx.category.update).toHaveBeenCalledTimes(3);
  });

  it('a subcategory was removed since the preview → TREE_STALE, nothing written', async () => {
    const sawFour = branchFingerprint(
      ['node', 'child', 'grandchild', 'gone'],
      ['p1', 'p2', 'p3'],
      [],
    );

    await expect(repo.deleteSubtreeWithMove('node', TARGET, sawFour, NOW)).rejects.toBeInstanceOf(
      CategoryTreeStaleError,
    );
    expectNothingWritten();
  });

  it('a product was added to the branch since the preview → TREE_STALE, nothing written', async () => {
    tx.product.findMany.mockResolvedValue(products('p1', 'p2', 'p3', 'p4'));

    await expect(repo.deleteSubtreeWithMove('node', TARGET, PREVIEW, NOW)).rejects.toBeInstanceOf(
      CategoryTreeStaleError,
    );
    expectNothingWritten();
  });

  it('a product was moved out of the branch since the preview → TREE_STALE, nothing written', async () => {
    tx.product.findMany.mockResolvedValue(products('p1', 'p2'));

    await expect(repo.deleteSubtreeWithMove('node', TARGET, PREVIEW, NOW)).rejects.toBeInstanceOf(
      CategoryTreeStaleError,
    );
    expectNothingWritten();
  });

  it('a product swapped for another (same count) is still a different branch → TREE_STALE', async () => {
    tx.product.findMany.mockResolvedValue(products('p1', 'p2', 'p9'));

    await expect(repo.deleteSubtreeWithMove('node', TARGET, PREVIEW, NOW)).rejects.toBeInstanceOf(
      CategoryTreeStaleError,
    );
    expectNothingWritten();
  });
});

describe('CategoryRepository — countDeletionImpact (TASK-652)', () => {
  it('counts the live subtree minus self, ALL non-deleted products and names the carousels', async () => {
    const productCount = jest.fn().mockResolvedValue(3);
    const liveProducts = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'];
    const productFindMany = jest.fn().mockResolvedValue(liveProducts.map((id) => ({ id })));
    const carouselFindMany = jest.fn().mockResolvedValue([
      { id: 'car-1', title: 'Навушники тижня' },
      { id: 'car-2', title: 'Чохли' },
    ]);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CategoryRepository,
        {
          provide: PrismaService,
          useValue: {
            $queryRaw: jest.fn().mockResolvedValue([{ id: 'node' }, { id: 'child' }]),
            product: { count: productCount, findMany: productFindMany },
            carousel: { findMany: carouselFindMany },
          },
        },
        { provide: SlugRedirectRepository, useValue: slugRedirectRepositoryMock },
      ],
    }).compile();
    const repo = module.get(CategoryRepository);

    await expect(repo.countDeletionImpact('node')).resolves.toEqual({
      subcategoryCount: 1,
      productCount: 9,
      carouselCount: 2,
      // TASK-1776: the dialog names them — carouselCount stays their number.
      carousels: [
        { id: 'car-1', name: 'Навушники тижня' },
        { id: 'car-2', name: 'Чохли' },
      ],
      deletedProductCount: 3,
      // TASK-2551 / TASK-2612: the same three sets the counts and names describe.
      branchVersion: branchFingerprint(['node', 'child'], liveProducts, ['car-1', 'car-2']),
    });
    // Inactive products move too, so the preview must not apply the public rule.
    expect(productFindMany).toHaveBeenCalledWith({
      where: { categoryId: { in: ['node', 'child'] }, deletedAt: null },
      select: { id: true },
    });
    // TASK-655: the soft-deleted ones are counted apart — they block a target-less delete.
    expect(productCount).toHaveBeenCalledWith({
      where: { categoryId: { in: ['node', 'child'] }, deletedAt: { not: null } },
    });
    // The same where as the switch in deleteSubtreeWithMove — no status filter.
    expect(carouselFindMany).toHaveBeenCalledWith({
      where: { categoryId: { in: ['node', 'child'] } },
      select: { id: true, title: true },
      orderBy: [{ title: 'asc' }, { id: 'asc' }],
    });
  });
});
