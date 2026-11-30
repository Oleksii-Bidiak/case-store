import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma, PublishStatus } from '@prisma/client';
import { PinoLogger } from 'nestjs-pino';
import {
  BlogRepository,
  CreateBlogPostInput,
  UpdateBlogPostInput,
  FindAllPostsParams,
  FindAllAdminPostsParams,
  FindAllAdminCategoriesParams,
} from './blog.repository';
import { BlogPostEntity, BlogCategoryEntity, BlogPostSuggestionEntity } from './entities';
import {
  BLOG_SUGGEST_DEFAULT_LIMIT,
  CreateBlogPostDto,
  UpdateBlogPostDto,
  BlogPostListQueryDto,
  AdminBlogPostListQueryDto,
  CreateBlogCategoryDto,
  UpdateBlogCategoryDto,
  ReorderBlogCategoriesDto,
  AdminBlogCategoryListQueryDto,
} from './dto';
import { BlogIndexer } from '../search';
import { generateSlug } from '../common/utils';
import { sanitizeRichText } from '../common/sanitize';
import { RevalidationNotifier, resolvePublishState, type RevalidateTarget } from '../publishing';
import { reorderErrorToHttp } from '../common/reorder';
import type { Paginated, PaginationMeta } from '../common/pagination';

/**
 * The `error` codes of the 409 a create / update answers when the slug is held
 * by another post / category (TASK-1984): the admin forms key off them to put
 * the refusal under the slug field. The message stays «Slug is already taken».
 * Keep the values stable.
 */
export const BLOG_POST_SLUG_CONFLICT = 'BLOG_POST_SLUG_CONFLICT';
export const BLOG_CATEGORY_SLUG_CONFLICT = 'BLOG_CATEGORY_SLUG_CONFLICT';
type BlogSlugConflictCode = typeof BLOG_POST_SLUG_CONFLICT | typeof BLOG_CATEGORY_SLUG_CONFLICT;

const slugTaken = (code: BlogSlugConflictCode) => ({
  error: code,
  message: 'Slug is already taken',
});

/**
 * The admin category list is a `Paginated` page even for an unpaginated read, so
 * the panel can show a truthful row count without branching on the query — and so
 * the reorder answer, which the panel writes straight into the list cache, can
 * carry the identical shape.
 */
@Injectable()
export class BlogService {
  constructor(
    private readonly blogRepository: BlogRepository,
    private readonly revalidation: RevalidationNotifier,
    private readonly blogIndexer: BlogIndexer,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(BlogService.name);
  }

  // ─── posts: public ──────────────────────────────────────────────────────────

  /**
   * List PUBLISHED posts (public storefront) with category/search/pagination.
   *
   * A free-text query goes to the search index first (TASK-417) so the hub and
   * the header dropdown get the same typo tolerance and UA↔EN synonyms the
   * product search has had since TASK-200 — «павербнак» finds the power-bank
   * guide. The index answers with ids only; the rows are re-read through the
   * PUBLISHED-gated repository call and re-ordered into the engine's ranking. A
   * `null` answer (no engine, a failed request, or zero hits over a possibly
   * stale index) falls through to the Prisma `contains` scan, exactly as the
   * product path does.
   *
   * `includeUnlisted` defaults to FALSE here — the safe side for the callers that
   * are lists (the `/blog` grid, the header search suggestions, related posts).
   * `sitemap.xml` is the only caller that flips it, and it has to say so out loud
   * (see `FindAllPostsParams`).
   */
  async findAll(query: BlogPostListQueryDto): Promise<Paginated<BlogPostEntity>> {
    const params: FindAllPostsParams = {
      page: query.page ?? 1,
      limit: query.limit ?? 9,
      category: query.category,
      q: query.q,
      includeUnlisted: query.includeUnlisted ?? false,
    };

    const indexed = await this.findAllFromIndex(params);
    if (indexed) return indexed;

    const { posts, total } = await this.blogRepository.findAll(params);

    return {
      items: posts.map((post) => BlogPostEntity.fromPrisma(post)),
      meta: this.buildMeta(total, params.page, params.limit),
    };
  }

