import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Carousel, HomeBlockType, PublishStatus } from '@prisma/client';
import { CarouselService, PublicCarouselEntity } from '../carousels';
import { RevalidationNotifier, resolvePublishState } from '../publishing';
import { reorderErrorToHttp } from '../common/reorder';
import { StaleWriteException } from '../common/concurrency';
import {
  HomeBlockRecord,
  HomeBlockRepository,
  UpdateHomeBlockInput,
} from './home-block.repository';
import { CreateHomeBlockDto, ReorderHomeBlocksDto, UpdateHomeBlockDto } from './dto';
import {
  HomeBlockCarouselSummaryEntity,
  HomeBlockEntity,
  HomeBlockTabEntity,
  PublicHomeBlockEntity,
} from './entities';
import { isSystemHomeBlockType, visibleHomeBlocks } from './home-block.rules';

/** Stable error codes the admin screen keys its messages off. */
export const HomeBlockErrorCode = {
  SYSTEM: 'HOME_BLOCK_SYSTEM',
  FIELD_NOT_ALLOWED: 'HOME_BLOCK_FIELD_NOT_ALLOWED',
} as const;

/**
 * The homepage as a list of blocks (TASK-661, plan 186).
 *
 * Content stays where it is edited — carousels resolve their products through
 * `CarouselService.resolvePublic`, the one place that logic lives — and this service
 * decides only which sections stand on the page, where, and whether they are live.
 */
@Injectable()
export class HomeBlockService {
  constructor(
    private readonly homeBlockRepository: HomeBlockRepository,
    private readonly carouselService: CarouselService,
    private readonly revalidation: RevalidationNotifier,
  ) {}

  /**
   * The storefront homepage: blocks in page order, every carousel resolved with its
   * products in this ONE call (no request per section). `preview` (a valid signed
   * `home` token, TASK-668) also returns DRAFT / SCHEDULED blocks and draft carousels.
   * Visibility is `visibleHomeBlocks` — see its docblock.
   */
  async findPublic(options: { preview?: boolean } = {}): Promise<PublicHomeBlockEntity[]> {
    const preview = options.preview === true;
    const rows = await this.homeBlockRepository.findForPage({ includeUnpublished: preview });
    const blocks = visibleHomeBlocks(rows, preview);

    // Every carousel the page needs, once each, in first-use order.
    const needed = new Map<string, Carousel>();
    for (const block of blocks) {
      if (block.type === HomeBlockType.CAROUSEL && block.carousel) {
        needed.set(block.carousel.id, block.carousel);
      }
      for (const tab of block.type === HomeBlockType.TABS ? block.tabs : []) {
        needed.set(tab.carousel.id, tab.carousel);
      }
    }
    const resolved = new Map<string, PublicCarouselEntity>();
    for (const carousel of await this.carouselService.resolvePublic([...needed.values()])) {
      resolved.set(carousel.id, carousel);
    }

    return blocks.map((block) => {
      const entity = new PublicHomeBlockEntity();
      entity.id = block.id;
      entity.type = block.type;
      entity.title = block.type === HomeBlockType.TABS ? block.title : null;
      entity.sortOrder = block.sortOrder;
      entity.status = block.status;
      entity.carousel =
        block.type === HomeBlockType.CAROUSEL && block.carousel
          ? (resolved.get(block.carousel.id) ?? null)
          : null;
      entity.tabs =
        block.type === HomeBlockType.TABS
          ? block.tabs
              .map((tab) => resolved.get(tab.carousel.id))
              .filter((tab): tab is PublicCarouselEntity => tab !== undefined)
          : [];
      return entity;
    });
  }

  /** Every block of every status, in page order, with the flags the admin screen shows. */
  async findAllAdmin(): Promise<HomeBlockEntity[]> {
    return this.toAdminEntities(await this.homeBlockRepository.findAll());
  }

  async findByIdAdmin(id: string): Promise<HomeBlockEntity> {
    return this.toAdminEntity(await this.requireBlock(id));
  }

  /**
   * Add a CAROUSEL or TABS block (the DTO already enforced which fields belong to which
   * type). Every carousel it names must exist — any status: a block may be prepared for
   * a carousel that is still a draft, and stays hidden until it is published. The same
   * carousel may stand in two blocks; the admin screen warns, the API allows it.
   */
  async create(dto: CreateHomeBlockDto): Promise<HomeBlockEntity> {
    const tabCarouselIds = dto.type === HomeBlockType.TABS ? (dto.tabs ?? []) : [];
    const carouselId = dto.type === HomeBlockType.CAROUSEL ? (dto.carouselId ?? null) : null;
    await this.assertCarouselsExist([...(carouselId ? [carouselId] : []), ...tabCarouselIds]);

    const publishState = resolvePublishState(
      { status: dto.status ?? PublishStatus.DRAFT, scheduledAt: parseDate(dto.scheduledAt) },
      new Date(),
    );

    const created = await this.homeBlockRepository.create({
      type: dto.type,
      title: dto.type === HomeBlockType.TABS ? (dto.title ?? null) : null,
      carouselId,
      tabCarouselIds,
      position: dto.position ?? undefined,
      ...publishState,
    });
    if (created.status === PublishStatus.PUBLISHED) {
      await this.notifyRevalidation();
    }
    return this.toAdminEntity(created);
  }

