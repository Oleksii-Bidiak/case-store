import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PageKind, Prisma, PublishStatus } from '@prisma/client';
import {
  DEFAULT_ADMIN_PAGE_SIZE,
  PageRepository,
  CreatePageInput,
  UpdatePageInput,
  FindAllParams,
  FindAllAdminParams,
} from './pages.repository';
import { PageEntity } from './entities';
import {
  CreatePageDto,
  UpdatePageDto,
  PageListQueryDto,
  AdminPageListQueryDto,
  ReorderPagesDto,
} from './dto';
import { generateSlug } from '../common/utils';
import { sanitizeRichText } from '../common/sanitize';
import { RevalidationNotifier, resolvePublishState, type RevalidateTarget } from '../publishing';
import { reorderErrorToHttp } from '../common/reorder';
import type { Paginated, PaginationMeta } from '../common/pagination';
import { HUB_SLUGS, PAGE_ROOT_PATHS, hubRouteForSlug, revalidatePathsForPage } from './hub-routes';

/** Stable `error` code of the 409 raised for a page address already in use (TASK-566). */
export const PAGE_SLUG_TAKEN = 'PAGE_SLUG_TAKEN';

/** A page identified well enough to purge its storefront routes. */
interface PageRef {
  slug: string;
  kind: PageKind;
}

@Injectable()
export class PageService {
  constructor(
    private readonly pageRepository: PageRepository,
    private readonly revalidation: RevalidationNotifier,
  ) {}

  /**
   * List published pages (public storefront).
   */
  async findAll(query: PageListQueryDto): Promise<Paginated<PageEntity>> {
    const params: FindAllParams = {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      kind: query.kind,
    };

    const { pages, total } = await this.pageRepository.findAll(params);

    return {
      items: pages.map((page) => PageEntity.fromPrisma(page)),
      meta: this.buildMeta(total, params.page, params.limit),
    };
  }

  /**
   * Get a single published page by slug (public).
   * Throws NotFoundException when the page is missing, unpublished, or of a
   * different kind than the caller asked for — the storefront passes the kind
   * its route serves, so a help page can never answer a `/legal/<slug>` request
   * (TASK-435). A HUB row is never served here at all.
   */
  async findPublishedBySlug(slug: string, kind?: PageKind): Promise<PageEntity> {
    const page = await this.pageRepository.findBySlug(slug, kind);

    if (!page) {
      throw new NotFoundException('Page not found');
    }

    return PageEntity.fromPrisma(page);
  }

  /**
   * The page a signed preview opens (TASK-668): page `pageId` in ANY status, but only
   * when it really lives at this address — same slug, and the same kind when the
   * storefront named one. A HUB row has no page and is never served. Returns null
   * otherwise; the caller then serves the ordinary public read.
   */
  async findPreviewBySlug(
    slug: string,
    kind: PageKind | undefined,
    pageId: string,
  ): Promise<PageEntity | null> {
    const page = await this.pageRepository.findById(pageId);
    if (
      !page ||
      page.slug !== slug ||
      page.kind === PageKind.HUB ||
      (kind !== undefined && page.kind !== kind)
    ) {
      return null;
    }
    return PageEntity.fromPrisma(page);
  }

  /**
   * List all pages including drafts (admin). Omitting `page`/`limit` returns the
   * COMPLETE list — the mode the reorder UI requires (TASK-428).
   */
  async findAllAdmin(query: AdminPageListQueryDto = {}): Promise<Paginated<PageEntity>> {
    const params: FindAllAdminParams = {
      page: query.page,
      limit: query.limit,
      status: query.status,
      search: query.search,
      kind: query.kind,
    };

    const { pages, total } = await this.pageRepository.findAllAdmin(params);

    return {
      items: pages.map((page) => PageEntity.fromPrisma(page)),
      meta: this.buildAdminMeta(total, query.page, query.limit),
    };
  }

  /**
   * Get a page by ID (admin). Throws NotFoundException when not found.
   */
  async findByIdAdmin(id: string): Promise<PageEntity> {
    const page = await this.pageRepository.findById(id);

    if (!page) {
      throw new NotFoundException('Page not found');
    }

    return PageEntity.fromPrisma(page);
  }