  /**
   * Resolve one page of a free-text blog query through the search index, or
   * `null` when the index cannot (or should not) answer it — no query, no
   * engine, or no hits.
   */
  private async findAllFromIndex(
    params: FindAllPostsParams,
  ): Promise<Paginated<BlogPostEntity> | null> {
    const q = params.q?.trim();
    if (!q) return null;

    // Belt-and-braces: the port's contract is to ANSWER `null` rather than
    // throw, but the public hub must not be able to 500 on a search engine, so
    // a throwing implementation is treated as "no answer" too.
    const hits = await this.blogIndexer
      .search({
        q,
        categorySlug: params.category,
        page: params.page,
        limit: params.limit,
        includeUnlisted: params.includeUnlisted,
      })
      .catch((err: unknown) => {
        this.logger.warn({ err }, 'Blog index query failed; falling back to Postgres');
        return null;
      });
    if (!hits || hits.total === 0) return null;

    // The engine matched posts but none sit on this page — it is past the end
    // (TASK-537). Answer that with the engine's exact total rather than falling
    // back: Postgres would put a different set and total under the same URL.
    if (hits.ids.length === 0) {
      return { items: [], meta: this.buildMeta(hits.total, params.page, params.limit) };
    }

    // The flag is enforced on the re-read as well as in the engine (TASK-537):
    // a document indexed before `listed` joined it, or one whose listing changed
    // while the engine was unreachable, must still not put an unlisted post back
    // on the hub and in the header suggestions.
    const posts = await this.blogRepository.findPublishedByIds(hits.ids, params.includeUnlisted);
    const byId = new Map(posts.map((post) => [post.id, post]));
    const items = hits.ids
      .map((id) => byId.get(id))
      .filter((post): post is NonNullable<typeof post> => post != null)
      .map((post) => BlogPostEntity.fromPrisma(post));

    // Nothing survived the PUBLISHED re-read — the index is stale enough that
    // answering "no articles" would be a lie. Let Postgres have the query.
    if (items.length === 0) return null;

    return { items, meta: this.buildMeta(hits.total, params.page, params.limit) };
  }

  /**
   * Article suggestions for the storefront search autocomplete (TASK-543).
   *
   * Same resolution order as {@link findAll}'s free-text path — search index
   * first (typos, UA↔EN synonyms), PUBLISHED + listed re-read, Postgres
   * `contains` scan when the engine cannot answer or nothing survives — but it
   * reads only `id`/`slug`/`title`/`coverImageUrl`. The popup used to call the
   * full list endpoint and throw away the article bodies it had just
   * downloaded, five at a time, on every debounced keystroke.
   *
   * Always the LISTED set (TASK-436): suggestions are a list surface. A blank
   * query answers `[]` without touching either store.
   */
  async suggest(
    q: string,
    limit: number = BLOG_SUGGEST_DEFAULT_LIMIT,
  ): Promise<BlogPostSuggestionEntity[]> {
    const query = q.trim();
    if (!query) return [];

    const hits = await this.blogIndexer
      .search({ q: query, page: 1, limit, includeUnlisted: false })
      .catch((err: unknown) => {
        this.logger.warn({ err }, 'Blog suggest index query failed; falling back to Postgres');
        return null;
      });

    if (hits && hits.ids.length > 0) {
      const rows = await this.blogRepository.findPublishedSuggestionsByIds(hits.ids);
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ranked = hits.ids
        .map((id) => byId.get(id))
        .filter((row): row is NonNullable<typeof row> => row != null)
        .map((row) => BlogPostSuggestionEntity.fromRow(row));
      // Nothing survived the re-read: the index is stale, so "no articles"
      // would be a lie. Let Postgres have the query, as findAll does.
      if (ranked.length > 0) return ranked;
    }

    const rows = await this.blogRepository.findPublishedSuggestions(query, limit);
    return rows.map((row) => BlogPostSuggestionEntity.fromRow(row));
  }

  /** Get a single PUBLISHED post by slug (public). 404 when missing / unpublished. */
  async findPublishedBySlug(slug: string): Promise<BlogPostEntity> {
    const post = await this.blogRepository.findPublishedBySlug(slug);
    if (!post) {
      throw new NotFoundException('Blog post not found');
    }
    return BlogPostEntity.fromPrisma(post);
  }

  /**
   * The post a signed preview opens (TASK-668): post `postId` in ANY status, but only
   * when it really lives at this slug. Null otherwise — the caller then serves the
   * ordinary published-only read.
   */
  async findPreviewBySlug(slug: string, postId: string): Promise<BlogPostEntity | null> {
    const post = await this.blogRepository.findById(postId);
    if (!post || post.slug !== slug) {
      return null;
    }
    return BlogPostEntity.fromPrisma(post);
  }

