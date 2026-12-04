import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { BannerPlacement, PublishStatus } from '@prisma/client';
import { PinoLogger } from 'nestjs-pino';
import { ReorderStaleError } from '../common/reorder';
import { BannerRepository } from './banners.repository';
import { BannerService } from './banners.service';
import { BannerEntity } from './entities';
import { BannerErrorCode } from './banners.errors';
import { RevalidationNotifier } from '../publishing';

/** TASK-2537: every admin edit echoes the `updatedAt` its form loaded. */
const LOADED_AT = '2026-01-01T00:00:00.000Z';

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

const draftBanner = {
  ...mockBanner,
  id: 'banner-uuid-2',
  title: 'Winter Teaser',
  status: PublishStatus.DRAFT,
  publishedAt: null,
};

const bannerRepositoryMock = {
  findAllPublished: jest.fn(),
  findAllAdmin: jest.fn(),
  findById: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  updateWithPlacementMove: jest.fn(),
  publish: jest.fn(),
  unpublish: jest.fn(),
  delete: jest.fn(),
  reorderPlacement: jest.fn(),
  countByPlacementAndStatus: jest.fn(),
};

const revalidationMock = { revalidate: jest.fn() };

const pinoLoggerMock = {
  setContext: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};

describe('BannerService', () => {
  let service: BannerService;

  beforeEach(async () => {
    jest.clearAllMocks();
    revalidationMock.revalidate.mockResolvedValue(undefined);
    bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(0);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BannerService,
        { provide: BannerRepository, useValue: bannerRepositoryMock },
        { provide: RevalidationNotifier, useValue: revalidationMock },
        { provide: PinoLogger, useValue: pinoLoggerMock },
      ],
    }).compile();

    service = module.get<BannerService>(BannerService);
  });

  describe('findAllPublished', () => {
    it('returns published banners as entities and forwards the placement filter', async () => {
      bannerRepositoryMock.findAllPublished.mockResolvedValue([mockBanner]);

      const result = await service.findAllPublished({ placement: BannerPlacement.HERO_SLIDE });

      expect(result).toHaveLength(1);
      expect(result[0]).toBeInstanceOf(BannerEntity);
      expect(bannerRepositoryMock.findAllPublished).toHaveBeenCalledWith({
        placement: BannerPlacement.HERO_SLIDE,
      });
    });
  });

  describe('findAllAdmin', () => {
    it('forwards placement + status filters and returns drafts + published', async () => {
      bannerRepositoryMock.findAllAdmin.mockResolvedValue({
        banners: [mockBanner, draftBanner],
        total: 2,
      });

      const result = await service.findAllAdmin({ placement: undefined, status: undefined });

      expect(result.items).toHaveLength(2);
      expect(bannerRepositoryMock.findAllAdmin).toHaveBeenCalledWith({
        placement: undefined,
        status: undefined,
        page: undefined,
        limit: undefined,
        search: undefined,
      });
    });

    // TASK-357: an unpaginated read still reports a truthful count, so the admin panel can
    // show "N записів" without having to branch on whether it asked for pages.
    it('reports the whole list as one page when page/limit are omitted', async () => {
      bannerRepositoryMock.findAllAdmin.mockResolvedValue({
        banners: [mockBanner, draftBanner],
        total: 2,
      });

      const result = await service.findAllAdmin({});

      expect(result.meta).toEqual({ total: 2, page: 1, limit: 2, totalPages: 1 });
    });

    it('reports an empty unpaginated list without dividing by zero', async () => {
      bannerRepositoryMock.findAllAdmin.mockResolvedValue({ banners: [], total: 0 });

      const result = await service.findAllAdmin({});

      expect(result.meta).toEqual({ total: 0, page: 1, limit: 0, totalPages: 0 });
    });

    it('forwards pagination and search, and reports the page the caller asked for', async () => {
      bannerRepositoryMock.findAllAdmin.mockResolvedValue({ banners: [mockBanner], total: 12 });

      const result = await service.findAllAdmin({ page: 2, limit: 5, search: 'sale' });

      expect(bannerRepositoryMock.findAllAdmin).toHaveBeenCalledWith(
        expect.objectContaining({ page: 2, limit: 5, search: 'sale' }),
      );
      expect(result.meta).toEqual({ total: 12, page: 2, limit: 5, totalPages: 3 });
    });
  });

  describe('findByIdAdmin', () => {
    it('returns the banner when found', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(draftBanner);

      const result = await service.findByIdAdmin('banner-uuid-2');

      expect(result).toBeInstanceOf(BannerEntity);
    });

    it('throws NotFoundException when not found', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.findByIdAdmin('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('create', () => {
    it('defaults to DRAFT (no publish, no revalidation) when status omitted', async () => {
      bannerRepositoryMock.create.mockResolvedValue(draftBanner);

      await service.create({ placement: BannerPlacement.HERO_SLIDE, title: 'Winter Teaser' });

      const passed = bannerRepositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        publishedAt: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.DRAFT);
      expect(passed.publishedAt).toBeNull();
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('stamps publishedAt and revalidates the homepage when created PUBLISHED', async () => {
      bannerRepositoryMock.create.mockResolvedValue(mockBanner);

      await service.create({
        placement: BannerPlacement.HERO_SLIDE,
        title: 'Summer Sale',
        status: PublishStatus.PUBLISHED,
      });

      const passed = bannerRepositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        publishedAt: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.PUBLISHED);
      expect(passed.publishedAt).toBeInstanceOf(Date);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['banners'], paths: ['/'] });
    });

    it('keeps a future SCHEDULED banner unpublished with scheduledAt set', async () => {
      bannerRepositoryMock.create.mockResolvedValue(draftBanner);
      const future = new Date(Date.now() + 86_400_000).toISOString();

      await service.create({
        placement: BannerPlacement.PROMO_TILE,
        title: 'Scheduled',
        status: PublishStatus.SCHEDULED,
        scheduledAt: future,
      });

      const passed = bannerRepositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        publishedAt: Date | null;
        scheduledAt: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.SCHEDULED);
      expect(passed.publishedAt).toBeNull();
      expect(passed.scheduledAt).toBeInstanceOf(Date);
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    // ── publication window (TASK-429) ───────────────────────────────────────
    it('persists a from-to window for a SCHEDULED banner', async () => {
      bannerRepositoryMock.create.mockResolvedValue(draftBanner);
      const from = new Date(Date.now() + 86_400_000).toISOString();
      const until = new Date(Date.now() + 172_800_000).toISOString();

      await service.create({
        placement: BannerPlacement.PROMO_BANNER,
        title: 'Weekend promo',
        status: PublishStatus.SCHEDULED,
        scheduledAt: from,
        scheduledUntil: until,
      });

      const passed = bannerRepositoryMock.create.mock.calls[0][0] as {
        scheduledUntil: Date | null;
      };
      expect(passed.scheduledUntil).toEqual(new Date(until));
    });

    it('accepts a window end on a PUBLISHED banner — "live now, down on the 1st"', async () => {
      bannerRepositoryMock.create.mockResolvedValue(mockBanner);
      const until = new Date('2026-09-01T00:00:00.000Z').toISOString();

      await service.create({
        placement: BannerPlacement.PROMO_BANNER,
        title: 'August promo',
        status: PublishStatus.PUBLISHED,
        scheduledUntil: until,
      });

      const passed = bannerRepositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        scheduledUntil: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.PUBLISHED);
      expect(passed.scheduledUntil).toEqual(new Date(until));
    });

    it('drops a window end on a DRAFT — nothing is up, so nothing comes down', async () => {
      bannerRepositoryMock.create.mockResolvedValue(draftBanner);

      await service.create({
        placement: BannerPlacement.PROMO_TILE,
        title: 'Parked',
        status: PublishStatus.DRAFT,
        scheduledUntil: new Date('2026-09-01T00:00:00.000Z').toISOString(),
      });

      const passed = bannerRepositoryMock.create.mock.calls[0][0] as {
        scheduledUntil: Date | null;
      };
      expect(passed.scheduledUntil).toBeNull();
    });
  });

  describe('update', () => {
    it('throws NotFoundException when the banner is missing', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.update('missing', { title: 'x' }, LOADED_AT)).rejects.toThrow(
        NotFoundException,
      );
    });

    // ─── placement moves re-append (TASK-580) ───────────────────────────────
    //
    // Each placement is its own 0..n `sortOrder` list, so a plain `update` carried the
    // banner's OLD slot into the target list, colliding with the row already there. The
    // service decides this is a MOVE; the locked `max + 1` is the repository's.

    it('routes a placement CHANGE through the re-appending repository path', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(mockBanner); // stored: HERO_SLIDE
      bannerRepositoryMock.updateWithPlacementMove.mockResolvedValue({
        ...mockBanner,
        placement: BannerPlacement.PROMO_TILE,
        sortOrder: 3,
      });

      const entity = await service.update(
        'banner-uuid-1',
        {
          placement: BannerPlacement.PROMO_TILE,
        },
        LOADED_AT,
      );

      expect(bannerRepositoryMock.update).not.toHaveBeenCalled();
      expect(bannerRepositoryMock.updateWithPlacementMove).toHaveBeenCalledWith(
        'banner-uuid-1',
        expect.objectContaining({ placement: BannerPlacement.PROMO_TILE }),
        BannerPlacement.PROMO_TILE,
        LOADED_AT,
      );
      expect(entity.placement).toBe(BannerPlacement.PROMO_TILE);
      // A live banner changing homepage section changes what the shopper sees.
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['banners'], paths: ['/'] });
    });

    it('keeps an edit that RE-SENDS the current placement an in-place write', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(mockBanner); // stored: HERO_SLIDE
      bannerRepositoryMock.update.mockResolvedValue(mockBanner);

      await service.update(
        'banner-uuid-1',
        {
          title: 'Renamed',
          placement: BannerPlacement.HERO_SLIDE,
        },
        LOADED_AT,
      );

      // The admin form always submits the select's current value; treating an unchanged
      // placement as a move would drop the banner to the bottom of its own list on every
      // rename.
      expect(bannerRepositoryMock.updateWithPlacementMove).not.toHaveBeenCalled();
      expect(bannerRepositoryMock.update).toHaveBeenCalledTimes(1);
    });

    it('keeps an edit that omits placement entirely an in-place write', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(mockBanner);
      bannerRepositoryMock.update.mockResolvedValue(mockBanner);

      await service.update('banner-uuid-1', { title: 'Renamed' }, LOADED_AT);

      expect(bannerRepositoryMock.updateWithPlacementMove).not.toHaveBeenCalled();
      expect(bannerRepositoryMock.update).toHaveBeenCalledTimes(1);
    });

    it('does not touch publish fields when status is omitted', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(mockBanner);
      bannerRepositoryMock.update.mockResolvedValue(mockBanner);

      await service.update('banner-uuid-1', { title: 'Renamed' }, LOADED_AT);

      const passed = bannerRepositoryMock.update.mock.calls[0][1] as {
        status?: PublishStatus;
        publishedAt?: Date | null;
      };
      expect(passed.status).toBeUndefined();
      expect(passed.publishedAt).toBeUndefined();
    });

    it('revalidates when editing an already-PUBLISHED banner in place', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(mockBanner);
      bannerRepositoryMock.update.mockResolvedValue(mockBanner);

      await service.update('banner-uuid-1', { title: 'Renamed' }, LOADED_AT);

      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['banners'], paths: ['/'] });
    });

    it('does not revalidate when editing a DRAFT that stays draft', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(draftBanner);
      bannerRepositoryMock.update.mockResolvedValue(draftBanner);

      await service.update('banner-uuid-2', { title: 'Renamed' }, LOADED_AT);

      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('preserves the original publishedAt when re-saving an already-PUBLISHED banner', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(mockBanner);
      bannerRepositoryMock.update.mockResolvedValue(mockBanner);

      await service.update('banner-uuid-1', { status: PublishStatus.PUBLISHED }, LOADED_AT);

      const passed = bannerRepositoryMock.update.mock.calls[0][1] as {
        status?: PublishStatus;
        publishedAt?: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.PUBLISHED);
      expect(passed.publishedAt).toEqual(mockBanner.publishedAt);
    });

    // ── publication window (TASK-429) ───────────────────────────────────────
    it('writes the window end alongside status', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(mockBanner);
      bannerRepositoryMock.update.mockResolvedValue(mockBanner);
      const until = new Date('2026-09-01T00:00:00.000Z').toISOString();

      await service.update(
        'banner-uuid-1',
        {
          status: PublishStatus.PUBLISHED,
          scheduledUntil: until,
        },
        LOADED_AT,
      );

      const passed = bannerRepositoryMock.update.mock.calls[0][1] as {
        scheduledUntil?: Date | null;
      };
      expect(passed.scheduledUntil).toEqual(new Date(until));
    });

    it('clears the window end when a status arrives without one', async () => {
      bannerRepositoryMock.findById.mockResolvedValue({
        ...mockBanner,
        scheduledUntil: new Date('2026-09-01T00:00:00.000Z'),
      });
      bannerRepositoryMock.update.mockResolvedValue(mockBanner);

      await service.update('banner-uuid-1', { status: PublishStatus.PUBLISHED }, LOADED_AT);

      const passed = bannerRepositoryMock.update.mock.calls[0][1] as {
        scheduledUntil?: Date | null;
      };
      expect(passed.scheduledUntil).toBeNull();
    });

    // The guard that keeps an unrelated partial PUT (an API client renaming a
    // title) from wiping a live window.
    it('leaves an existing window untouched when no status is sent', async () => {
      bannerRepositoryMock.findById.mockResolvedValue({
        ...mockBanner,
        scheduledUntil: new Date('2026-09-01T00:00:00.000Z'),
      });
      bannerRepositoryMock.update.mockResolvedValue(mockBanner);

      await service.update('banner-uuid-1', { title: 'Renamed' }, LOADED_AT);

      const passed = bannerRepositoryMock.update.mock.calls[0][1] as {
        scheduledUntil?: Date | null;
      };
      expect(passed.scheduledUntil).toBeUndefined();
    });
  });

  describe('publish / unpublish', () => {
    it('publish throws NotFoundException when missing', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(null);
      await expect(service.publish('missing', LOADED_AT)).rejects.toThrow(NotFoundException);
    });

    it('publish sets the banner PUBLISHED and revalidates the homepage', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(draftBanner);
      bannerRepositoryMock.publish.mockResolvedValue({
        ...draftBanner,
        status: PublishStatus.PUBLISHED,
      });

      const result = await service.publish('banner-uuid-2', LOADED_AT);

      expect(result.status).toBe(PublishStatus.PUBLISHED);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['banners'], paths: ['/'] });
    });

    it('publish KEEPS a window end that is still in the future (TASK-429)', async () => {
      const until = new Date(Date.now() + 86_400_000);
      bannerRepositoryMock.findById.mockResolvedValue({ ...draftBanner, scheduledUntil: until });
      bannerRepositoryMock.publish.mockResolvedValue({
        ...draftBanner,
        status: PublishStatus.PUBLISHED,
        scheduledUntil: until,
      });

      const result = await service.publish('banner-uuid-2', LOADED_AT);

      expect(bannerRepositoryMock.publish).toHaveBeenCalledWith(
        'banner-uuid-2',
        LOADED_AT,
        expect.any(Date),
        until,
      );
      expect(result.scheduledUntil).toEqual(until);
    });

    it('publish DROPS a window end that has already closed, so the worker cannot undo it', async () => {
      const closed = new Date(Date.now() - 86_400_000);
      bannerRepositoryMock.findById.mockResolvedValue({ ...draftBanner, scheduledUntil: closed });
      bannerRepositoryMock.publish.mockResolvedValue({
        ...draftBanner,
        status: PublishStatus.PUBLISHED,
      });

      await service.publish('banner-uuid-2', LOADED_AT);

      expect(bannerRepositoryMock.publish).toHaveBeenCalledWith(
        'banner-uuid-2',
        LOADED_AT,
        expect.any(Date),
        null,
      );
    });

    it('unpublish sets the banner DRAFT and revalidates the homepage', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(mockBanner);
      bannerRepositoryMock.unpublish.mockResolvedValue({
        ...mockBanner,
        status: PublishStatus.DRAFT,
      });

      const result = await service.unpublish('banner-uuid-1', LOADED_AT);

      expect(bannerRepositoryMock.unpublish).toHaveBeenCalledWith('banner-uuid-1', LOADED_AT);
      expect(result.status).toBe(PublishStatus.DRAFT);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['banners'], paths: ['/'] });
    });
  });

  // ── promo-tile limit (TASK-2013) ─────────────────────────────────────────
  describe('promo-tile limit', () => {
    const promoDraft = {
      ...draftBanner,
      id: 'promo-draft',
      placement: BannerPlacement.PROMO_TILE,
    };
    const promoLive = {
      ...mockBanner,
      id: 'promo-live',
      placement: BannerPlacement.PROMO_TILE,
    };
    const promoScheduled = {
      ...draftBanner,
      id: 'promo-scheduled',
      placement: BannerPlacement.PROMO_TILE,
      status: PublishStatus.SCHEDULED,
      scheduledAt: new Date(Date.now() + 86_400_000),
    };

    const expectLimitRefusal = async (write: Promise<unknown>): Promise<void> => {
      const error = await write.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({
        error: BannerErrorCode.PROMO_TILE_LIMIT,
        message: expect.any(String),
      });
    };

    it('refuses to create a SIXTH published promo tile with the stable code and writes nothing', async () => {
      bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(5);

      await expectLimitRefusal(
        service.create({
          placement: BannerPlacement.PROMO_TILE,
          title: 'Sixth',
          status: PublishStatus.PUBLISHED,
        }),
      );

      expect(bannerRepositoryMock.countByPlacementAndStatus).toHaveBeenCalledWith(
        BannerPlacement.PROMO_TILE,
        [PublishStatus.PUBLISHED, PublishStatus.SCHEDULED],
        undefined,
      );
      expect(bannerRepositoryMock.create).not.toHaveBeenCalled();
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('counts a SCHEDULED promo tile as active — creating one over the limit is refused', async () => {
      bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(5);

      await expectLimitRefusal(
        service.create({
          placement: BannerPlacement.PROMO_TILE,
          title: 'Queued',
          status: PublishStatus.SCHEDULED,
          scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
        }),
      );
      expect(bannerRepositoryMock.create).not.toHaveBeenCalled();
    });

    it('creates the FIFTH active promo tile', async () => {
      bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(4);
      bannerRepositoryMock.create.mockResolvedValue(promoLive);

      await service.create({
        placement: BannerPlacement.PROMO_TILE,
        title: 'Fifth',
        status: PublishStatus.PUBLISHED,
      });

      expect(bannerRepositoryMock.create).toHaveBeenCalledTimes(1);
    });

    it('always allows a promo-tile DRAFT and does not even count', async () => {
      bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(9);
      bannerRepositoryMock.create.mockResolvedValue(promoDraft);

      await service.create({ placement: BannerPlacement.PROMO_TILE, title: 'Parked' });

      expect(bannerRepositoryMock.countByPlacementAndStatus).not.toHaveBeenCalled();
      expect(bannerRepositoryMock.create).toHaveBeenCalledTimes(1);
    });

    it('does not limit other placements', async () => {
      bannerRepositoryMock.create.mockResolvedValue(mockBanner);

      await service.create({
        placement: BannerPlacement.HERO_SLIDE,
        title: 'Slide',
        status: PublishStatus.PUBLISHED,
      });

      expect(bannerRepositoryMock.countByPlacementAndStatus).not.toHaveBeenCalled();
    });

    it('refuses an update that publishes a promo-tile draft over the limit, excluding itself from the count', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(promoDraft);
      bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(5);

      await expectLimitRefusal(
        service.update('promo-draft', { status: PublishStatus.PUBLISHED }, LOADED_AT),
      );

      expect(bannerRepositoryMock.countByPlacementAndStatus).toHaveBeenCalledWith(
        BannerPlacement.PROMO_TILE,
        [PublishStatus.PUBLISHED, PublishStatus.SCHEDULED],
        'promo-draft',
      );
      expect(bannerRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('refuses an update that MOVES a live banner into a full PROMO_TILE placement', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(mockBanner); // HERO_SLIDE, PUBLISHED
      bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(5);

      await expectLimitRefusal(
        service.update(mockBanner.id, { placement: BannerPlacement.PROMO_TILE }, LOADED_AT),
      );
      expect(bannerRepositoryMock.updateWithPlacementMove).not.toHaveBeenCalled();
    });

    it('lets a banner that ALREADY holds a slot be re-saved even when the placement is over the limit', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(promoLive);
      bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(6);
      bannerRepositoryMock.update.mockResolvedValue(promoLive);

      await service.update(
        'promo-live',
        {
          title: 'Renamed',
          placement: BannerPlacement.PROMO_TILE,
          status: PublishStatus.PUBLISHED,
        },
        LOADED_AT,
      );

      expect(bannerRepositoryMock.countByPlacementAndStatus).not.toHaveBeenCalled();
      expect(bannerRepositoryMock.update).toHaveBeenCalledTimes(1);
    });

    it('lets a SCHEDULED promo tile go live without a recount — it already holds its slot', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(promoScheduled);
      bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(5);
      bannerRepositoryMock.publish.mockResolvedValue(promoLive);

      await service.publish('promo-scheduled', LOADED_AT);

      expect(bannerRepositoryMock.countByPlacementAndStatus).not.toHaveBeenCalled();
      expect(bannerRepositoryMock.publish).toHaveBeenCalledTimes(1);
    });

    it('lets an update take a promo tile down even when the placement is over the limit', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(promoLive);
      bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(6);
      bannerRepositoryMock.update.mockResolvedValue(promoDraft);

      await service.update('promo-live', { status: PublishStatus.DRAFT }, LOADED_AT);

      expect(bannerRepositoryMock.update).toHaveBeenCalledTimes(1);
    });

    it('refuses to publish a promo-tile draft over the limit and does not revalidate', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(promoDraft);
      bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(5);

      await expectLimitRefusal(service.publish('promo-draft', LOADED_AT));

      expect(bannerRepositoryMock.publish).not.toHaveBeenCalled();
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('publishes a promo-tile draft while there is a free slot', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(promoDraft);
      bannerRepositoryMock.countByPlacementAndStatus.mockResolvedValue(4);
      bannerRepositoryMock.publish.mockResolvedValue(promoLive);

      await service.publish('promo-draft', LOADED_AT);

      expect(bannerRepositoryMock.publish).toHaveBeenCalledTimes(1);
    });
  });

  describe('delete', () => {
    it('throws NotFoundException when missing', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(null);
      await expect(service.delete('missing')).rejects.toThrow(NotFoundException);
    });

    it('hard-deletes and revalidates when the banner was PUBLISHED', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(mockBanner);
      bannerRepositoryMock.delete.mockResolvedValue(mockBanner);

      await service.delete('banner-uuid-1');

      expect(bannerRepositoryMock.delete).toHaveBeenCalledWith('banner-uuid-1');
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['banners'], paths: ['/'] });
    });

    it('hard-deletes without revalidating when the banner was a DRAFT', async () => {
      bannerRepositoryMock.findById.mockResolvedValue(draftBanner);
      bannerRepositoryMock.delete.mockResolvedValue(draftBanner);

      await service.delete('banner-uuid-2');

      expect(bannerRepositoryMock.delete).toHaveBeenCalledWith('banner-uuid-2');
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });
  });

  // ─── reorderPlacement (TASK-295) ──────────────────────────────────────────

  describe('reorderPlacement', () => {
    const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    it('returns the refreshed FULL admin list and revalidates a bucket with a live banner', async () => {
      bannerRepositoryMock.reorderPlacement.mockResolvedValue({
        banners: [mockBanner, draftBanner],
        total: 2,
      });

      const result = await service.reorderPlacement(
        { placement: BannerPlacement.HERO_SLIDE, orderedIds: [b, a], expectedIds: [b, a] },
        'admin-1',
      );

      expect(result.items).toHaveLength(2);
      expect(result.items[0]).toBeInstanceOf(BannerEntity);
      // Shape parity with `findAllAdmin` — the panel writes this straight into the list cache.
      expect(result.meta).toEqual({ total: 2, page: 1, limit: 2, totalPages: 1 });
      expect(bannerRepositoryMock.reorderPlacement).toHaveBeenCalledWith(
        BannerPlacement.HERO_SLIDE,
        [b, a],
        [b, a],
      );
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['banners'], paths: ['/'] });
    });

    // A pure DRAFT shuffle changes nothing the shopper can see — same visibility gate the
    // rest of this service applies to create / update / delete.
    it('does NOT revalidate when the reordered bucket holds no PUBLISHED banner', async () => {
      bannerRepositoryMock.reorderPlacement.mockResolvedValue({
        banners: [
          draftBanner,
          // A live banner in ANOTHER placement must not trigger a revalidation of THIS drag.
          { ...mockBanner, placement: BannerPlacement.ANNOUNCEMENT_BAR },
        ],
        total: 2,
      });

      await service.reorderPlacement(
        { placement: BannerPlacement.HERO_SLIDE, orderedIds: [b], expectedIds: [b] },
        'admin-1',
      );

      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('maps a stale reorder onto a 409 carrying the stable code', async () => {
      bannerRepositoryMock.reorderPlacement.mockRejectedValue(new ReorderStaleError());

      await expect(
        service.reorderPlacement(
          { placement: BannerPlacement.HERO_SLIDE, orderedIds: [a], expectedIds: [a] },
          'x',
        ),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });
  });
});
