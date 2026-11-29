import { Injectable, NotFoundException } from '@nestjs/common';
import { BannerPlacement, PublishStatus } from '@prisma/client';
import { PinoLogger } from 'nestjs-pino';
import {
  BannerRepository,
  CreateBannerInput,
  UpdateBannerInput,
  FindPublishedParams,
  FindAllAdminParams,
} from './banners.repository';
import { BannerEntity } from './entities';
import {
  ACTIVE_BANNER_STATUSES,
  MAX_ACTIVE_PROMO_TILES,
  occupiesPromoTileSlot,
  promoTileLimitException,
} from './banners.errors';
import {
  CreateBannerDto,
  UpdateBannerDto,
  BannerListQueryDto,
  AdminBannerListQueryDto,
  ReorderBannersDto,
} from './dto';
import { RevalidationNotifier, resolvePublishState, type RevalidateTarget } from '../publishing';
import { reorderErrorToHttp } from '../common/reorder';
import type { Paginated, PaginationMeta } from '../common/pagination';

/**
 * The PUBLIC banner list is a plain array — no `meta`: the storefront reads the
 * complete published set and groups it by placement itself.
 *
 * The ADMIN list is a `Paginated` page even when the caller asked for no
 * pagination — the admin panel needs an honest row count to render "N записів"
 * and to decide whether a pager is warranted at all, and a list whose shape
 * changed with the query would force the client to branch on it.
 */
@Injectable()
export class BannerService {
  /** Homepage cache target purged after any admin write that changes visibility. */
  private readonly revalidateTarget: RevalidateTarget = {
    tags: ['banners'],
    paths: ['/'],
  };

  constructor(
    private readonly bannerRepository: BannerRepository,
    private readonly revalidation: RevalidationNotifier,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(BannerService.name);
  }

  /**
   * List published banners (public storefront), optionally filtered by placement.
   */
  async findAllPublished(
    query: BannerListQueryDto,
    options: { preview?: boolean } = {},
  ): Promise<BannerEntity[]> {
    const params: FindPublishedParams = {
      placement: query.placement,
      // Only a valid signed `home` preview (TASK-668) widens this; the key is omitted
      // otherwise so the ordinary read is the exact call it always was.
      ...(options.preview === true && { includeUnpublished: true }),
    };
    const banners = await this.bannerRepository.findAllPublished(params);

    return banners.map((banner) => BannerEntity.fromPrisma(banner));
  }

  /**
   * List all banners including drafts (admin), optionally filtered, searched and
   * paginated. Omitting `page`/`limit` returns the complete list — the mode the
   * reorder UI requires (TASK-357).
   */
  async findAllAdmin(query: AdminBannerListQueryDto): Promise<Paginated<BannerEntity>> {
    const params: FindAllAdminParams = {
      placement: query.placement,
      status: query.status,
      page: query.page,
      limit: query.limit,
      search: query.search,
    };
    const { banners, total } = await this.bannerRepository.findAllAdmin(params);

    return {
      items: banners.map((banner) => BannerEntity.fromPrisma(banner)),
      meta: this.buildMeta(total, query.page, query.limit),
    };
  }

  /**
   * Get a banner by ID (admin). Throws NotFoundException when not found.
   */
  async findByIdAdmin(id: string): Promise<BannerEntity> {
    const banner = await this.bannerRepository.findById(id);

    if (!banner) {
      throw new NotFoundException('Banner not found');
    }

    return BannerEntity.fromPrisma(banner);
  }