  // ─── posts: admin ───────────────────────────────────────────────────────────

  /** List all posts (any status) with an optional status filter (admin). */
  async findAllAdmin(query: AdminBlogPostListQueryDto): Promise<Paginated<BlogPostEntity>> {
    const params: FindAllAdminPostsParams = {
      page: query.page ?? 1,
      limit: query.limit ?? 9,
      category: query.category,
      q: query.q,
      status: query.status,
    };

    const { posts, total } = await this.blogRepository.findAllAdmin(params);

    return {
      items: posts.map((post) => BlogPostEntity.fromPrisma(post)),
      meta: this.buildMeta(total, params.page, params.limit),
    };
  }

  /** Get a post by ID (admin). 404 when not found. */
  async findByIdAdmin(id: string): Promise<BlogPostEntity> {
    const post = await this.blogRepository.findById(id);
    if (!post) {
      throw new NotFoundException('Blog post not found');
    }
    return BlogPostEntity.fromPrisma(post);
  }

  /**
   * Create a post (admin). Auto-generates the slug from the title when omitted,
   * validates the category exists, sanitizes the HTML body, and resolves publish
   * state. Revalidates the storefront when the new post is published.
   */
  async create(dto: CreateBlogPostDto): Promise<BlogPostEntity> {
    const slug = dto.slug ?? generateSlug(dto.title);

    const existing = await this.blogRepository.findBySlugAny(slug);
    if (existing) {
      throw new ConflictException(slugTaken(BLOG_POST_SLUG_CONFLICT));
    }

    await this.ensureCategoryExists(dto.categoryId);

    const publishState = resolvePublishState(
      {
        status: dto.status ?? PublishStatus.DRAFT,
        scheduledAt: this.parseScheduledAt(dto.scheduledAt),
      },
      new Date(),
    );

    const input: CreateBlogPostInput = {
      slug,
      title: dto.title,
      excerpt: dto.excerpt,
      content: sanitizeRichText(dto.content),
      categoryId: dto.categoryId,
      authorName: dto.authorName,
      coverImageUrl: dto.coverImageUrl,
      coverBlurDataUrl: dto.coverBlurDataUrl,
      readingMinutes: dto.readingMinutes,
      featured: dto.featured,
      listed: dto.listed,
      metaTitle: dto.metaTitle,
      metaDescription: dto.metaDescription,
      keywords: dto.keywords,
      ogImage: dto.ogImage,
      status: publishState.status,
      publishedAt: publishState.publishedAt,
      scheduledAt: publishState.scheduledAt,
    };

    try {
      const post = await this.blogRepository.create(input);
      const entity = BlogPostEntity.fromPrisma(post);
      await this.syncSearchIndex(entity);
      if (entity.status === PublishStatus.PUBLISHED) {
        await this.notifyRevalidationForSlug(entity.slug);
      }
      return entity;
    } catch (error) {
      this.rethrowUniqueConflict(error, BLOG_POST_SLUG_CONFLICT);
    }
  }