  /**
   * Edit a block: title / tabs (TABS), the carousel (CAROUSEL), publish state (any).
   * A field that does not belong to the stored type is a 400 — the type is fixed.
   * 409 STALE_WRITE when `expectedUpdatedAt` — the `updatedAt` the dialog loaded — is no
   * longer the block's (TASK-2537, TASK-1906); nothing is written then, tabs included.
   */
  async update(
    id: string,
    dto: Omit<UpdateHomeBlockDto, 'expectedUpdatedAt'>,
    expectedUpdatedAt: string,
  ): Promise<HomeBlockEntity> {
    const block = await this.requireBlock(id);
    this.assertFieldsFitType(block.type, dto);

    // `?? undefined` / `!= null`: defence in depth — the DTO already rejects `null`, and
    // a `null` reaching here must mean "leave as is", never "clear" (W1).
    const input: UpdateHomeBlockInput = {
      title: dto.title ?? undefined,
      carouselId: dto.carouselId ?? undefined,
      tabCarouselIds: dto.tabs ?? undefined,
    };
    await this.assertCarouselsExist([
      ...(dto.carouselId ? [dto.carouselId] : []),
      ...(dto.tabs ?? []),
    ]);

    const wasPublished = block.status === PublishStatus.PUBLISHED;
    if (dto.status != null) {
      const resolved = resolvePublishState(
        { status: dto.status, scheduledAt: parseDate(dto.scheduledAt) },
        new Date(),
      );
      input.status = resolved.status;
      input.scheduledAt = resolved.scheduledAt;
      // Re-saving a live block must not reset when it went live.
      input.publishedAt =
        resolved.status === PublishStatus.PUBLISHED && wasPublished && block.publishedAt
          ? block.publishedAt
          : resolved.publishedAt;
    }

    const updated = await this.homeBlockRepository.update(id, input, expectedUpdatedAt);
    if (wasPublished || updated.status === PublishStatus.PUBLISHED) {
      await this.notifyRevalidation();
    }
    return this.toAdminEntity(updated);
  }

  /**
   * Show now. Idempotent: an already PUBLISHED block is returned as it is — a second
   * click must not move `publishedAt` (when it went live) to now, nor purge the cache
   * for a page that did not change.
   *
   * `expectedUpdatedAt` is the list row's `updatedAt` (TASK-2673): a stale one is 409
   * STALE_WRITE — on the write path from the guarded UPDATE itself, and on the no-op
   * path from the version compare, so a row that changed since the list loaded is never
   * answered 200 «already shown».
   */
  async publish(id: string, expectedUpdatedAt: string): Promise<HomeBlockEntity> {
    const current = await this.requireBlock(id);
    if (current.status === PublishStatus.PUBLISHED) {
      if (current.updatedAt.getTime() !== new Date(expectedUpdatedAt).getTime()) {
        throw new StaleWriteException();
      }
      return this.toAdminEntity(current);
    }
    const block = await this.homeBlockRepository.publish(id, expectedUpdatedAt);
    await this.notifyRevalidation();
    return this.toAdminEntity(block);
  }

  /**
   * Hide (back to draft) — the block keeps its place on the page. 409 STALE_WRITE for a
   * stale `expectedUpdatedAt` (TASK-2673).
   */
  async unpublish(id: string, expectedUpdatedAt: string): Promise<HomeBlockEntity> {
    await this.requireBlock(id);
    const block = await this.homeBlockRepository.unpublish(id, expectedUpdatedAt);
    await this.notifyRevalidation();
    return this.toAdminEntity(block);
  }

  /**
   * Remove a CAROUSEL or TABS block from the page. The carousels stay in «Каруселі».
   * A singleton block cannot be removed — only hidden or moved (409 HOME_BLOCK_SYSTEM).
   */
  async delete(id: string): Promise<void> {
    const block = await this.requireBlock(id);
    if (isSystemHomeBlockType(block.type)) {
      throw new ConflictException({
        error: HomeBlockErrorCode.SYSTEM,
        message:
          'This block is part of every homepage and cannot be removed — hide it or move it instead',
      });
    }
    // The repository compacts the page order under its lock; `false` = a concurrent
    // delete got there first.
    if (!(await this.homeBlockRepository.delete(id))) {
      throw new NotFoundException('Home block not found');
    }
    if (block.status === PublishStatus.PUBLISHED) {
      await this.notifyRevalidation();
    }
  }

