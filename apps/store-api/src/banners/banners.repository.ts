import { Injectable, NotFoundException } from '@nestjs/common';
import { Banner, BannerPlacement, Prisma, PublishStatus } from '@prisma/client';
import { guardedUpdate } from '../common/concurrency';
import { PrismaService } from '../prisma';
import type { PublishablePort, RevalidateTarget } from '../publishing';
import { ReorderTx, acquireAdvisoryLocks, lockKey, reorderBucket } from '../common/reorder';

/**
 * Advisory-lock namespace for banners (TASK-295). MANDATORY prefix: advisory locks are
 * DATABASE-GLOBAL, so without it a banner reorder would serialise against an unrelated
 * resource's bucket of the same name.
 */
const LOCK_RESOURCE = 'banners';

/** The 404 a guarded edit answers for a banner deleted while its form was open. */
const bannerNotFound = (): Error => new NotFoundException('Banner not found');

/**
 * The order of the banners WITHIN a placement, in the admin list and in the reorder
 * snapshot alike (TASK-2606: `expectedIds` is compared against the snapshot IN ORDER, so
 * the two must agree exactly). `id` breaks a full tie.
 */
const BUCKET_ORDER: Prisma.BannerOrderByWithRelationInput[] = [
  { sortOrder: 'asc' },
  { createdAt: 'asc' },
  { id: 'asc' },
];

/** Page size used when the admin asks for a page but names no `limit` (TASK-357). */
const DEFAULT_ADMIN_PAGE_SIZE = 20;

/** Banners are bucketed by `placement` — each placement is its own independent list. */
const placementLockKey = (placement: BannerPlacement): string => lockKey(LOCK_RESOURCE, placement);

/** Any client the reads accept: the injected singleton or an interactive-transaction client. */
type BannerDbClient = PrismaService | ReorderTx;

/**
 * Filter params for the public (published-only) banner list.
 */
export interface FindPublishedParams {
  placement?: BannerPlacement;
  /**
   * A signed homepage preview (TASK-668): DRAFT and SCHEDULED banners too, so the
   * owner sees the page as it will look. Never set on an ordinary public read.
   */
  includeUnpublished?: boolean;
}

/**
 * Filter params for the admin banner list (all statuses).
 *
 * `page` / `limit` are OPTIONAL and jointly opt-in: when both are absent the
 * read returns the complete list, which is the mode the reorder UI depends on
 * (its payload must name every banner in a placement).
 */
export interface FindAllAdminParams {
  placement?: BannerPlacement;
  status?: PublishStatus;
  page?: number;
  limit?: number;
  search?: string;
}

/**
 * Result of an admin banner query. `total` counts the rows matching the FILTERS,
 * not the rows returned, so the caller can build honest pagination metadata.
 */
export interface PaginatedBannersResult {
  banners: Banner[];
  total: number;
}

/**
 * Allowed fields for creating a banner. Publish fields are pre-resolved by the
 * service via `resolvePublishState`.
 */
export interface CreateBannerInput {
  placement: BannerPlacement;
  title: string;
  subtitle?: string | null;
  imageUrl?: string | null;
  imageBlurDataUrl?: string | null;
  ctaLabel?: string | null;
  ctaHref?: string | null;
  theme?: string | null;
  sortOrder?: number;
  status: PublishStatus;
  publishedAt: Date | null;
  scheduledAt: Date | null;
  /** End of the publication window; null = no end (TASK-429). */
  scheduledUntil: Date | null;
}

/**
 * Allowed fields for updating a banner. Only provided fields are written.
 */
export interface UpdateBannerInput {
  placement?: BannerPlacement;
  title?: string;
  subtitle?: string | null;
  imageUrl?: string | null;
  imageBlurDataUrl?: string | null;
  ctaLabel?: string | null;
  ctaHref?: string | null;
  theme?: string | null;
  sortOrder?: number;
  status?: PublishStatus;
  publishedAt?: Date | null;
  scheduledAt?: Date | null;
  /** End of the publication window; null = no end (TASK-429). */
  scheduledUntil?: Date | null;
}

/**
 * Repository encapsulating all Prisma access for the Banner model.
 * Services depend on this class — never on PrismaClient directly.
 *
 * Also implements {@link PublishablePort}: it is registered under
 * `PUBLISHABLE_REPOSITORY` so the PublishingScheduler flips due SCHEDULED
 * banners live on its cron tick, purging the homepage cache afterwards.
 */
@Injectable()
export class BannerRepository implements PublishablePort {
  constructor(private readonly prisma: PrismaService) {}

  /** Cache target purged when scheduled banners go live (see PublishingScheduler). */
  readonly revalidateTarget: RevalidateTarget = {
    tags: ['banners'],
    paths: ['/'],
  };