  /**
   * Create a banner (admin). Resolves publish state and revalidates the homepage
   * when the new banner is live.
   */
  async create(dto: CreateBannerDto): Promise<BannerEntity> {
    const publishState = resolvePublishState(
      {
        status: dto.status ?? PublishStatus.DRAFT,
        scheduledAt: this.parseScheduledAt(dto.scheduledAt),
      },
      new Date(),
    );

    const input: CreateBannerInput = {
      placement: dto.placement,
      title: dto.title,
      subtitle: dto.subtitle,
      imageUrl: dto.imageUrl,
      imageBlurDataUrl: dto.imageBlurDataUrl,
      ctaLabel: dto.ctaLabel,
      ctaHref: dto.ctaHref,
      theme: dto.theme,
      status: publishState.status,
      publishedAt: publishState.publishedAt,
      scheduledAt: publishState.scheduledAt,
      scheduledUntil: this.resolveScheduledUntil(publishState.status, dto.scheduledUntil),
    };

    await this.assertPromoTileSlot({ placement: input.placement, status: input.status });

    const banner = await this.bannerRepository.create(input);
    const entity = BannerEntity.fromPrisma(banner);
    if (entity.status === PublishStatus.PUBLISHED) {
      await this.notifyRevalidation();
    }
    return entity;
  }

  /**
   * Update a banner (admin). Only provided fields are written; publish fields are
   * resolved only when `status` is supplied. Revalidates the homepage whenever
   * public visibility could have changed. 409 STALE_WRITE when `expectedUpdatedAt` — the
   * `updatedAt` the form loaded — is no longer the banner's (TASK-2537); nothing is
   * written then, and a placement move does not happen either.
   */
  async update(
    id: string,
    dto: Omit<UpdateBannerDto, 'expectedUpdatedAt'>,
    expectedUpdatedAt: string,
  ): Promise<BannerEntity> {
    const banner = await this.bannerRepository.findById(id);
    if (!banner) {
      throw new NotFoundException('Banner not found');
    }

    const wasPublished = banner.status === PublishStatus.PUBLISHED;

    // Only a placement that DIFFERS from the stored one is a move (TASK-580). The admin form
    // re-sends the current placement on every save; treating that as a move would drop the
    // banner to the bottom of its own list on every rename. A real move is re-appended to
    // the end of the target placement by `BannerRepository.updateWithPlacementMove`.
    const targetPlacement =
      dto.placement !== undefined && dto.placement !== banner.placement ? dto.placement : null;

    const input: UpdateBannerInput = {
      placement: dto.placement,
      title: dto.title,
      subtitle: dto.subtitle,
      imageUrl: dto.imageUrl,
      imageBlurDataUrl: dto.imageBlurDataUrl,
      ctaLabel: dto.ctaLabel,
      ctaHref: dto.ctaHref,
      theme: dto.theme,
    };

    // Only touch publish fields when the admin actually sent a `status`.
    if (dto.status !== undefined) {
      const resolved = resolvePublishState(
        { status: dto.status, scheduledAt: this.parseScheduledAt(dto.scheduledAt) },
        new Date(),
      );
      input.status = resolved.status;
      input.scheduledAt = resolved.scheduledAt;
      // The window end rides with `status` for the same reason `scheduledAt` does:
      // the admin form owns the whole publish block and always submits it together,
      // so writing the end only here keeps a partial PUT that carries no `status`
      // (an API client renaming a title) from silently wiping a live window.
      input.scheduledUntil = this.resolveScheduledUntil(resolved.status, dto.scheduledUntil);
      // Preserve the ORIGINAL publish time when the banner was already live and
      // stays live — re-saving a published banner must not reset publishedAt.
      input.publishedAt =
        resolved.status === PublishStatus.PUBLISHED && wasPublished && banner.publishedAt
          ? banner.publishedAt
          : resolved.publishedAt;
    }

    await this.assertPromoTileSlot(
      { placement: dto.placement ?? banner.placement, status: input.status ?? banner.status },
      banner,
    );

    const updated = targetPlacement
      ? await this.bannerRepository.updateWithPlacementMove(
          id,
          input,
          targetPlacement,
          expectedUpdatedAt,
        )
      : await this.bannerRepository.update(id, input, expectedUpdatedAt);
    const entity = BannerEntity.fromPrisma(updated);
    // Revalidate whenever public visibility could have changed: the banner is
    // live now, or it was live before (e.g. just unpublished or edited in place).
    if (wasPublished || entity.status === PublishStatus.PUBLISHED) {
      await this.notifyRevalidation();
    }
    return entity;
  }