  /**
   * Update a post (admin). Guards slug uniqueness on change, validates the
   * category when moved, sanitizes content when present, resolves publish state
   * when `status` is sent, and revalidates whenever public visibility could
   * change (published now, was published before, or a published post's content
   * changed). 409 STALE_WRITE when `expectedUpdatedAt` — the `updatedAt` the form
   * loaded — is no longer the post's (TASK-2537); nothing is written then.
   */
  async update(
    id: string,
    dto: Omit<UpdateBlogPostDto, 'expectedUpdatedAt'>,
    expectedUpdatedAt: string,
  ): Promise<BlogPostEntity> {
    const post = await this.blogRepository.findById(id);
    if (!post) {
      throw new NotFoundException('Blog post not found');
    }

    if (dto.slug !== undefined && dto.slug !== post.slug) {
      const existing = await this.blogRepository.findBySlugAny(dto.slug);
      if (existing && existing.id !== id) {
        throw new ConflictException(slugTaken(BLOG_POST_SLUG_CONFLICT));
      }
    }

    if (dto.categoryId !== undefined && dto.categoryId !== post.categoryId) {
      await this.ensureCategoryExists(dto.categoryId);
    }

    const wasPublished = post.status === PublishStatus.PUBLISHED;

    // Record a 301 redirect only when the post was publicly visible BEFORE
    // this write and the slug is actually changing (plan 147 §Design
    // Decision 3) — a draft's URL was never reachable, so no redirect.
    const isSlugRename = dto.slug !== undefined && dto.slug !== post.slug;
    const slugRename =
      wasPublished && isSlugRename && dto.slug !== undefined
        ? { oldSlug: post.slug, newSlug: dto.slug }
        : undefined;

    const input: UpdateBlogPostInput = {
      slug: dto.slug,
      title: dto.title,
      excerpt: dto.excerpt,
      // Only sanitize when content is actually being written; leave `undefined`
      // untouched so a partial update never blanks the stored body.
      content: dto.content !== undefined ? sanitizeRichText(dto.content) : undefined,
      categoryId: dto.categoryId,
      authorName: dto.authorName,
      coverImageUrl: dto.coverImageUrl,
      coverBlurDataUrl: dto.coverBlurDataUrl,
      readingMinutes: dto.readingMinutes,
      featured: dto.featured,
      listed: dto.listed,
      metaTitle: dto.metaTitle,
      metaDescription: dto.metaDescription,
      keywords: dto.keywords,
      ogImage: dto.ogImage,
    };

    if (dto.status !== undefined) {
      const resolved = resolvePublishState(
        { status: dto.status, scheduledAt: this.parseScheduledAt(dto.scheduledAt) },
        new Date(),
      );
      input.status = resolved.status;
      input.scheduledAt = resolved.scheduledAt;
      // Preserve the ORIGINAL publish time when the post was already live and
      // stays live — re-saving a published post must not reset publishedAt.
      input.publishedAt =
        resolved.status === PublishStatus.PUBLISHED && wasPublished && post.publishedAt
          ? post.publishedAt
          : resolved.publishedAt;
    }

    try {
      const updated = await this.blogRepository.edit(id, input, expectedUpdatedAt, slugRename);
      const entity = BlogPostEntity.fromPrisma(updated);
      await this.syncSearchIndex(entity);
      // Revalidate whenever public visibility could have changed. If the slug was
      // renamed, purge the old slug too so its stale route is dropped.
      if (wasPublished || entity.status === PublishStatus.PUBLISHED) {
        const slugs = isSlugRename ? [post.slug, entity.slug] : [entity.slug];
        await this.notifyRevalidationForSlugs(slugs);
      }
      return entity;
    } catch (error) {
      this.rethrowUniqueConflict(error, BLOG_POST_SLUG_CONFLICT);
    }
  }

  /**
   * Publish a post (status = PUBLISHED). 409 STALE_WRITE when `expectedUpdatedAt` — the
   * list row's `updatedAt` — is no longer current (TASK-2673); the guard also keeps the
   * `publishedAt` decided here true to the row it was read from.
   */
  async publish(id: string, expectedUpdatedAt: string): Promise<BlogPostEntity> {
    const post = await this.ensurePostExists(id);
    const publishedAt = post.status === PublishStatus.PUBLISHED ? post.publishedAt : new Date();
    const updated = await this.blogRepository.setPublishState(
      id,
      {
        status: PublishStatus.PUBLISHED,
        publishedAt: publishedAt ?? new Date(),
        scheduledAt: null,
      },
      expectedUpdatedAt,
    );
    const entity = BlogPostEntity.fromPrisma(updated);
    await this.syncSearchIndex(entity);
    await this.notifyRevalidationForSlug(entity.slug);
    return entity;
  }

  /** Unpublish a post (status = DRAFT). 409 STALE_WRITE for a stale version (TASK-2673). */
  async unpublish(id: string, expectedUpdatedAt: string): Promise<BlogPostEntity> {
    await this.ensurePostExists(id);
    const updated = await this.blogRepository.setPublishState(
      id,
      { status: PublishStatus.DRAFT, publishedAt: null, scheduledAt: null },
      expectedUpdatedAt,
    );
    const entity = BlogPostEntity.fromPrisma(updated);
    await this.syncSearchIndex(entity);
    // Purge the now-stale published copy from the storefront cache.
    await this.notifyRevalidationForSlug(entity.slug);
    return entity;
  }

  /** Hard-delete a post (admin). Revalidates when the post was public. */
  async delete(id: string): Promise<void> {
    const post = await this.ensurePostExists(id);
    await this.blogRepository.delete(id);
    await this.syncSearchIndex({ id, status: PublishStatus.DRAFT });
    if (post.status === PublishStatus.PUBLISHED) {
      await this.notifyRevalidationForSlug(post.slug);
    }
  }

  // ─── categories ─────────────────────────────────────────────────────────────