  /**
   * Create a page (admin). Auto-generates the slug from the title when omitted
   * and translates a slug-uniqueness conflict into a ConflictException.
   */
  async create(dto: CreatePageDto): Promise<PageEntity> {
    const slug = dto.slug ?? generateSlug(dto.title);
    const kind = dto.kind ?? PageKind.LEGAL;
    this.assertHubSlug(kind, slug);

    const existing = await this.pageRepository.findBySlugAny(slug, kind);
    if (existing) {
      throw this.slugTaken(existing.slug, existing.kind);
    }

    const publishState = resolvePublishState(
      {
        status: dto.status ?? PublishStatus.DRAFT,
        scheduledAt: this.parseScheduledAt(dto.scheduledAt),
      },
      new Date(),
    );

    const input: CreatePageInput = {
      slug,
      kind,
      title: dto.title,
      content: sanitizeRichText(dto.content),
      excerpt: dto.excerpt,
      metaTitle: dto.metaTitle,
      metaDescription: dto.metaDescription,
      keywords: dto.keywords,
      ogImage: dto.ogImage,
      status: publishState.status,
      publishedAt: publishState.publishedAt,
      scheduledAt: publishState.scheduledAt,
      sortOrder: dto.sortOrder,
    };

    try {
      const page = await this.pageRepository.create(input);
      const entity = PageEntity.fromPrisma(page);
      if (entity.status === PublishStatus.PUBLISHED) {
        await this.notifyRevalidation(entity);
      }
      return entity;
    } catch (error) {
      this.rethrowUniqueConflict(error, { slug, kind });
    }
  }

  /**
   * Update a page (admin). Guards uniqueness whenever the page's address —
   * slug or kind — changes. 409 STALE_WRITE when `expectedUpdatedAt` — the `updatedAt`
   * the form loaded — is no longer the page's (TASK-2537); nothing is written then, no
   * redirect either.
   */
  async update(
    id: string,
    dto: Omit<UpdatePageDto, 'expectedUpdatedAt'>,
    expectedUpdatedAt: string,
  ): Promise<PageEntity> {
    const page = await this.pageRepository.findById(id);
    if (!page) {
      throw new NotFoundException('Page not found');
    }

    // The kind and slug this row will HAVE after the write — either may be
    // absent from a partial update, and a hub is only valid as a pairing of the
    // two (kind HUB + one of the six hub slugs).
    const nextKind = dto.kind ?? page.kind;
    const nextSlug = dto.slug ?? page.slug;
    this.assertHubSlug(nextKind, nextSlug);

    // A slug is unique per kind (TASK-566), so the address to check is the one
    // the row moves TO — a kind change that keeps the slug can collide too.
    const isAddressChange = nextKind !== page.kind || nextSlug !== page.slug;
    if (isAddressChange) {
      const existing = await this.pageRepository.findBySlugAny(nextSlug, nextKind);
      if (existing && existing.id !== id) {
        throw this.slugTaken(existing.slug, existing.kind);
      }
    }

    const wasPublished = page.status === PublishStatus.PUBLISHED;

    // Record a 301 redirect only when the page was publicly visible BEFORE
    // this write and its address is actually changing (plan 147 §Design
    // Decision 3) — a draft's URL was never reachable, so no redirect. A kind
    // change moves the page between `/legal` and `/info` just as a rename does,
    // so it is recorded too (TASK-566). A HUB row is on neither side: it has no
    // address of its own, so there is nothing to redirect from or to.
    const slugRename =
      wasPublished && isAddressChange && page.kind !== PageKind.HUB && nextKind !== PageKind.HUB
        ? {
            from: { kind: page.kind, slug: page.slug },
            to: { kind: nextKind, slug: nextSlug },
          }
        : undefined;

    const input: UpdatePageInput = {
      slug: dto.slug,
      kind: dto.kind,
      title: dto.title,
      // Only sanitize when content is actually being written; leave `undefined`
      // untouched so a partial update never blanks the stored body.
      content: dto.content !== undefined ? sanitizeRichText(dto.content) : undefined,
      excerpt: dto.excerpt,
      metaTitle: dto.metaTitle,
      metaDescription: dto.metaDescription,
      keywords: dto.keywords,
      ogImage: dto.ogImage,
      sortOrder: dto.sortOrder,
    };

    // Only touch publish fields when the admin actually sent a `status`.
    if (dto.status !== undefined) {
      const resolved = resolvePublishState(
        { status: dto.status, scheduledAt: this.parseScheduledAt(dto.scheduledAt) },
        new Date(),
      );
      input.status = resolved.status;
      input.scheduledAt = resolved.scheduledAt;
      // Preserve the ORIGINAL publish time when the page was already live and
      // stays live — re-saving a published page must not reset publishedAt.
      input.publishedAt =
        resolved.status === PublishStatus.PUBLISHED && wasPublished && page.publishedAt
          ? page.publishedAt
          : resolved.publishedAt;
    }

    try {
      const updated = await this.pageRepository.update(id, input, expectedUpdatedAt, slugRename);
      const entity = PageEntity.fromPrisma(updated);
      // Revalidate whenever public visibility could have changed: the page is
      // live now, or it was live before (e.g. just unpublished). The page's
      // address BEFORE the write is purged alongside the one after it, so a slug
      // rename drops the stale route (and the fresh 301 is served at once —
      // mirrors BlogService, TASK-285-E) and a KIND change purges the surface the
      // page just left as well as the one it joined.
      if (wasPublished || entity.status === PublishStatus.PUBLISHED) {
        await this.notifyRevalidation(
          { slug: page.slug, kind: page.kind },
          { slug: entity.slug, kind: entity.kind },
        );
      }
      return entity;
    } catch (error) {
      this.rethrowUniqueConflict(error, { slug: nextSlug, kind: nextKind });
    }
  }