  /**
   * Publish a banner (status = PUBLISHED). Throws NotFoundException when missing.
   *
   * A window end that is STILL IN THE FUTURE survives the publish — «показати
   * зараз, зняти 1-го» is a legitimate combination. One that has already closed is
   * dropped (TASK-429): leaving it would hand the row straight back to
   * {@link BannerRepository.unpublishExpired} on the next tick, so the operator's
   * click would be undone within a minute and the banner would look broken.
   *
   * 409 STALE_WRITE when `expectedUpdatedAt` — the list row's `updatedAt` — is no longer
   * current (TASK-2673).
   */
  async publish(id: string, expectedUpdatedAt: string): Promise<BannerEntity> {
    const existing = await this.bannerRepository.findById(id);
    if (!existing) {
      throw new NotFoundException('Banner not found');
    }

    await this.assertPromoTileSlot(
      { placement: existing.placement, status: PublishStatus.PUBLISHED },
      existing,
    );

    const now = new Date();
    const keptWindow =
      existing.scheduledUntil && existing.scheduledUntil.getTime() > now.getTime()
        ? existing.scheduledUntil
        : null;

    const banner = await this.bannerRepository.publish(id, expectedUpdatedAt, now, keptWindow);
    const entity = BannerEntity.fromPrisma(banner);
    await this.notifyRevalidation();
    return entity;
  }

  /**
   * Unpublish a banner (status = DRAFT). Throws NotFoundException when missing, and 409
   * STALE_WRITE for a stale `expectedUpdatedAt` (TASK-2673).
   */
  async unpublish(id: string, expectedUpdatedAt: string): Promise<BannerEntity> {
    await this.ensureExists(id);
    const banner = await this.bannerRepository.unpublish(id, expectedUpdatedAt);
    const entity = BannerEntity.fromPrisma(banner);
    // Purge the now-stale published copy from the storefront cache.
    await this.notifyRevalidation();
    return entity;
  }

  /**
   * Hard-delete a banner (admin). Revalidates the homepage when a live banner is
   * removed. Throws NotFoundException when missing.
   */
  async delete(id: string): Promise<void> {
    const banner = await this.bannerRepository.findById(id);
    if (!banner) {
      throw new NotFoundException('Banner not found');
    }
    await this.bannerRepository.delete(id);
    if (banner.status === PublishStatus.PUBLISHED) {
      await this.notifyRevalidation();
    }
  }

