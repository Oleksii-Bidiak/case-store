import { Test, TestingModule } from '@nestjs/testing';
import { BannerPlacement, PublishStatus } from '@prisma/client';
import { PrismaService } from '../prisma';
import { BannerRepository } from './banners.repository';
import { ReorderStaleError, buildSortOrderUpdate } from '../common/reorder';

const mockBanner = {
  id: 'banner-uuid-1',
  placement: BannerPlacement.HERO_SLIDE,
  title: 'Summer Sale',
  subtitle: 'Up to -50%',
  imageUrl: 'http://localhost:3001/uploads/content/summer.webp',
  imageBlurDataUrl: null,
  ctaLabel: 'Shop now',
  ctaHref: '/catalog',
  theme: 'accent',
  sortOrder: 0,
  status: PublishStatus.PUBLISHED,
  publishedAt: new Date('2026-07-01T00:00:00.000Z'),
  scheduledAt: null,
  scheduledUntil: null,
  createdAt: new Date('2026-07-01T00:00:00.000Z'),
  updatedAt: new Date('2026-07-01T00:00:00.000Z'),
};

/**
 * ONE banner delegate shared by the singleton client and the transaction client: the
 * repository reads/writes through `tx.banner` inside a transaction (create + reorder) and
 * through `this.prisma.banner` outside one, and the assertions do not care which.
 */
const bannerDelegate = {
  findMany: jest.fn(),
  count: jest.fn(),
  findUnique: jest.fn(),
  findUniqueOrThrow: jest.fn(),
  findFirst: jest.fn(),
  aggregate: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  updateMany: jest.fn(),
  delete: jest.fn(),
};

const txMock = {
  banner: bannerDelegate,
  // `pg_advisory_xact_lock` — taken by `create` and by `reorderPlacement`.
  $executeRaw: jest.fn(),
};

const prismaMock = {
  banner: bannerDelegate,
  $transaction: jest.fn((cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)),
};