  /**
   * Publish a page (status = PUBLISHED). Throws NotFoundException when not found, and
   * 409 STALE_WRITE when `expectedUpdatedAt` — the list row's `updatedAt` — is no longer
   * current (TASK-2673).
   */
  async publish(id: string, expectedUpdatedAt: string): Promise<PageEntity> {
    await this.ensureExists(id);
    const page = await this.pageRepository.publish(id, expectedUpdatedAt);
    const entity = PageEntity.fromPrisma(page);
    await this.notifyRevalidation(entity);
    return entity;
  }

  /**
   * Unpublish a page (status = DRAFT). Throws NotFoundException when not found, and
   * 409 STALE_WRITE for a stale `expectedUpdatedAt` (TASK-2673).
   */
  async unpublish(id: string, expectedUpdatedAt: string): Promise<PageEntity> {
    await this.ensureExists(id);
    const page = await this.pageRepository.unpublish(id, expectedUpdatedAt);
    const entity = PageEntity.fromPrisma(page);
    // Purge the now-stale published copy from the storefront cache.
    await this.notifyRevalidation(entity);
    return entity;
  }

  /**
   * Hard-delete a page (admin). Throws NotFoundException when not found.
   */
  async delete(id: string): Promise<void> {
    await this.ensureExists(id);
    await this.pageRepository.delete(id);
  }