  /**
   * List all categories — PUBLIC blog hub. Never paginated: the hub renders the
   * complete filter strip, so a page size here would amputate it.
   */
  async findAllCategories(): Promise<BlogCategoryEntity[]> {
    const categories = await this.blogRepository.findAllCategories();
    return categories.map((c) => BlogCategoryEntity.fromPrisma(c));
  }

  /**
   * List categories for the ADMIN panel with an optional name search and opt-in
   * pagination (TASK-357). Omitting `page`/`limit` returns the complete list —
   * the mode the drag-and-drop reorder UI requires.
   */
  async findAllCategoriesAdmin(
    query: AdminBlogCategoryListQueryDto = {},
  ): Promise<Paginated<BlogCategoryEntity>> {
    const params: FindAllAdminCategoriesParams = {
      page: query.page,
      limit: query.limit,
      search: query.search,
    };
    const { categories, total } = await this.blogRepository.findAllCategoriesAdmin(params);

    return {
      items: categories.map((c) => BlogCategoryEntity.fromPrisma(c)),
      meta: this.buildOptionalMeta(total, query.page, query.limit),
    };
  }

  async findCategoryById(id: string): Promise<BlogCategoryEntity> {
    const category = await this.blogRepository.findCategoryById(id);
    if (!category) {
      throw new NotFoundException('Blog category not found');
    }
    return BlogCategoryEntity.fromPrisma(category);
  }

  async createCategory(dto: CreateBlogCategoryDto): Promise<BlogCategoryEntity> {
    const slug = dto.slug ?? generateSlug(dto.name);
    const existing = await this.blogRepository.findCategoryBySlugAny(slug);
    if (existing) {
      throw new ConflictException(slugTaken(BLOG_CATEGORY_SLUG_CONFLICT));
    }

    try {
      const category = await this.blogRepository.createCategory({
        slug,
        name: dto.name,
      });
      return BlogCategoryEntity.fromPrisma(category);
    } catch (error) {
      this.rethrowUniqueConflict(error, BLOG_CATEGORY_SLUG_CONFLICT);
    }
  }

  /**
   * Rename / re-slug a category (admin). 409 STALE_WRITE when `expectedUpdatedAt` — the
   * `updatedAt` its row loaded — is no longer the category's (TASK-2537).
   */
  async updateCategory(
    id: string,
    dto: Omit<UpdateBlogCategoryDto, 'expectedUpdatedAt'>,
    expectedUpdatedAt: string,
  ): Promise<BlogCategoryEntity> {
    const category = await this.blogRepository.findCategoryById(id);
    if (!category) {
      throw new NotFoundException('Blog category not found');
    }

    if (dto.slug !== undefined && dto.slug !== category.slug) {
      const existing = await this.blogRepository.findCategoryBySlugAny(dto.slug);
      if (existing && existing.id !== id) {
        throw new ConflictException(slugTaken(BLOG_CATEGORY_SLUG_CONFLICT));
      }
    }

    try {
      const updated = await this.blogRepository.updateCategory(
        id,
        { slug: dto.slug, name: dto.name },
        expectedUpdatedAt,
      );
      // A renamed/re-slugged category changes what the blog hub renders.
      await this.revalidation.revalidate(this.collectionRevalidateTarget());
      return BlogCategoryEntity.fromPrisma(updated);
    } catch (error) {
      this.rethrowUniqueConflict(error, BLOG_CATEGORY_SLUG_CONFLICT);
    }
  }

  /**
   * Reorder the (single, global) blog-category list (admin, TASK-295) and return the
   * refreshed list, so the panel resyncs in one round-trip — exactly as the category tree's
   * reorder does.
   *
   * The category order is what the blog hub renders its filter strip from, so the
   * collection target (`tags: ['blog']`) is purged after the write — the same target
   * `updateCategory` / `deleteCategory` already use.
   */
  async reorderCategories(
    dto: ReorderBlogCategoriesDto,
    actorId?: string,
  ): Promise<Paginated<BlogCategoryEntity>> {
    let categories;
    try {
      categories = await this.blogRepository.reorderCategories(dto.orderedIds, dto.expectedIds);
    } catch (error) {
      throw reorderErrorToHttp(error);
    }

    await this.revalidation.revalidate(this.collectionRevalidateTarget());

    this.logger.info(
      { event: 'blog-category.reorder', orderedIds: dto.orderedIds, actorId },
      'Blog categories reordered',
    );

    // The reorder always answers with the COMPLETE list, so its `meta` is the unpaginated
    // one. Shape parity with `findAllCategoriesAdmin` is load-bearing: the admin panel
    // writes this response straight into the list query's cache (`useReorderLifecycle` →
    // `setQueryData`), and a response missing `meta` would blank the row counter the
    // moment someone drags a row.
    return {
      items: categories.map((category) => BlogCategoryEntity.fromPrisma(category)),
      meta: this.buildOptionalMeta(categories.length),
    };
  }

