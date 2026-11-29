import { Test, TestingModule } from '@nestjs/testing';
import { PageKind, PublishStatus, SlugRedirectEntity } from '@prisma/client';
import { PrismaService } from '../prisma';
import { SlugRedirectRepository } from '../slug-redirect';
import { PageRepository } from './pages.repository';
import { ReorderStaleError, buildSortOrderUpdate } from '../common/reorder';

const mockPage = {
  id: 'page-uuid-1',
  slug: 'privacy-policy',
  kind: PageKind.LEGAL,
  title: 'Privacy Policy',
  content: '<p>Hello</p>',
  excerpt: null,
  metaTitle: null,
  metaDescription: null,
  status: PublishStatus.PUBLISHED,
  publishedAt: new Date('2026-01-01T00:00:00.000Z'),
  scheduledAt: null,
  isActive: true,
  sortOrder: 0,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

/**
 * ONE page delegate shared by the singleton client and the transaction client: the
 * repository reads/writes through `tx.page` inside a transaction (create, reorder, a
 * slug-rename update) and through `this.prisma.page` outside one, and the assertions do
 * not care which.
 */
const pageDelegate = {
  findMany: jest.fn(),
  findFirst: jest.fn(),
  findUnique: jest.fn(),
  findUniqueOrThrow: jest.fn(),
  count: jest.fn(),
  aggregate: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  updateMany: jest.fn(),
  delete: jest.fn(),
};

const txMock = {
  page: pageDelegate,
  // `pg_advisory_xact_lock` — taken by `create` and by `reorderAll`.
  $executeRaw: jest.fn(),
};

const prismaMock = {
  page: pageDelegate,
  $transaction: jest.fn((cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)),
};

const slugRedirectRepositoryMock = {
  recordRename: jest.fn(),
};

describe('PageRepository', () => {
  let repository: PageRepository;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PageRepository,
        { provide: PrismaService, useValue: prismaMock },
        { provide: SlugRedirectRepository, useValue: slugRedirectRepositoryMock },
      ],
    }).compile();

    repository = module.get<PageRepository>(PageRepository);
  });

  describe('findAll', () => {
    it('returns only PUBLISHED pages with a total count', async () => {
      prismaMock.page.findMany.mockResolvedValue([mockPage]);
      prismaMock.page.count.mockResolvedValue(1);

      const result = await repository.findAll({ page: 1, limit: 20 });

      expect(result).toEqual({ pages: [mockPage], total: 1 });
      // HUB rows are excluded even without an explicit kind — they are not pages.
      const publicWhere = {
        status: PublishStatus.PUBLISHED,
        kind: { not: PageKind.HUB },
      };
      expect(prismaMock.page.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: publicWhere, skip: 0, take: 20 }),
      );
      expect(prismaMock.page.count).toHaveBeenCalledWith({ where: publicWhere });
    });

    it('narrows to one kind when asked (the /legal hub never lists help pages)', async () => {
      prismaMock.page.findMany.mockResolvedValue([]);
      prismaMock.page.count.mockResolvedValue(0);

      await repository.findAll({ page: 1, limit: 20, kind: PageKind.LEGAL });

      expect(prismaMock.page.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: PublishStatus.PUBLISHED, kind: PageKind.LEGAL },
        }),
      );
    });

    it('computes skip from page/limit', async () => {
      prismaMock.page.findMany.mockResolvedValue([]);
      prismaMock.page.count.mockResolvedValue(0);

      await repository.findAll({ page: 3, limit: 10 });

      expect(prismaMock.page.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 20, take: 10 }),
      );
    });
  });

  describe('findBySlug', () => {
    it('filters by slug and status = PUBLISHED', async () => {
      prismaMock.page.findFirst.mockResolvedValue(mockPage);

      const result = await repository.findBySlug('privacy-policy');

      expect(result).toBe(mockPage);
      expect(prismaMock.page.findFirst).toHaveBeenCalledWith({
        where: {
          slug: 'privacy-policy',
          status: PublishStatus.PUBLISHED,
          // No kind asked for → any kind BUT hub: a hub row is not a document.
          kind: { not: PageKind.HUB },
        },
        // TASK-566: a slug may now be live under /legal AND /info at once, so the
        // kind-agnostic read must pick the same row every time.
        orderBy: { kind: 'asc' },
      });
    });

    // TASK-435 — the ONE place the "a page of one kind never answers another
    // route's request" invariant is enforced.
    it('narrows to the requested kind so /legal cannot serve an INFO page', async () => {
      prismaMock.page.findFirst.mockResolvedValue(null);

      await repository.findBySlug('about', PageKind.LEGAL);

      expect(prismaMock.page.findFirst).toHaveBeenCalledWith({
        where: { slug: 'about', status: PublishStatus.PUBLISHED, kind: PageKind.LEGAL },
        orderBy: { kind: 'asc' },
      });
    });
  });

  describe('findById', () => {
    it('looks up by id with no status filter', async () => {
      prismaMock.page.findUnique.mockResolvedValue(mockPage);

      const result = await repository.findById('page-uuid-1');

      expect(result).toBe(mockPage);
      expect(prismaMock.page.findUnique).toHaveBeenCalledWith({ where: { id: 'page-uuid-1' } });
    });
  });

  // TASK-566 — a slug is unique per kind, so the uniqueness probe is an ADDRESS read.
  describe('findBySlugAny', () => {
    it('reads the (kind, slug) unique key regardless of status', async () => {
      prismaMock.page.findUnique.mockResolvedValue(mockPage);

      const result = await repository.findBySlugAny('delivery', PageKind.INFO);

      expect(result).toBe(mockPage);
      expect(prismaMock.page.findUnique).toHaveBeenCalledWith({
        where: { kind_slug: { kind: PageKind.INFO, slug: 'delivery' } },
      });
    });
  });

  describe('findAllAdmin', () => {
    it('returns all pages when no status filter is given', async () => {
      prismaMock.page.findMany.mockResolvedValue([mockPage]);
      prismaMock.page.count.mockResolvedValue(1);

      const result = await repository.findAllAdmin({ page: 1, limit: 20 });

      expect(result).toEqual({ pages: [mockPage], total: 1 });
      expect(prismaMock.page.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {} }));
    });

    // The panel is where hub meta tags are edited, so an ABSENT kind must keep
    // HUB rows in — the opposite of the public list's rule.
    it('applies the kind filter when a tab is selected', async () => {
      prismaMock.page.findMany.mockResolvedValue([]);
      prismaMock.page.count.mockResolvedValue(0);

      await repository.findAllAdmin({ page: 1, limit: 20, kind: PageKind.HUB });

      expect(prismaMock.page.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { kind: PageKind.HUB } }),
      );
    });

    it('applies the status filter when provided', async () => {
      prismaMock.page.findMany.mockResolvedValue([]);
      prismaMock.page.count.mockResolvedValue(0);

      await repository.findAllAdmin({ page: 1, limit: 20, status: PublishStatus.DRAFT });

      expect(prismaMock.page.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { status: PublishStatus.DRAFT } }),
      );
    });

    // TASK-357: an operator hunting for a legal page usually remembers its URL, not its
    // exact heading — so the search spans slug as well as title.
    it('searches title AND slug case-insensitively', async () => {
      prismaMock.page.findMany.mockResolvedValue([]);
      prismaMock.page.count.mockResolvedValue(0);

      await repository.findAllAdmin({ page: 1, limit: 20, search: 'ДоСтАв' });

      expect(prismaMock.page.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [
              { title: { contains: 'ДоСтАв', mode: 'insensitive' } },
              { slug: { contains: 'ДоСтАв', mode: 'insensitive' } },
            ],
          },
        }),
      );
    });
  });

  describe('create', () => {
    it('persists the page and derives isActive from status', async () => {
      prismaMock.page.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
      prismaMock.page.create.mockResolvedValue(mockPage);

      await repository.create({
        slug: 'privacy-policy',
        kind: PageKind.LEGAL,
        title: 'Privacy Policy',
        content: '<p>Hello</p>',
        status: PublishStatus.PUBLISHED,
        publishedAt: mockPage.publishedAt,
        scheduledAt: null,
      });

      expect(prismaMock.page.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          slug: 'privacy-policy',
          kind: PageKind.LEGAL,
          title: 'Privacy Policy',
          content: '<p>Hello</p>',
          status: PublishStatus.PUBLISHED,
          publishedAt: mockPage.publishedAt,
          scheduledAt: null,
          isActive: true,
          sortOrder: 0,
        }),
      });
    });

    it('sets isActive = false for a DRAFT create', async () => {
      prismaMock.page.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
      prismaMock.page.create.mockResolvedValue(mockPage);

      await repository.create({
        slug: 'faq',
        kind: PageKind.INFO,
        title: 'FAQ',
        content: '<p>x</p>',
        status: PublishStatus.DRAFT,
        publishedAt: null,
        scheduledAt: null,
      });

      expect(prismaMock.page.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ status: PublishStatus.DRAFT, isActive: false }),
      });
    });

    // TASK-428: the whole point of the change — a new page lands at the END, not on
    // top of the first one.
    it('appends the page to the END of the list (max + 1) under the list lock', async () => {
      prismaMock.page.aggregate.mockResolvedValue({ _max: { sortOrder: 6 } });
      prismaMock.page.create.mockResolvedValue({ ...mockPage, sortOrder: 7 });

      await repository.create({
        slug: 'returns',
        kind: PageKind.LEGAL,
        title: 'Returns',
        content: '<p>x</p>',
        status: PublishStatus.DRAFT,
        publishedAt: null,
        scheduledAt: null,
      });

      // The max read MUST happen inside the locked transaction, or two concurrent
      // appends both read the same max and collide on one slot.
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      expect(prismaMock.page.aggregate).toHaveBeenCalledWith({ _max: { sortOrder: true } });
      expect(prismaMock.page.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ sortOrder: 7 }),
      });
    });

    it('honours an explicit sortOrder without reading max', async () => {
      prismaMock.page.create.mockResolvedValue({ ...mockPage, sortOrder: 3 });

      await repository.create({
        slug: 'terms',
        kind: PageKind.LEGAL,
        title: 'Terms',
        content: '<p>x</p>',
        status: PublishStatus.DRAFT,
        publishedAt: null,
        scheduledAt: null,
        sortOrder: 3,
      });

      expect(prismaMock.page.aggregate).not.toHaveBeenCalled();
      expect(prismaMock.page.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ sortOrder: 3 }),
      });
    });
  });

  // ─── reorderAll (TASK-428) ─────────────────────────────────────────────────

  describe('reorderAll', () => {
    const a = 'page-uuid-1';
    const b = 'page-uuid-2';

    it('locks the list, writes the index as sortOrder and returns the refreshed list', async () => {
      prismaMock.page.findMany
        // 1) the in-transaction snapshot of the list's membership AND its current slots
        .mockResolvedValueOnce([
          { id: a, sortOrder: 0 },
          { id: b, sortOrder: 1 },
        ])
        // 2) the refreshed admin list, read inside the same transaction
        .mockResolvedValueOnce([
          { ...mockPage, id: b, sortOrder: 0 },
          { ...mockPage, sortOrder: 1 },
        ]);

      const result = await repository.reorderAll([b, a], [a, b]);

      expect(result.total).toBe(2);
      // The lock, then ONE raw sort-order write (TASK-2667) — never `updateMany`, which
      // would re-stamp `updatedAt`, the edit form's version token.
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(2);
      expect(txMock.$executeRaw).toHaveBeenLastCalledWith(
        buildSortOrderUpdate('page', [
          { id: b, sortOrder: 0 },
          { id: a, sortOrder: 1 },
        ]),
      );
      expect(prismaMock.page.updateMany).not.toHaveBeenCalled();
    });

    it('rejects a PARTIAL ordering (a row appeared underneath the client) as stale', async () => {
      prismaMock.page.findMany.mockResolvedValueOnce([{ id: a }, { id: b }]);

      await expect(repository.reorderAll([a], [a, b])).rejects.toBeInstanceOf(ReorderStaleError);
      expect(prismaMock.page.updateMany).not.toHaveBeenCalled();
    });

    /**
     * TASK-429 / review finding #3 — the regression that makes this repository's snapshot
     * select `sortOrder` at all.
     *
     * `Page.updatedAt` is `@updatedAt`, and the storefront publishes it as the document's
     * revision date: `sitemap.ts` → `lastModified`, plus the «Оновлено …» line on `/legal`
     * and on every `/legal/<slug>`. A full-bucket rewrite therefore made ONE drag announce
     * to customers that the privacy policy, the terms and the returns policy had all been
     * rewritten that day — permanently, since no history column holds the real dates.
     * A row that is not handed to `updateMany` is a row Prisma never re-stamps.
     */
    it('never writes a page that did not move, so its updatedAt is not re-stamped', async () => {
      const c = 'page-uuid-3';
      prismaMock.page.findMany
        .mockResolvedValueOnce([
          { id: a, sortOrder: 0 },
          { id: b, sortOrder: 1 },
          { id: c, sortOrder: 2 },
        ])
        .mockResolvedValueOnce([mockPage, mockPage, mockPage]);

      // Only the last two swap; `a` stays first.
      await repository.reorderAll([a, c, b], [a, b, c]);

      // The snapshot MUST carry the current slots — without them nothing can be skipped.
      expect(prismaMock.page.findMany).toHaveBeenNthCalledWith(1, {
        select: { id: true, sortOrder: true },
        // …in the admin list's order, which `expectedIds` is compared against (TASK-2606).
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      });
      // `a` is not in the statement at all.
      expect(txMock.$executeRaw).toHaveBeenLastCalledWith(
        buildSortOrderUpdate('page', [
          { id: c, sortOrder: 1 },
          { id: b, sortOrder: 2 },
        ]),
      );
    });
  });

  describe('update', () => {
    /** TASK-2537: every edit echoes the `updatedAt` its form loaded. */
    const LOADED_AT = '2026-01-01T00:00:00.000Z';

    beforeEach(() => {
      pageDelegate.updateMany.mockResolvedValue({ count: 1 });
      pageDelegate.findUniqueOrThrow.mockResolvedValue(mockPage);
    });

    it('forwards partial data without touching status when omitted — guarded by the loaded version', async () => {
      await repository.update('page-uuid-1', { title: 'Renamed' }, LOADED_AT);

      expect(pageDelegate.updateMany).toHaveBeenCalledWith({
        where: { id: 'page-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: { title: 'Renamed' },
      });
    });

    it('writes the derived isActive mirror when status changes', async () => {
      await repository.update(
        'page-uuid-1',
        { status: PublishStatus.PUBLISHED, publishedAt: mockPage.publishedAt },
        LOADED_AT,
      );

      expect(pageDelegate.updateMany).toHaveBeenCalledWith({
        where: { id: 'page-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: expect.objectContaining({
          status: PublishStatus.PUBLISHED,
          publishedAt: mockPage.publishedAt,
          isActive: true,
        }),
      });
    });

    it('records no redirect when slugRename is absent, and echoes the row re-read in the transaction', async () => {
      const result = await repository.update('page-uuid-1', { title: 'Renamed' }, LOADED_AT);

      expect(result).toBe(mockPage);
      expect(slugRedirectRepositoryMock.recordRename).not.toHaveBeenCalled();
    });

    it('refuses a stale save with 409 STALE_WRITE before any redirect is recorded (TASK-2537)', async () => {
      pageDelegate.updateMany.mockResolvedValue({ count: 0 });
      pageDelegate.findFirst.mockResolvedValue({ updatedAt: new Date() });

      await expect(
        repository.update('page-uuid-1', { slug: 'new-slug' }, LOADED_AT, {
          from: { kind: PageKind.LEGAL, slug: 'privacy-policy' },
          to: { kind: PageKind.LEGAL, slug: 'new-slug' },
        }),
      ).rejects.toMatchObject({ response: { error: 'STALE_WRITE' } });
      expect(slugRedirectRepositoryMock.recordRename).not.toHaveBeenCalled();
    });

    it('runs the page update + recordRename inside one transaction when slugRename is given', async () => {
      const renamed = { ...mockPage, slug: 'new-slug' };
      pageDelegate.findUniqueOrThrow.mockResolvedValue(renamed);

      const result = await repository.update('page-uuid-1', { slug: 'new-slug' }, LOADED_AT, {
        from: { kind: PageKind.LEGAL, slug: 'privacy-policy' },
        to: { kind: PageKind.LEGAL, slug: 'new-slug' },
      });

      expect(result).toBe(renamed);
      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      expect(pageDelegate.updateMany).toHaveBeenCalledWith({
        where: { id: 'page-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: { slug: 'new-slug' },
      });
      // The ledger write receives the SAME transaction client the update ran on — which
      // is what makes the rename and the redirect atomic.
      // TASK-566: the redirect is recorded between ADDRESSES — the page kind is the
      // namespace, so a LEGAL rename never touches an INFO page's aliases of the same slug.
      expect(slugRedirectRepositoryMock.recordRename).toHaveBeenCalledWith(
        txMock,
        SlugRedirectEntity.PAGE,
        { scope: PageKind.LEGAL, slug: 'privacy-policy' },
        { scope: PageKind.LEGAL, slug: 'new-slug' },
      );
      expect(pageDelegate.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
        slugRedirectRepositoryMock.recordRename.mock.invocationCallOrder[0],
      );
    });

    it('records a kind move that keeps the slug as a move between namespaces (TASK-566)', async () => {
      await repository.update('page-uuid-1', { kind: PageKind.INFO }, LOADED_AT, {
        from: { kind: PageKind.LEGAL, slug: 'delivery' },
        to: { kind: PageKind.INFO, slug: 'delivery' },
      });

      expect(slugRedirectRepositoryMock.recordRename).toHaveBeenCalledWith(
        txMock,
        SlugRedirectEntity.PAGE,
        { scope: PageKind.LEGAL, slug: 'delivery' },
        { scope: PageKind.INFO, slug: 'delivery' },
      );
    });
  });

  describe('publish / unpublish', () => {
    /** TASK-2673: the list row's version. */
    const LOADED_AT = '2026-01-01T00:00:00.000Z';

    beforeEach(() => {
      pageDelegate.updateMany.mockResolvedValue({ count: 1 });
      pageDelegate.findUniqueOrThrow.mockResolvedValue(mockPage);
    });

    it('publish sets status PUBLISHED, stamps publishedAt, clears scheduledAt, isActive true — guarded by the row version', async () => {
      const now = new Date('2026-07-05T00:00:00.000Z');

      const result = await repository.publish('page-uuid-1', LOADED_AT, now);

      expect(pageDelegate.updateMany).toHaveBeenCalledWith({
        where: { id: 'page-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: {
          status: PublishStatus.PUBLISHED,
          publishedAt: now,
          scheduledAt: null,
          isActive: true,
        },
      });
      expect(result).toBe(mockPage);
    });

    it('unpublish sets status DRAFT, clears timestamps, isActive false — guarded by the row version', async () => {
      await repository.unpublish('page-uuid-1', LOADED_AT);

      expect(pageDelegate.updateMany).toHaveBeenCalledWith({
        where: { id: 'page-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: {
          status: PublishStatus.DRAFT,
          publishedAt: null,
          scheduledAt: null,
          isActive: false,
        },
      });
    });

    it('refuses a stale row action with 409 STALE_WRITE', async () => {
      pageDelegate.updateMany.mockResolvedValue({ count: 0 });
      pageDelegate.findFirst.mockResolvedValue({ updatedAt: new Date() });

      await expect(repository.unpublish('page-uuid-1', LOADED_AT)).rejects.toMatchObject({
        response: { error: 'STALE_WRITE' },
      });
    });
  });

  describe('publishDue', () => {
    it('flips due SCHEDULED rows to PUBLISHED and returns the count', async () => {
      prismaMock.page.updateMany.mockResolvedValue({ count: 3 });
      const now = new Date('2026-07-05T12:00:00.000Z');

      const count = await repository.publishDue(now);

      expect(count).toBe(3);
      expect(prismaMock.page.updateMany).toHaveBeenCalledWith({
        where: { status: PublishStatus.SCHEDULED, scheduledAt: { lte: now } },
        data: {
          status: PublishStatus.PUBLISHED,
          publishedAt: now,
          scheduledAt: null,
          isActive: true,
        },
      });
    });
  });

  describe('revalidateTarget', () => {
    it('exposes the pages cache target for the scheduler', () => {
      // Coarse on purpose: the scheduler flips a batch and never learns which
      // rows it flipped, so it purges every root a page can appear on.
      expect(repository.revalidateTarget).toEqual({
        tags: ['pages'],
        paths: ['/legal', '/info', '/categories', '/blog', '/contact', '/promo', '/products'],
      });
    });
  });

  describe('delete', () => {
    it('hard-deletes by id', async () => {
      prismaMock.page.delete.mockResolvedValue(mockPage);

      await repository.delete('page-uuid-1');

      expect(prismaMock.page.delete).toHaveBeenCalledWith({ where: { id: 'page-uuid-1' } });
    });
  });
});