  /**
   * Rewrite the complete ordering of the static-page list (admin, TASK-428) and return
   * the refreshed COMPLETE admin list, so the panel resyncs in a single round-trip.
   *
   * The repository's domain errors are mapped to HTTP here, so the wire body carries the
   * stable `error` code the admin panel keys its UA announcements off.
   *
   * Only the HUB is revalidated: a reorder changes the sequence `/legal` renders, never
   * the content of any single `/legal/<slug>` route.
   */
  async reorder(dto: ReorderPagesDto): Promise<Paginated<PageEntity>> {
    let pages;
    let total;
    try {
      ({ pages, total } = await this.pageRepository.reorderAll(dto.orderedIds, dto.expectedIds));
    } catch (error) {
      throw reorderErrorToHttp(error);
    }

    // Coarse on purpose, and coarser than it was: reordering moves rows inside
    // whichever hub lists them, and since TASK-435 that is no longer only
    // `/legal` — an INFO page reordered here surfaces on `/info`. The wave that
    // wrote this line and the wave that added `kind` landed separately, so
    // purging `/legal` alone would have left `/info` serving yesterday's order
    // with every container reporting healthy. Same list the scheduler purges for
    // the same reason: the new order is a property of the lists, not of one row.
    await this.revalidation.revalidate({
      tags: ['pages'],
      paths: [...PAGE_ROOT_PATHS],
    });

    // Shape parity with `findAllAdmin` is load-bearing: the admin panel writes this
    // response straight into the list query's cache (`useReorderLifecycle` →
    // `setQueryData`), and a response missing `meta` would blank the row counter the
    // moment someone drags a row.
    return {
      items: pages.map((page) => PageEntity.fromPrisma(page)),
      meta: this.buildAdminMeta(total),
    };
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  private async ensureExists(id: string): Promise<void> {
    const page = await this.pageRepository.findById(id);
    if (!page) {
      throw new NotFoundException('Page not found');
    }
  }

  private buildMeta(total: number, page: number, limit: number): PaginationMeta {
    return {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Admin pagination metadata (TASK-428).
   *
   * The `total` fallback applies ONLY to the complete-list mode — BOTH `page` and `limit`
   * absent — because that is the exact condition `PageRepository.findAllAdmin` treats as
   * "give me everything"; there the whole list really did come back in one response, so it
   * is reported as a single page of size `total` rather than inventing a page size the
   * caller never asked for. An EMPTY unpaginated list would make that size 0, so
   * `totalPages` is short-circuited instead of dividing by zero.
   *
   * In every other mode the meta MUST use the same `DEFAULT_ADMIN_PAGE_SIZE` the repository
   * sliced with (TASK-429, review finding #12). The two used to disagree: `?page=2` with no
   * `limit` returned rows 21-40 while the meta claimed `{ page: 2, limit: total,
   * totalPages: 1 }` — a pager that reads its own response then renders "сторінка 2 з 1"
   * and quietly hides every row past the first page.
   */
  private buildAdminMeta(total: number, page?: number, limit?: number): PaginationMeta {
    const isCompleteList = page === undefined && limit === undefined;
    const effectiveLimit = isCompleteList ? total : (limit ?? DEFAULT_ADMIN_PAGE_SIZE);

    return {
      total,
      page: page ?? 1,
      limit: effectiveLimit,
      totalPages: effectiveLimit === 0 ? 0 : Math.ceil(total / effectiveLimit),
    };
  }

  /** Parse an ISO date string from the DTO into a Date (or null when absent). */
  private parseScheduledAt(value?: string | null): Date | null {
    return value ? new Date(value) : null;
  }

  /**
   * Reject a HUB row whose slug names no hub route (TASK-435).
   *
   * A HUB row's slug is not an address, it is the NAME of the storefront route
   * whose meta tags it carries. `kind: HUB, slug: "pro-nas"` would therefore be a
   * ghost: editable in the panel, attached to nothing, rendered nowhere — and
   * silently so, which is exactly the kind of defect nobody notices for months.
   * Only the two ways of creating one (create / update) can produce it, so both
   * pass through here.
   */
  private assertHubSlug(kind: PageKind, slug: string): void {
    if (kind === PageKind.HUB && !hubRouteForSlug(slug)) {
      throw new BadRequestException(
        `A HUB page describes an existing storefront hub, so its slug must be one of: ${HUB_SLUGS.join(', ')}`,
      );
    }
  }

  /**
   * Cache-revalidation target for one or more pages, by kind:
   * LEGAL → `/legal` + `/legal/<slug>`, INFO → `/info` + `/info/<slug>`,
   * HUB → the one hub route the row describes. Several refs merge into a single
   * purge (a rename or a kind change names the page twice — before and after).
   */
  private revalidateTargetForPages(refs: PageRef[]): RevalidateTarget {
    const tags = new Set<string>(['pages']);
    const paths = new Set<string>();
    for (const ref of refs) {
      tags.add(`page:${ref.slug}`);
      for (const path of revalidatePathsForPage(ref.kind, ref.slug)) {
        paths.add(path);
      }
    }
    return { tags: [...tags], paths: [...paths] };
  }

  /** Best-effort storefront revalidation after an admin write. Never throws. */
  private async notifyRevalidation(...refs: PageRef[]): Promise<void> {
    await this.revalidation.revalidate(this.revalidateTargetForPages(refs));
  }

  /**
   * The 409 for an address another page already holds (TASK-566). It names the
   * kind of the OWNING row: uniqueness is per kind, and the admin panel shows
   * each kind on its own tab, so "Slug is already taken" alone sent operators
   * hunting through a tab that did not list the culprit. `error` is a stable
   * code the panel can key its own UA sentence off.
   */
  private slugTaken(slug: string, kind: PageKind): ConflictException {
    const article = kind === PageKind.INFO ? 'an' : 'a';
    return new ConflictException({
      error: PAGE_SLUG_TAKEN,
      message: `Slug "${slug}" is already taken by ${article} ${kind} page`,
    });
  }

  /**
   * Re-throw a Prisma unique-constraint violation on `(kind, slug)` as the same
   * ConflictException the pre-check raises — the race between check and write
   * lands on the address this call was writing. Any other error is re-thrown
   * unchanged. `never` return keeps the call site exhaustive for the type checker.
   */
  private rethrowUniqueConflict(error: unknown, address: { slug: string; kind: PageKind }): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw this.slugTaken(address.slug, address.kind);
    }
    throw error;
  }
}