  async deleteCategory(id: string): Promise<void> {
    const category = await this.blogRepository.findCategoryById(id);
    if (!category) {
      throw new NotFoundException('Blog category not found');
    }
    const inUse = await this.blogRepository.countPostsInCategory(id);
    if (inUse > 0) {
      throw new ConflictException('Category has posts and cannot be deleted');
    }
    await this.blogRepository.deleteCategory(id);
    await this.revalidation.revalidate(this.collectionRevalidateTarget());
  }

  // ─── helpers ──────────────────────────────────────────────────────────────

  /**
   * Keep the `blog_posts` index in step with a post mutation (TASK-417) —
   * exactly the shape `ProductService.syncSearchIndex` has for products.
   * PUBLISHED posts are (re)indexed, everything else (draft, scheduled, deleted)
   * is removed, so unpublishing an article takes it out of search without a
   * separate call.
   *
   * **Best-effort**: any failure is swallowed here so a down or unconfigured
   * search engine can never block or fail the blog write. The `BlogIndexer`
   * implementation also logs and degrades on its own; this catch is the
   * belt-and-braces guard the spec asserts.
   */
  private async syncSearchIndex(post: { id: string; status: PublishStatus }): Promise<void> {
    try {
      if (post.status === PublishStatus.PUBLISHED) {
        await this.blogIndexer.index(post.id);
      } else {
        await this.blogIndexer.remove(post.id);
      }
    } catch {
      // Swallowed: indexing is never allowed to affect the blog write.
    }
  }

  private async ensurePostExists(id: string) {
    const post = await this.blogRepository.findById(id);
    if (!post) {
      throw new NotFoundException('Blog post not found');
    }
    return post;
  }

  private async ensureCategoryExists(categoryId: string): Promise<void> {
    const category = await this.blogRepository.findCategoryById(categoryId);
    if (!category) {
      throw new BadRequestException('Category does not exist');
    }
  }

  private buildMeta(total: number, page: number, limit: number): PaginationMeta {
    return { total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  /**
   * Metadata for a list whose pagination is OPT-IN (TASK-357). With no `limit` the
   * whole list came back in one response, so it is reported as a single page of size
   * `total` rather than inventing a page size the caller never asked for. An EMPTY
   * unpaginated list makes that size 0, so `totalPages` is short-circuited instead of
   * dividing by zero.
   */
  private buildOptionalMeta(total: number, page?: number, limit?: number): PaginationMeta {
    const effectiveLimit = limit ?? total;

    return {
      total,
      page: page ?? 1,
      limit: effectiveLimit,
      totalPages: effectiveLimit === 0 ? 0 : Math.ceil(total / effectiveLimit),
    };
  }

  private parseScheduledAt(value?: string | null): Date | null {
    return value ? new Date(value) : null;
  }

  /** Model-wide revalidation target (hub only). */
  private collectionRevalidateTarget(): RevalidateTarget {
    return { tags: ['blog'], paths: ['/blog'] };
  }

  /** Revalidation target for one post (hub + the post's own route). */
  private revalidateTargetForSlug(slug: string): RevalidateTarget {
    return { tags: ['blog', `blog:${slug}`], paths: ['/blog', `/blog/${slug}`] };
  }

  private async notifyRevalidationForSlug(slug: string): Promise<void> {
    await this.revalidation.revalidate(this.revalidateTargetForSlug(slug));
  }

  private async notifyRevalidationForSlugs(slugs: string[]): Promise<void> {
    const tags = new Set<string>(['blog']);
    const paths = new Set<string>(['/blog']);
    for (const slug of slugs) {
      tags.add(`blog:${slug}`);
      paths.add(`/blog/${slug}`);
    }
    await this.revalidation.revalidate({ tags: [...tags], paths: [...paths] });
  }

  private rethrowUniqueConflict(error: unknown, code: BlogSlugConflictCode): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ConflictException(slugTaken(code));
    }
    throw error;
  }
}