describe('BannerRepository', () => {
  let repository: BannerRepository;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [BannerRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();

    repository = module.get<BannerRepository>(BannerRepository);
  });

  describe('findAllPublished', () => {
    it('returns only PUBLISHED banners ordered by placement then sortOrder', async () => {
      prismaMock.banner.findMany.mockResolvedValue([mockBanner]);

      const result = await repository.findAllPublished();

      expect(result).toEqual([mockBanner]);
      expect(prismaMock.banner.findMany).toHaveBeenCalledWith({
        where: { status: PublishStatus.PUBLISHED },
        orderBy: [{ placement: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      });
    });

    it('applies the placement filter when provided', async () => {
      prismaMock.banner.findMany.mockResolvedValue([]);

      await repository.findAllPublished({ placement: BannerPlacement.PROMO_TILE });

      expect(prismaMock.banner.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: PublishStatus.PUBLISHED, placement: BannerPlacement.PROMO_TILE },
        }),
      );
    });
  });

  describe('findAllAdmin', () => {
    it('returns all banners when no filters are given', async () => {
      prismaMock.banner.findMany.mockResolvedValue([mockBanner]);

      const result = await repository.findAllAdmin();

      expect(result).toEqual({ banners: [mockBanner], total: 1 });
      expect(prismaMock.banner.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} }),
      );
    });

    it('applies placement and status filters when provided', async () => {
      prismaMock.banner.findMany.mockResolvedValue([]);

      await repository.findAllAdmin({
        placement: BannerPlacement.ANNOUNCEMENT_BAR,
        status: PublishStatus.DRAFT,
      });

      expect(prismaMock.banner.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            placement: BannerPlacement.ANNOUNCEMENT_BAR,
            status: PublishStatus.DRAFT,
          },
        }),
      );
    });

    it('matches the title case-insensitively when searching', async () => {
      prismaMock.banner.findMany.mockResolvedValue([]);

      await repository.findAllAdmin({ search: 'ЗнИж' });

      expect(prismaMock.banner.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { title: { contains: 'ЗнИж', mode: 'insensitive' } },
        }),
      );
    });

    // TASK-357: absence of page/limit is the "return everything" signal the reorder UI
    // depends on — no skip/take, and no second round-trip just to count what we already hold.
    it('skips both pagination and the count query when page and limit are absent', async () => {
      prismaMock.banner.findMany.mockResolvedValue([mockBanner]);

      await repository.findAllAdmin();

      expect(prismaMock.banner.findMany).toHaveBeenCalledWith(
        expect.not.objectContaining({ take: expect.anything() }),
      );
      expect(prismaMock.banner.count).not.toHaveBeenCalled();
    });

    it('paginates and counts once either page or limit is present', async () => {
      prismaMock.banner.findMany.mockResolvedValue([mockBanner]);
      prismaMock.banner.count.mockResolvedValue(42);

      const result = await repository.findAllAdmin({ page: 3, limit: 5 });

      expect(result).toEqual({ banners: [mockBanner], total: 42 });
      expect(prismaMock.banner.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 10, take: 5 }),
      );
    });

    it('falls back to a default page size when only page is given', async () => {
      prismaMock.banner.findMany.mockResolvedValue([]);
      prismaMock.banner.count.mockResolvedValue(0);

      await repository.findAllAdmin({ page: 2 });

      expect(prismaMock.banner.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 20, take: 20 }),
      );
    });

    // TASK-295, trap B: the admin list must be WYSIWYG. Its tiebreaker used to be
    // `createdAt: 'desc'` while the public list used `'asc'`, so while every sortOrder is
    // still 0 the operator dragged rows in the exact REVERSE of the shopper's order.
    it('tiebreaks by createdAt ASC — the same order the public list renders', async () => {
      prismaMock.banner.findMany.mockResolvedValue([]);

      await repository.findAllAdmin();

      expect(prismaMock.banner.findMany).toHaveBeenCalledWith({
        where: {},
        orderBy: [{ placement: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      });
    });
  });

  describe('findById', () => {
    it('looks up by id with no status filter', async () => {
      prismaMock.banner.findUnique.mockResolvedValue(mockBanner);

      const result = await repository.findById('banner-uuid-1');

      expect(result).toBe(mockBanner);
      expect(prismaMock.banner.findUnique).toHaveBeenCalledWith({
        where: { id: 'banner-uuid-1' },
      });
    });
  });

  describe('create', () => {
    it('persists the banner with resolved publish fields', async () => {
      prismaMock.banner.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
      prismaMock.banner.create.mockResolvedValue(mockBanner);

      await repository.create({
        placement: BannerPlacement.HERO_SLIDE,
        title: 'Summer Sale',
        status: PublishStatus.PUBLISHED,
        publishedAt: mockBanner.publishedAt,
        scheduledAt: null,
        scheduledUntil: null,
      });

      expect(prismaMock.banner.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          placement: BannerPlacement.HERO_SLIDE,
          title: 'Summer Sale',
          status: PublishStatus.PUBLISHED,
          publishedAt: mockBanner.publishedAt,
          scheduledAt: null,
          // First banner in an EMPTY bucket — slot 0.
          sortOrder: 0,
        }),
      });
    });

    // TASK-295, trap A: with the hand-typed `sortOrder` field gone from the admin form,
    // the old `?? 0` default would stack every new banner ON TOP OF the first one.
    it('APPENDS a new banner to the end of its placement bucket (max + 1)', async () => {
      prismaMock.banner.aggregate.mockResolvedValue({ _max: { sortOrder: 4 } });
      prismaMock.banner.create.mockResolvedValue(mockBanner);

      await repository.create({
        placement: BannerPlacement.HERO_SLIDE,
        title: 'Autumn Sale',
        status: PublishStatus.DRAFT,
        publishedAt: null,
        scheduledAt: null,
        scheduledUntil: null,
      });

      // The max is read per PLACEMENT, under that placement's advisory lock.
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      expect(prismaMock.banner.aggregate).toHaveBeenCalledWith({
        where: { placement: BannerPlacement.HERO_SLIDE },
        _max: { sortOrder: true },
      });
      expect(prismaMock.banner.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ sortOrder: 5 }),
      });
    });

    it('honours an EXPLICIT sortOrder without reading the bucket max', async () => {
      prismaMock.banner.create.mockResolvedValue(mockBanner);

      await repository.create({
        placement: BannerPlacement.HERO_SLIDE,
        title: 'Pinned',
        sortOrder: 2,
        status: PublishStatus.DRAFT,
        publishedAt: null,
        scheduledAt: null,
        scheduledUntil: null,
      });

      expect(prismaMock.banner.aggregate).not.toHaveBeenCalled();
      expect(prismaMock.banner.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ sortOrder: 2 }),
      });
    });
  });

  // ─── reorderPlacement (TASK-295) ──────────────────────────────────────────

  describe('reorderPlacement', () => {
    const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    it('locks the placement, writes index → sortOrder scoped to it, returns the full list', async () => {
      // 1st findMany = the in-tx snapshot; 2nd = the refreshed FULL admin list.
      prismaMock.banner.findMany
        .mockResolvedValueOnce([{ id: a }, { id: b }])
        .mockResolvedValueOnce([mockBanner]);

      const result = await repository.reorderPlacement(BannerPlacement.HERO_SLIDE, [b, a], [a, b]);

      expect(result).toEqual({ banners: [mockBanner], total: 1 });
      // The lock, then ONE raw sort-order write that leaves `updatedAt` alone (TASK-2667).
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(2);

      // `scope: { placement }` — an id forged from another placement updates nothing.
      expect(txMock.$executeRaw).toHaveBeenLastCalledWith(
        buildSortOrderUpdate(
          'banner',
          [
            { id: b, sortOrder: 0 },
            { id: a, sortOrder: 1 },
          ],
          { placement: BannerPlacement.HERO_SLIDE },
        ),
      );

      // The refreshed list is the FULL admin list (all placements), read in-transaction.
      expect(prismaMock.banner.findMany).toHaveBeenLastCalledWith({
        where: {},
        orderBy: [{ placement: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      });
    });

    it('rejects a payload that does not cover the whole bucket (STALE) and writes nothing', async () => {
      prismaMock.banner.findMany.mockResolvedValueOnce([{ id: a }, { id: b }]);

      await expect(
        repository.reorderPlacement(BannerPlacement.HERO_SLIDE, [a], [a, b]),
      ).rejects.toBeInstanceOf(ReorderStaleError);

      expect(prismaMock.banner.updateMany).not.toHaveBeenCalled();
    });
  });

  /** TASK-2537: every banner edit echoes the `updatedAt` its form loaded. */
  const LOADED_AT = '2026-01-01T00:00:00.000Z';

  describe('update', () => {
    beforeEach(() => {
      bannerDelegate.updateMany.mockResolvedValue({ count: 1 });
      bannerDelegate.findUniqueOrThrow.mockResolvedValue(mockBanner);
    });

    it('forwards partial data as-is', async () => {
      prismaMock.banner.update.mockResolvedValue(mockBanner);

      await repository.update('banner-uuid-1', { title: 'Renamed' }, LOADED_AT);

      expect(prismaMock.banner.updateMany).toHaveBeenCalledWith({
        where: { id: 'banner-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: { title: 'Renamed' },
      });
    });
  });

  // ─── updateWithPlacementMove (TASK-580) ────────────────────────────────────

  describe('updateWithPlacementMove', () => {
    beforeEach(() => {
      bannerDelegate.updateMany.mockResolvedValue({ count: 1 });
      bannerDelegate.findUniqueOrThrow.mockResolvedValue(mockBanner);
    });

    // The defect: a plain `update` wrote `placement` straight through and kept the row's
    // OLD slot, so a banner moved from HERO_SLIDE slot 0 into PROMO_TILE (0,1,2) became a
    // SECOND row at 0 and the storefront tiebroke the pair by createdAt — the banner landed
    // wherever its creation date put it, not where the operator could predict.
    it('re-appends the moved banner to the END of the TARGET placement (max + 1)', async () => {
      prismaMock.banner.aggregate.mockResolvedValue({ _max: { sortOrder: 2 } });
      prismaMock.banner.update.mockResolvedValue({
        ...mockBanner,
        placement: BannerPlacement.PROMO_TILE,
        sortOrder: 3,
      });

      await repository.updateWithPlacementMove(
        'banner-uuid-1',
        { title: 'Renamed', placement: BannerPlacement.PROMO_TILE },
        BannerPlacement.PROMO_TILE,
        LOADED_AT,
      );

      // The max is read for the TARGET bucket — the source's numbers say nothing about it.
      expect(prismaMock.banner.aggregate).toHaveBeenCalledWith({
        where: { placement: BannerPlacement.PROMO_TILE },
        _max: { sortOrder: true },
      });
      expect(prismaMock.banner.updateMany).toHaveBeenCalledWith({
        where: { id: 'banner-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: { title: 'Renamed', placement: BannerPlacement.PROMO_TILE, sortOrder: 3 },
      });
    });

    // Without the lock a move and a concurrent create (or reorder) both read the same max
    // and write the same slot — the very collision the re-append is here to prevent.
    it('takes the TARGET placement lock before reading max, inside one transaction', async () => {
      prismaMock.banner.aggregate.mockResolvedValue({ _max: { sortOrder: 0 } });
      prismaMock.banner.update.mockResolvedValue(mockBanner);

      await repository.updateWithPlacementMove(
        'banner-uuid-1',
        { placement: BannerPlacement.PROMO_TILE },
        BannerPlacement.PROMO_TILE,
        LOADED_AT,
      );

      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      const lockCallOrder = txMock.$executeRaw.mock.invocationCallOrder[0];
      const maxCallOrder = prismaMock.banner.aggregate.mock.invocationCallOrder[0];
      expect(lockCallOrder).toBeLessThan(maxCallOrder);
    });

    it('refuses a stale move with 409 STALE_WRITE — the banner is neither moved nor written (TASK-2537)', async () => {
      prismaMock.banner.aggregate.mockResolvedValue({ _max: { sortOrder: 0 } });
      bannerDelegate.updateMany.mockResolvedValue({ count: 0 });
      bannerDelegate.findFirst.mockResolvedValue({ updatedAt: new Date() });

      await expect(
        repository.updateWithPlacementMove(
          'banner-uuid-1',
          { placement: BannerPlacement.PROMO_TILE },
          BannerPlacement.PROMO_TILE,
          LOADED_AT,
        ),
      ).rejects.toMatchObject({ response: { error: 'STALE_WRITE' } });
      expect(bannerDelegate.findUniqueOrThrow).not.toHaveBeenCalled();
    });

    it('locks the TARGET placement key, the same one create and reorder take', async () => {
      prismaMock.banner.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
      prismaMock.banner.create.mockResolvedValue(mockBanner);
      prismaMock.banner.update.mockResolvedValue(mockBanner);

      await repository.create({
        placement: BannerPlacement.PROMO_TILE,
        title: 'New',
        status: PublishStatus.DRAFT,
        publishedAt: null,
        scheduledAt: null,
        scheduledUntil: null,
      });
      await repository.updateWithPlacementMove(
        'banner-uuid-1',
        { placement: BannerPlacement.PROMO_TILE },
        BannerPlacement.PROMO_TILE,
        LOADED_AT,
      );

      // Same key both times: a move serialises against a create in the SAME bucket.
      const [createLock, moveLock] = txMock.$executeRaw.mock.calls;
      expect(moveLock).toEqual(createLock);
    });

    it('starts an EMPTY target placement at 0', async () => {
      prismaMock.banner.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
      prismaMock.banner.update.mockResolvedValue(mockBanner);

      await repository.updateWithPlacementMove(
        'banner-uuid-1',
        { placement: BannerPlacement.PROMO_TILE },
        BannerPlacement.PROMO_TILE,
        LOADED_AT,
      );

      expect(prismaMock.banner.updateMany).toHaveBeenCalledWith({
        where: { id: 'banner-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: { placement: BannerPlacement.PROMO_TILE, sortOrder: 0 },
      });
    });

    it('honours an explicit sortOrder without reading max (same rule as create)', async () => {
      prismaMock.banner.update.mockResolvedValue(mockBanner);

      await repository.updateWithPlacementMove(
        'banner-uuid-1',
        { placement: BannerPlacement.PROMO_TILE, sortOrder: 9 },
        BannerPlacement.PROMO_TILE,
        LOADED_AT,
      );

      expect(prismaMock.banner.aggregate).not.toHaveBeenCalled();
      expect(prismaMock.banner.updateMany).toHaveBeenCalledWith({
        where: { id: 'banner-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: { placement: BannerPlacement.PROMO_TILE, sortOrder: 9 },
      });
    });
  });

  describe('publish / unpublish', () => {
    // TASK-2673: guarded by the list row's version, re-read in the transaction.
    beforeEach(() => {
      bannerDelegate.updateMany.mockResolvedValue({ count: 1 });
      bannerDelegate.findUniqueOrThrow.mockResolvedValue(mockBanner);
    });

    it('publish sets status PUBLISHED, stamps publishedAt, clears scheduledAt', async () => {
      const now = new Date('2026-07-05T00:00:00.000Z');

      await repository.publish('banner-uuid-1', LOADED_AT, now);

      expect(prismaMock.banner.updateMany).toHaveBeenCalledWith({
        where: { id: 'banner-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: {
          status: PublishStatus.PUBLISHED,
          publishedAt: now,
          scheduledAt: null,
          // TASK-429: written explicitly, defaulting to "no end".
          scheduledUntil: null,
        },
      });
    });

    it('publish writes the window end the caller kept (TASK-429)', async () => {
      const now = new Date('2026-07-05T00:00:00.000Z');
      const until = new Date('2026-08-01T00:00:00.000Z');

      await repository.publish('banner-uuid-1', LOADED_AT, now, until);

      expect(prismaMock.banner.updateMany).toHaveBeenCalledWith({
        where: { id: 'banner-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: {
          status: PublishStatus.PUBLISHED,
          publishedAt: now,
          scheduledAt: null,
          scheduledUntil: until,
        },
      });
    });

    it('unpublish sets status DRAFT and clears timestamps', async () => {
      await repository.unpublish('banner-uuid-1', LOADED_AT);

      expect(prismaMock.banner.updateMany).toHaveBeenCalledWith({
        where: { id: 'banner-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: {
          status: PublishStatus.DRAFT,
          publishedAt: null,
          scheduledAt: null,
          // TASK-429: a parked banner must not keep an armed window end.
          scheduledUntil: null,
        },
      });
    });
  });

  describe('publishDue', () => {
    it('flips due SCHEDULED rows to PUBLISHED and returns the count', async () => {
      prismaMock.banner.updateMany.mockResolvedValue({ count: 2 });
      const now = new Date('2026-07-05T12:00:00.000Z');

      const count = await repository.publishDue(now);

      expect(count).toBe(2);
      expect(prismaMock.banner.updateMany).toHaveBeenCalledWith({
        where: { status: PublishStatus.SCHEDULED, scheduledAt: { lte: now } },
        data: {
          status: PublishStatus.PUBLISHED,
          publishedAt: now,
          scheduledAt: null,
        },
      });
    });

    it('leaves scheduledUntil alone so a from-to window survives going live', async () => {
      prismaMock.banner.updateMany.mockResolvedValue({ count: 1 });

      await repository.publishDue(new Date('2026-07-05T12:00:00.000Z'));

      const { data } = prismaMock.banner.updateMany.mock.calls[0][0];
      expect(data).not.toHaveProperty('scheduledUntil');
    });
  });

  describe('unpublishExpired (TASK-429)', () => {
    it('takes down PUBLISHED rows whose window has closed and returns the count', async () => {
      prismaMock.banner.updateMany.mockResolvedValue({ count: 3 });
      const now = new Date('2026-09-01T00:00:00.000Z');

      const count = await repository.unpublishExpired(now);

      expect(count).toBe(3);
      expect(prismaMock.banner.updateMany).toHaveBeenCalledWith({
        where: { status: PublishStatus.PUBLISHED, scheduledUntil: { lte: now } },
        data: {
          status: PublishStatus.DRAFT,
          publishedAt: null,
          scheduledAt: null,
          // Cleared so a later manual re-publish is not undone on the next tick.
          scheduledUntil: null,
        },
      });
    });

    it('never touches rows without a window end (the filter is on scheduledUntil)', async () => {
      prismaMock.banner.updateMany.mockResolvedValue({ count: 0 });

      await repository.unpublishExpired(new Date('2026-09-01T00:00:00.000Z'));

      const { where } = prismaMock.banner.updateMany.mock.calls[0][0];
      // `{ lte: now }` cannot match NULL in SQL, so "no end" means "stays up".
      expect(where.scheduledUntil).toEqual({ lte: new Date('2026-09-01T00:00:00.000Z') });
      expect(where.status).toBe(PublishStatus.PUBLISHED);
    });
  });

  describe('revalidateTarget', () => {
    it('exposes the banners homepage cache target for the scheduler', () => {
      expect(repository.revalidateTarget).toEqual({ tags: ['banners'], paths: ['/'] });
    });
  });

  describe('countByPlacementAndStatus (TASK-2013)', () => {
    it('counts the placement rows in the given statuses, leaving out the banner being written', async () => {
      prismaMock.banner.count.mockResolvedValue(3);

      const count = await repository.countByPlacementAndStatus(
        BannerPlacement.PROMO_TILE,
        [PublishStatus.PUBLISHED, PublishStatus.SCHEDULED],
        'banner-uuid-1',
      );

      expect(count).toBe(3);
      expect(prismaMock.banner.count).toHaveBeenCalledWith({
        where: {
          placement: BannerPlacement.PROMO_TILE,
          status: { in: [PublishStatus.PUBLISHED, PublishStatus.SCHEDULED] },
          id: { not: 'banner-uuid-1' },
        },
      });
    });

    it('adds no id filter when there is no banner to exclude (a create)', async () => {
      prismaMock.banner.count.mockResolvedValue(0);

      await repository.countByPlacementAndStatus(BannerPlacement.PROMO_TILE, [
        PublishStatus.PUBLISHED,
      ]);

      expect(prismaMock.banner.count).toHaveBeenCalledWith({
        where: { placement: BannerPlacement.PROMO_TILE, status: { in: [PublishStatus.PUBLISHED] } },
      });
    });
  });

  describe('delete', () => {
    it('hard-deletes by id', async () => {
      prismaMock.banner.delete.mockResolvedValue(mockBanner);

      await repository.delete('banner-uuid-1');

      expect(prismaMock.banner.delete).toHaveBeenCalledWith({ where: { id: 'banner-uuid-1' } });
    });
  });
});