  /**
   * Reorder ONE placement bucket (admin, TASK-295) and return the refreshed FULL admin
   * banner list — all placements — so the panel resyncs in a single round-trip, exactly as
   * the category reorder does.
   *
   * The repository's domain errors are mapped to HTTP here, so the wire body carries the
   * stable `error` code the admin panel keys its UA announcements off.
   */
  async reorderPlacement(
    dto: ReorderBannersDto,
    actorId?: string,
  ): Promise<Paginated<BannerEntity>> {
    let banners;
    let total;
    try {
      ({ banners, total } = await this.bannerRepository.reorderPlacement(
        dto.placement,
        dto.orderedIds,
        dto.expectedIds,
      ));
    } catch (error) {
      throw reorderErrorToHttp(error);
    }

    // Revalidate ONLY when the reordered bucket actually contains something the shopper can
    // see — a pure draft shuffle changes nothing public, and this service already gates its
    // revalidation on visibility everywhere else (create / update / delete).
    const bucketHasPublished = banners.some(
      (banner) => banner.placement === dto.placement && banner.status === PublishStatus.PUBLISHED,
    );
    if (bucketHasPublished) {
      await this.notifyRevalidation();
    }

    this.logger.info(
      {
        event: 'banner.reorder',
        placement: dto.placement,
        orderedIds: dto.orderedIds,
        revalidated: bucketHasPublished,
        actorId,
      },
      'Banners reordered',
    );

    // The reorder always answers with the COMPLETE admin list, so its `meta` is the
    // unpaginated one. Shape parity with `findAllAdmin` is load-bearing: the admin panel
    // writes this response straight into the list query's cache
    // (`useReorderLifecycle` → `setQueryData`), and a response missing `meta` would blank
    // the list's row counter the moment someone drags a row.
    return {
      items: banners.map((banner) => BannerEntity.fromPrisma(banner)),
      meta: this.buildMeta(total),
    };
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  /**
   * Pagination metadata. With no `limit` the whole list came back in one response,
   * so it is reported as a single page of size `total` rather than inventing a page
   * size the caller never asked for. An EMPTY unpaginated list would make that size
   * 0, so `totalPages` is short-circuited instead of dividing by zero.
   */
  private buildMeta(total: number, page?: number, limit?: number): PaginationMeta {
    const effectiveLimit = limit ?? total;

    return {
      total,
      page: page ?? 1,
      limit: effectiveLimit,
      totalPages: effectiveLimit === 0 ? 0 : Math.ceil(total / effectiveLimit),
    };
  }

  /**
   * Enforce the promo-tile limit (TASK-2013): at most {@link MAX_ACTIVE_PROMO_TILES}
   * PROMO_TILE banners PUBLISHED or SCHEDULED at once — on create, update and publish.
   *
   * Only a write that makes the banner START occupying a slot is checked: one that lands
   * active in PROMO_TILE while it was not there (or not active) before. A banner that
   * already holds a slot keeps it on every re-save — SCHEDULED → PUBLISHED included — so
   * a placement that is ALREADY over the limit (rows from before the rule) can still be
   * edited and taken down instead of locking every one of its banners.
   *
   * Check-then-write, not under a lock: the writers are a handful of admins, and the
   * worst two simultaneous saves can do is one extra tile, which every later activation
   * then refuses until the placement is back under the limit.
   */
  private async assertPromoTileSlot(
    next: { placement: BannerPlacement; status: PublishStatus },
    current?: { id: string; placement: BannerPlacement; status: PublishStatus },
  ): Promise<void> {
    if (!occupiesPromoTileSlot(next.placement, next.status)) return;
    if (current && occupiesPromoTileSlot(current.placement, current.status)) return;

    const others = await this.bannerRepository.countByPlacementAndStatus(
      BannerPlacement.PROMO_TILE,
      ACTIVE_BANNER_STATUSES,
      current?.id,
    );
    if (others >= MAX_ACTIVE_PROMO_TILES) {
      throw promoTileLimitException();
    }
  }

  private async ensureExists(id: string): Promise<void> {
    const banner = await this.bannerRepository.findById(id);
    if (!banner) {
      throw new NotFoundException('Banner not found');
    }
  }

  /** Parse an ISO date string from the DTO into a Date (or null when absent). */
  private parseScheduledAt(value?: string | null): Date | null {
    return value ? new Date(value) : null;
  }

  /**
   * Resolve the persisted window end (TASK-429) from the admin's intent.
   *
   * A DRAFT has no window: "take it down at" is meaningless for something that is
   * not up, and storing one would re-arm the scheduler against a banner the
   * operator has deliberately parked. For PUBLISHED / SCHEDULED the submitted end
   * is kept verbatim, `null` when omitted (= no end, stays live until a human
   * says otherwise).
   *
   * An end that is already in the PAST is accepted rather than rejected here: the
   * DTO enforces the only rule that is knowable without a clock (end after start),
   * and the scheduler then takes the banner down on its next tick. That keeps one
   * owner for expiry instead of two implementations that can disagree.
   */
  private resolveScheduledUntil(status: PublishStatus, value?: string | null): Date | null {
    if (status === PublishStatus.DRAFT) return null;
    return this.parseScheduledAt(value);
  }

  /** Best-effort storefront revalidation after an admin write. Never throws. */
  private async notifyRevalidation(): Promise<void> {
    await this.revalidation.revalidate(this.revalidateTarget);
  }
}