  /**
   * Find all PUBLISHED banners, optionally filtered by placement. Ordered by
   * placement, then sortOrder ascending — the storefront groups them per
   * placement. `status = PUBLISHED` is the single public-visibility gate.
   */
  findAllPublished(params: FindPublishedParams = {}): Promise<Banner[]> {
    const where: Prisma.BannerWhereInput = {
      ...(params.includeUnpublished !== true && { status: PublishStatus.PUBLISHED }),
      ...(params.placement !== undefined && { placement: params.placement }),
    };

    return this.prisma.banner.findMany({
      where,
      orderBy: [{ placement: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /**
   * Find all banners (any status) with optional placement and status filters.
   * Admin listing.
   *
   * The `createdAt: 'asc'` tiebreaker is LOAD-BEARING (TASK-295): it used to be `'desc'`,
   * so while every `sortOrder` is still 0 (the pre-reorder state of every legacy row) the
   * admin list was the exact REVERSE of `findAllPublished`'s — the operator dragged rows in
   * one order and the shopper saw another. The admin list must be WYSIWYG, so both reads
   * now tiebreak identically. Do not flip it back.
   *
   * Accepts a transaction client so the reorder endpoint can re-read the refreshed list
   * inside its own transaction.
   *
   * Pagination is OPT-IN (TASK-357): with neither `page` nor `limit` the query keeps its
   * pre-TASK-357 shape — no `skip`/`take`, and `total` comes from the returned rows instead
   * of a second `count` round-trip.
   */
  async findAllAdmin(
    params: FindAllAdminParams = {},
    client: BannerDbClient = this.prisma,
  ): Promise<PaginatedBannersResult> {
    const where: Prisma.BannerWhereInput = {
      ...(params.placement !== undefined && { placement: params.placement }),
      ...(params.status !== undefined && { status: params.status }),
      ...(params.search && { title: { contains: params.search, mode: 'insensitive' } }),
    };
    const orderBy: Prisma.BannerOrderByWithRelationInput[] = [
      { placement: 'asc' },
      ...BUCKET_ORDER,
    ];

    if (params.page === undefined && params.limit === undefined) {
      const banners = await client.banner.findMany({ where, orderBy });
      return { banners, total: banners.length };
    }

    const limit = params.limit ?? DEFAULT_ADMIN_PAGE_SIZE;
    const skip = ((params.page ?? 1) - 1) * limit;

    const [banners, total] = await Promise.all([
      client.banner.findMany({ where, orderBy, skip, take: limit }),
      client.banner.count({ where }),
    ]);

    return { banners, total };
  }

  /**
   * Rewrite the complete ordering of ONE placement bucket and return the refreshed FULL
   * admin banner list (all placements), read inside the same transaction (TASK-295).
   *
   * `scope: { placement }` is the safety net: every write is `WHERE id = … AND placement =
   * …`, so an id forged from another placement silently updates nothing instead of being
   * stolen into this bucket. Cross-placement moves are out of scope by design — they stay a
   * form edit.
   *
   * Throws the domain errors of `common/reorder/reorder.errors.ts`; the service maps them.
   */
  reorderPlacement(
    placement: BannerPlacement,
    orderedIds: readonly string[],
    expectedIds: readonly string[],
  ): Promise<PaginatedBannersResult> {
    return reorderBucket<PaginatedBannersResult>(this.prisma, {
      resource: LOCK_RESOURCE,
      bucket: placement,
      orderedIds,
      // TASK-2606: the placement's order as the tab loaded it, read back in that order.
      expectedIds,
      scope: { placement },
      snapshot: (tx) =>
        tx.banner.findMany({
          where: { placement },
          select: { id: true, sortOrder: true },
          orderBy: BUCKET_ORDER,
        }),
      table: 'banner',
      result: (tx) => this.findAllAdmin({}, tx),
    });
  }

  /**
   * Count the banners in `placement` whose status is one of `statuses`, leaving out
   * `excludeId` (the banner being written) — the read behind the promo-tile limit
   * (TASK-2013). The service owns which statuses count as "active".
   */
  countByPlacementAndStatus(
    placement: BannerPlacement,
    statuses: readonly PublishStatus[],
    excludeId?: string,
  ): Promise<number> {
    return this.prisma.banner.count({
      where: {
        placement,
        status: { in: [...statuses] },
        ...(excludeId !== undefined && { id: { not: excludeId } }),
      },
    });
  }

  /**
   * Find a banner by ID regardless of status (admin use).
   */
  findById(id: string): Promise<Banner | null> {
    return this.prisma.banner.findUnique({ where: { id } });
  }

  /**
   * Create a new banner, APPENDED to the end of its placement bucket
   * (`sortOrder = max(bucket) + 1`, `0` for the first banner in it) — TASK-295.
   *
   * The old `data.sortOrder ?? 0` default put every new banner ON TOP OF the first one the
   * moment the admin form stops sending a hand-typed `sortOrder` (which the reorder UI
   * removes): the whole bucket would sit at slot 0 and its order would be DB-arbitrary.
   * Same shape as `CategoryRepository.create` — the `max + 1` read runs inside a
   * transaction holding the bucket's advisory lock, so it cannot race a concurrent append
   * or a concurrent `reorderPlacement` and hand out a duplicate slot.
   *
   * An EXPLICIT `data.sortOrder` still wins (the create DTO still exposes the field until
   * the admin panel drops it) — the append is only the default.
   */
  create(data: CreateBannerInput): Promise<Banner> {
    return this.prisma.$transaction(async (tx) => {
      await acquireAdvisoryLocks(tx, [placementLockKey(data.placement)]);

      const sortOrder = data.sortOrder ?? (await this.nextSortOrder(tx, data.placement));

      return tx.banner.create({
        data: {
          placement: data.placement,
          title: data.title,
          subtitle: data.subtitle ?? null,
          imageUrl: data.imageUrl ?? null,
          imageBlurDataUrl: data.imageBlurDataUrl ?? null,
          ctaLabel: data.ctaLabel ?? null,
          ctaHref: data.ctaHref ?? null,
          theme: data.theme ?? null,
          sortOrder,
          status: data.status,
          publishedAt: data.publishedAt,
          scheduledAt: data.scheduledAt,
          scheduledUntil: data.scheduledUntil,
        },
      });
    });
  }

  /** The append slot of a placement bucket: `max(sortOrder) + 1`, or 0 when it is empty. */
  private async nextSortOrder(tx: ReorderTx, placement: BannerPlacement): Promise<number> {
    const { _max } = await tx.banner.aggregate({
      where: { placement },
      _max: { sortOrder: true },
    });
    return _max.sortOrder === null ? 0 : _max.sortOrder + 1;
  }

  /**
   * Update a banner's fields IN PLACE. Only provided fields are written.
   *
   * Valid only while the row STAYS in its placement. A `placement` that differs from the
   * stored one must go through {@link updateWithPlacementMove} instead — see its docblock
   * for the duplicate-slot failure this plain write causes. The service makes that call.
   *
   * `expectedUpdatedAt` (TASK-2537) is the `updatedAt` the banner form loaded: the write
   * goes through {@link guardedUpdate}, so of two tabs the later save is refused with 409
   * STALE_WRITE (404 for a banner gone meanwhile). The re-read shares the transaction, so
   * the echo carries the version THIS write produced.
   */
  update(id: string, data: UpdateBannerInput, expectedUpdatedAt: string): Promise<Banner> {
    return this.prisma.$transaction(async (tx) => {
      await guardedUpdate(tx.banner, { id, expectedUpdatedAt }, data, { notFound: bannerNotFound });
      return tx.banner.findUniqueOrThrow({ where: { id } });
    });
  }

  /**
   * Update a banner that is MOVING to another placement: write the submitted fields and, in
   * the SAME advisory-locked transaction, RE-APPEND the row to the end of the TARGET
   * placement (`sortOrder = max(target) + 1`) — TASK-580, same shape as
   * `CarouselRepository.updateWithPlacementMove`.
   *
   * WHY THE MOVE CANNOT BE A PLAIN `update`. Each placement is an independent `sortOrder`
   * list (TASK-295), and a plain write carries the row's OLD slot into the new list: a
   * HERO_SLIDE banner at slot 0 moved into PROMO_TILE (0,1,2) becomes a SECOND row at 0, and
   * `findAllPublished` tiebreaks the pair by `createdAt` — the banner lands wherever its
   * creation date puts it, not where the operator could predict.
   *
   * The lock is the TARGET placement's, taken before the `max` read and held for the whole
   * transaction, exactly as `create` does: without it a move racing a create or a
   * `reorderPlacement` in the same placement reads the same max and hands out the same slot.
   *
   * The SOURCE placement is left with a hole. Ordering is by relative value, so a gap is
   * invisible, and the next drag there rewrites it anyway — closing it here would mean a
   * second lock in the same transaction to fix nothing.
   *
   * An EXPLICIT `data.sortOrder` still wins, same as in `create` — the append is the default.
   *
   * TASK-2537: guarded by `expectedUpdatedAt` exactly as {@link update} is — a stale form
   * neither moves the banner nor writes its fields. The placement lock comes first, as
   * in `create`, so the guard is still the first row write of the transaction.
   */
  updateWithPlacementMove(
    id: string,
    data: UpdateBannerInput,
    placement: BannerPlacement,
    expectedUpdatedAt: string,
  ): Promise<Banner> {
    return this.prisma.$transaction(async (tx) => {
      await acquireAdvisoryLocks(tx, [placementLockKey(placement)]);

      const sortOrder = data.sortOrder ?? (await this.nextSortOrder(tx, placement));

      await guardedUpdate(
        tx.banner,
        { id, expectedUpdatedAt },
        { ...data, placement, sortOrder },
        { notFound: bannerNotFound },
      );
      return tx.banner.findUniqueOrThrow({ where: { id } });
    });
  }

  /**
   * Publish a banner immediately: status = PUBLISHED, publishedAt = now,
   * scheduledAt cleared.
   *
   * `scheduledUntil` is written EXPLICITLY rather than left alone (TASK-429), and
   * the caller decides its value: {@link BannerService.publish} keeps a window end
   * that is still in the future and passes `null` for one that has already closed.
   * Leaving the stored value untouched would let the scheduler take the banner
   * straight back down on its next tick — the operator would click «Опублікувати»
   * and watch it fall back to draft a minute later with no explanation.
   *
   * `expectedUpdatedAt` (TASK-2673) is the `updatedAt` the list row was loaded with: the
   * write goes through {@link guardedUpdate}, so a stale row action is refused with 409
   * STALE_WRITE (404 for a banner gone meanwhile). That also keeps the caller's
   * `scheduledUntil` honest — it was derived from the row the guard just confirmed.
   */
  publish(
    id: string,
    expectedUpdatedAt: string,
    now: Date = new Date(),
    scheduledUntil: Date | null = null,
  ): Promise<Banner> {
    return this.guardedPublishState(id, expectedUpdatedAt, {
      status: PublishStatus.PUBLISHED,
      publishedAt: now,
      scheduledAt: null,
      scheduledUntil,
    });
  }

  /**
   * Unpublish a banner — returns it to DRAFT: publishedAt, scheduledAt and the
   * window end (TASK-429) all cleared. A pending "take it down at" instant on a
   * draft is meaningless, and keeping it would re-arm the scheduler against a
   * banner the operator has already taken down by hand. Guarded by
   * `expectedUpdatedAt` exactly as {@link publish}.
   */
  unpublish(id: string, expectedUpdatedAt: string): Promise<Banner> {
    return this.guardedPublishState(id, expectedUpdatedAt, {
      status: PublishStatus.DRAFT,
      publishedAt: null,
      scheduledAt: null,
      scheduledUntil: null,
    });
  }

  private guardedPublishState(
    id: string,
    expectedUpdatedAt: string,
    data: Prisma.BannerUpdateManyMutationInput,
  ): Promise<Banner> {
    return this.prisma.$transaction(async (tx) => {
      await guardedUpdate(tx.banner, { id, expectedUpdatedAt }, data, { notFound: bannerNotFound });
      return tx.banner.findUniqueOrThrow({ where: { id } });
    });
  }

  /**
   * Hard-delete a banner. Banners are admin content, not user data — no tombstone.
   */
  delete(id: string): Promise<Banner> {
    return this.prisma.banner.delete({ where: { id } });
  }

  /**
   * {@link PublishablePort.publishDue} — flip every SCHEDULED banner whose
   * `scheduledAt` has passed to PUBLISHED, stamping `publishedAt = now` and
   * clearing `scheduledAt`. Returns the count flipped.
   */
  async publishDue(now: Date): Promise<number> {
    const { count } = await this.prisma.banner.updateMany({
      where: {
        status: PublishStatus.SCHEDULED,
        scheduledAt: { lte: now },
      },
      data: {
        status: PublishStatus.PUBLISHED,
        publishedAt: now,
        scheduledAt: null,
      },
    });
    return count;
  }

  /**
   * {@link PublishablePort.unpublishExpired} (TASK-429) — take back down every
   * PUBLISHED banner whose window end has passed: status → DRAFT, `publishedAt`
   * and `scheduledAt` cleared exactly as the manual {@link unpublish} does.
   * Returns the count unpublished.
   *
   * `scheduledUntil` is cleared TOO, and that is the load-bearing part: the window
   * has been honoured, so it must not fire again. Left in place, it would make the
   * row match this very query the instant anyone re-published the banner, and the
   * scheduler would undo that manual publish within a minute — a promo that
   * refuses to come back.
   *
   * Only PUBLISHED rows are touched: a DRAFT carries no window (both writes above
   * clear it) and a SCHEDULED row has not gone live yet, so "its window closed"
   * cannot apply to it before `publishDue` has published it. Publish-then-expire
   * inside ONE tick is therefore intentional and correct — a window that opened
   * and closed between two ticks leaves the banner where it belongs: down.
   */
  async unpublishExpired(now: Date): Promise<number> {
    const { count } = await this.prisma.banner.updateMany({
      where: {
        status: PublishStatus.PUBLISHED,
        scheduledUntil: { lte: now },
      },
      data: {
        status: PublishStatus.DRAFT,
        publishedAt: null,
        scheduledAt: null,
        scheduledUntil: null,
      },
    });
    return count;
  }
}