  /** Rewrite the page order; returns the refreshed admin list. */
  async reorder(dto: ReorderHomeBlocksDto): Promise<HomeBlockEntity[]> {
    let rows: HomeBlockRecord[];
    try {
      rows = await this.homeBlockRepository.reorder(dto.orderedIds, dto.expectedIds);
    } catch (error) {
      throw reorderErrorToHttp(error);
    }
    if (rows.some((row) => row.status === PublishStatus.PUBLISHED)) {
      await this.notifyRevalidation();
    }
    return this.toAdminEntities(rows);
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  private async requireBlock(id: string): Promise<HomeBlockRecord> {
    const block = await this.homeBlockRepository.findById(id);
    if (!block) {
      throw new NotFoundException('Home block not found');
    }
    return block;
  }

  private assertFieldsFitType(
    type: HomeBlockType,
    dto: Omit<UpdateHomeBlockDto, 'expectedUpdatedAt'>,
  ): void {
    const stray: string[] = [];
    if (dto.carouselId !== undefined && type !== HomeBlockType.CAROUSEL) stray.push('carouselId');
    if (dto.title !== undefined && type !== HomeBlockType.TABS) stray.push('title');
    if (dto.tabs !== undefined && type !== HomeBlockType.TABS) stray.push('tabs');
    if (stray.length > 0) {
      throw new BadRequestException({
        error: HomeBlockErrorCode.FIELD_NOT_ALLOWED,
        message: `${stray.join(', ')} cannot be set on a ${type} block`,
      });
    }
  }

  private async assertCarouselsExist(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const unique = [...new Set(ids)];
    const found = await this.carouselService.findByIds(unique);
    if (found.length !== unique.length) {
      throw new NotFoundException('Carousel not found');
    }
  }

  /** Best-effort storefront revalidation after an admin write. Never throws. */
  private async notifyRevalidation(): Promise<void> {
    await this.revalidation.revalidate(this.homeBlockRepository.revalidateTarget);
  }

  private async toAdminEntity(block: HomeBlockRecord): Promise<HomeBlockEntity> {
    const [entity] = await this.toAdminEntities([block]);
    return entity;
  }

  /**
   * Admin entities with their flags. `isEmpty` needs to know whether each PUBLISHED
   * carousel the blocks point at resolves to any product right now (W2) — a published
   * «Розпродаж» with nothing on sale draws nothing on the storefront. Those carousels
   * are resolved through `CarouselService.resolvePublic`, the SAME code the homepage
   * runs (so "empty here" cannot disagree with "empty on the site"): each distinct
   * carousel once, with bounded concurrency — never one query per block. Unpublished
   * carousels are not resolved at all; the site does not show them anyway.
   */
  private async toAdminEntities(blocks: readonly HomeBlockRecord[]): Promise<HomeBlockEntity[]> {
    const published = new Map<string, Carousel>();
    const take = (carousel: Carousel | null) => {
      if (carousel?.status === PublishStatus.PUBLISHED) published.set(carousel.id, carousel);
    };
    for (const block of blocks) {
      if (block.type === HomeBlockType.CAROUSEL) take(block.carousel);
      if (block.type === HomeBlockType.TABS) block.tabs.forEach((tab) => take(tab.carousel));
    }

    const productCount = new Map<string, number>();
    if (published.size > 0) {
      for (const carousel of await this.carouselService.resolvePublic([...published.values()])) {
        productCount.set(carousel.id, carousel.products.length);
      }
    }
    const showsSomething = (carousel: Carousel | null): boolean =>
      carousel?.status === PublishStatus.PUBLISHED && (productCount.get(carousel.id) ?? 0) > 0;

    return blocks.map((block) => toAdminEntity(block, showsSomething));
  }
}

function parseDate(value?: string | null): Date | null {
  return value ? new Date(value) : null;
}

function toCarouselSummary(carousel: Carousel): HomeBlockCarouselSummaryEntity {
  const summary = new HomeBlockCarouselSummaryEntity();
  summary.id = carousel.id;
  summary.title = carousel.title;
  summary.source = carousel.source;
  summary.status = carousel.status;
  return summary;
}

/**
 * Map one record to the admin entity. `showsSomething(carousel)` answers whether the
 * carousel is PUBLISHED and resolves to at least one product — see
 * `HomeBlockService.toAdminEntities`.
 */
function toAdminEntity(
  block: HomeBlockRecord,
  showsSomething: (carousel: Carousel | null) => boolean,
): HomeBlockEntity {
  const entity = new HomeBlockEntity();
  entity.id = block.id;
  entity.type = block.type;
  entity.title = block.title;
  entity.sortOrder = block.sortOrder;
  entity.status = block.status;
  entity.publishedAt = block.publishedAt;
  entity.scheduledAt = block.scheduledAt;
  entity.carousel = block.carousel ? toCarouselSummary(block.carousel) : null;
  entity.tabs = block.tabs.map((tab) => {
    const tabEntity = new HomeBlockTabEntity();
    tabEntity.sortOrder = tab.sortOrder;
    tabEntity.carousel = toCarouselSummary(tab.carousel);
    return tabEntity;
  });
  entity.isSystem = isSystemHomeBlockType(block.type);
  entity.isOrphaned = block.type === HomeBlockType.CAROUSEL && block.carousel === null;
  entity.isEmpty =
    (block.type === HomeBlockType.CAROUSEL && !showsSomething(block.carousel)) ||
    (block.type === HomeBlockType.TABS && !block.tabs.some((tab) => showsSomething(tab.carousel)));
  entity.createdAt = block.createdAt;
  entity.updatedAt = block.updatedAt;
  return entity;
}
