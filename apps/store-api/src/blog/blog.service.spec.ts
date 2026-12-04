import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { Prisma, PublishStatus } from '@prisma/client';
import { PinoLogger } from 'nestjs-pino';
import { ReorderNotFoundError } from '../common/reorder';
import { BlogRepository } from './blog.repository';
import { BlogService } from './blog.service';
import { BlogPostEntity, BlogCategoryEntity, BlogPostSuggestionEntity } from './entities';
import { RevalidationNotifier } from '../publishing';
import { BlogIndexer } from '../search/blog-indexer';

/** TASK-2537: every admin edit echoes the `updatedAt` its form loaded. */
const LOADED_AT = '2026-01-01T00:00:00.000Z';

const category = { id: 'cat-1', slug: 'compare', name: 'Порівняння' };

const mockPost = {
  id: 'post-1',
  slug: 'iphone16-vs-15',
  title: 'iPhone 16 проти iPhone 15',
  excerpt: 'Розбір камер і автономності.',
  content: '<p>Hello</p>',
  coverImageUrl: null,
  coverBlurDataUrl: null,
  authorName: 'Олег Пилипенко',
  readingMinutes: 8,
  featured: true,
  categoryId: 'cat-1',
  status: PublishStatus.PUBLISHED,
  publishedAt: new Date('2026-06-28T00:00:00.000Z'),
  scheduledAt: null,
  createdAt: new Date('2026-06-28T00:00:00.000Z'),
  updatedAt: new Date('2026-06-28T00:00:00.000Z'),
  category,
};

const draftPost = {
  ...mockPost,
  id: 'post-2',
  slug: 'draft-post',
  status: PublishStatus.DRAFT,
  publishedAt: null,
  featured: false,
};

const repositoryMock = {
  findAll: jest.fn(),
  findPublishedBySlug: jest.fn(),
  findAllAdmin: jest.fn(),
  findById: jest.fn(),
  findBySlugAny: jest.fn(),
  create: jest.fn(),
  setPublishState: jest.fn(),
  edit: jest.fn(),
  delete: jest.fn(),
  findAllCategories: jest.fn(),
  findAllCategoriesAdmin: jest.fn(),
  findCategoryById: jest.fn(),
  findCategoryBySlugAny: jest.fn(),
  createCategory: jest.fn(),
  updateCategory: jest.fn(),
  deleteCategory: jest.fn(),
  countPostsInCategory: jest.fn(),
  reorderCategories: jest.fn(),
  findPublishedByIds: jest.fn(),
  findPublishedSuggestionsByIds: jest.fn(),
  findPublishedSuggestions: jest.fn(),
};

const revalidationMock = { revalidate: jest.fn() };

/**
 * The search seam (TASK-417). `search` answers `null` by default — "the engine
 * cannot tell you" — so every pre-existing test keeps taking the Postgres path.
 */
const indexerMock = {
  index: jest.fn(),
  remove: jest.fn(),
  search: jest.fn(),
};

const pinoLoggerMock = {
  setContext: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};

describe('BlogService', () => {
  let service: BlogService;

  beforeEach(async () => {
    jest.clearAllMocks();
    revalidationMock.revalidate.mockResolvedValue(undefined);
    indexerMock.index.mockResolvedValue(undefined);
    indexerMock.remove.mockResolvedValue(undefined);
    indexerMock.search.mockResolvedValue(null);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BlogService,
        { provide: BlogRepository, useValue: repositoryMock },
        { provide: RevalidationNotifier, useValue: revalidationMock },
        { provide: BlogIndexer, useValue: indexerMock },
        { provide: PinoLogger, useValue: pinoLoggerMock },
      ],
    }).compile();

    service = module.get<BlogService>(BlogService);
  });

  describe('findAll (public)', () => {
    it('returns published posts with pagination meta and forwards filters', async () => {
      repositoryMock.findAll.mockResolvedValue({ posts: [mockPost], total: 1 });

      const result = await service.findAll({ page: 1, limit: 9, category: 'compare', q: 'iphone' });

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toBeInstanceOf(BlogPostEntity);
      expect(result.items[0].category.slug).toBe('compare');
      expect(result.meta).toEqual({ total: 1, page: 1, limit: 9, totalPages: 1 });
      expect(repositoryMock.findAll).toHaveBeenCalledWith({
        page: 1,
        limit: 9,
        category: 'compare',
        q: 'iphone',
        includeUnlisted: false,
      });
    });

    // TASK-436 — the two halves of the `listed` invariant, asserted at the seam
    // where they are decided. A list surface sends no flag and must get the
    // filtered read; sitemap.xml asks for everything and must get it.
    it('hides unlisted posts unless the caller asks for them', async () => {
      repositoryMock.findAll.mockResolvedValue({ posts: [mockPost], total: 1 });

      await service.findAll({ page: 1, limit: 9 });

      expect(repositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ includeUnlisted: false }),
      );
    });

    it('passes the sitemap opt-in through, so unlisted posts stay indexable', async () => {
      repositoryMock.findAll.mockResolvedValue({ posts: [mockPost], total: 1 });

      await service.findAll({ page: 1, limit: 9, includeUnlisted: true });

      expect(repositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ includeUnlisted: true }),
      );
    });
  });

  describe('findAll through the search index (TASK-417)', () => {
    const secondPost = { ...mockPost, id: 'post-3', slug: 'best-powerbanks', title: 'Павербанки' };

    it('answers a free-text query from the index, in the engine ranking', async () => {
      indexerMock.search.mockResolvedValue({ ids: ['post-3', 'post-1'], total: 2 });
      // Prisma returns rows in its own order — the service re-applies the ranking.
      repositoryMock.findPublishedByIds.mockResolvedValue([mockPost, secondPost]);

      const result = await service.findAll({ page: 1, limit: 9, q: 'павербнак' });

      expect(indexerMock.search).toHaveBeenCalledWith({
        q: 'павербнак',
        categorySlug: undefined,
        page: 1,
        limit: 9,
        includeUnlisted: false,
      });
      expect(result.items.map((p) => p.id)).toEqual(['post-3', 'post-1']);
      expect(result.meta).toEqual({ total: 2, page: 1, limit: 9, totalPages: 1 });
      expect(repositoryMock.findAll).not.toHaveBeenCalled();
    });

    it('passes the category chip through to the index as a filter', async () => {
      indexerMock.search.mockResolvedValue({ ids: ['post-1'], total: 1 });
      repositoryMock.findPublishedByIds.mockResolvedValue([mockPost]);

      await service.findAll({ page: 2, limit: 9, category: 'compare', q: 'iphone' });

      expect(indexerMock.search).toHaveBeenCalledWith({
        q: 'iphone',
        categorySlug: 'compare',
        page: 2,
        limit: 9,
        includeUnlisted: false,
      });
    });

    it('answers a page past the end from the index with its exact total (TASK-537)', async () => {
      // The engine matched 12 articles; page 5 of 9-per-page is simply empty.
      // Falling back to Postgres here swapped the result set and the total under
      // the same URL — and the hub's page list with them.
      indexerMock.search.mockResolvedValue({ ids: [], total: 12 });

      const result = await service.findAll({ page: 5, limit: 9, q: 'iphone' });

      expect(repositoryMock.findAll).not.toHaveBeenCalled();
      expect(repositoryMock.findPublishedByIds).not.toHaveBeenCalled();
      expect(result.items).toEqual([]);
      expect(result.meta).toEqual({ total: 12, page: 5, limit: 9, totalPages: 2 });
    });

    it('never consults the index without a query', async () => {
      repositoryMock.findAll.mockResolvedValue({ posts: [mockPost], total: 1 });

      await service.findAll({ page: 1, limit: 9 });

      expect(indexerMock.search).not.toHaveBeenCalled();
      expect(repositoryMock.findAll).toHaveBeenCalled();
    });

    it('falls back to Postgres when the index cannot answer', async () => {
      indexerMock.search.mockResolvedValue(null);
      repositoryMock.findAll.mockResolvedValue({ posts: [mockPost], total: 1 });

      const result = await service.findAll({ page: 1, limit: 9, q: 'iphone' });

      expect(repositoryMock.findAll).toHaveBeenCalled();
      expect(result.items).toHaveLength(1);
    });

    it('falls back to Postgres when a throwing engine breaks the port contract', async () => {
      // The public hub must not be able to 500 on a search engine.
      indexerMock.search.mockRejectedValue(new Error('engine down'));
      repositoryMock.findAll.mockResolvedValue({ posts: [mockPost], total: 1 });

      const result = await service.findAll({ page: 1, limit: 9, q: 'iphone' });

      expect(result.items).toHaveLength(1);
    });

    it('falls back when the PUBLISHED re-read drops every hit (stale index)', async () => {
      // Answering "no articles" off a stale document would be a lie — and the
      // re-read is what keeps an unpublished post from surfacing at all.
      indexerMock.search.mockResolvedValue({ ids: ['post-2'], total: 1 });
      repositoryMock.findPublishedByIds.mockResolvedValue([]);
      repositoryMock.findAll.mockResolvedValue({ posts: [mockPost], total: 1 });

      const result = await service.findAll({ page: 1, limit: 9, q: 'draft' });

      expect(repositoryMock.findAll).toHaveBeenCalled();
      expect(result.items.map((p) => p.id)).toEqual(['post-1']);
    });

    // TASK-436 × TASK-417 — the two landed on separate branches, and the index
    // knows nothing about `listed`. Without the flag on the re-read, typing a
    // word from an unlisted post puts it straight back on /blog and in the
    // header suggestions — the surfaces the flag exists to keep it off.
    it('carries the listing gate into the re-read, so search cannot resurrect an unlisted post', async () => {
      indexerMock.search.mockResolvedValue({ ids: ['post-1'], total: 1 });
      repositoryMock.findPublishedByIds.mockResolvedValue([mockPost]);

      await service.findAll({ page: 1, limit: 9, q: 'trade-in' });

      expect(repositoryMock.findPublishedByIds).toHaveBeenCalledWith(['post-1'], false);
    });

    it('lets the sitemap keep its unlisted posts when it searches too', async () => {
      indexerMock.search.mockResolvedValue({ ids: ['post-1'], total: 1 });
      repositoryMock.findPublishedByIds.mockResolvedValue([mockPost]);

      await service.findAll({ page: 1, limit: 9, q: 'trade-in', includeUnlisted: true });

      expect(repositoryMock.findPublishedByIds).toHaveBeenCalledWith(['post-1'], true);
      // …and the engine is told too, so its exact total (TASK-537) counts the
      // same set the re-read keeps.
      expect(indexerMock.search).toHaveBeenCalledWith(
        expect.objectContaining({ includeUnlisted: true }),
      );
    });
  });

  describe('search index sync on mutations (TASK-417)', () => {
    it('indexes a post created as PUBLISHED and de-indexes one created as a draft', async () => {
      repositoryMock.findBySlugAny.mockResolvedValue(null);
      repositoryMock.findCategoryById.mockResolvedValue(category);
      repositoryMock.create.mockResolvedValue(mockPost);

      await service.create({
        title: mockPost.title,
        excerpt: mockPost.excerpt,
        content: mockPost.content,
        categoryId: 'cat-1',
        authorName: mockPost.authorName,
        status: PublishStatus.PUBLISHED,
      });
      expect(indexerMock.index).toHaveBeenCalledWith('post-1');

      jest.clearAllMocks();
      repositoryMock.findBySlugAny.mockResolvedValue(null);
      repositoryMock.findCategoryById.mockResolvedValue(category);
      repositoryMock.create.mockResolvedValue(draftPost);

      await service.create({
        title: draftPost.title,
        excerpt: draftPost.excerpt,
        content: draftPost.content,
        categoryId: 'cat-1',
        authorName: draftPost.authorName,
      });
      expect(indexerMock.remove).toHaveBeenCalledWith('post-2');
      expect(indexerMock.index).not.toHaveBeenCalled();
    });

    it('re-indexes on update, publish; de-indexes on unpublish and delete', async () => {
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.edit.mockResolvedValue(mockPost);
      await service.update('post-1', { title: 'Оновлено' }, LOADED_AT);
      expect(indexerMock.index).toHaveBeenCalledWith('post-1');

      jest.clearAllMocks();
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.setPublishState.mockResolvedValue(mockPost);
      await service.publish('post-1', LOADED_AT);
      expect(indexerMock.index).toHaveBeenCalledWith('post-1');

      jest.clearAllMocks();
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.setPublishState.mockResolvedValue({
        ...mockPost,
        status: PublishStatus.DRAFT,
      });
      await service.unpublish('post-1', LOADED_AT);
      expect(indexerMock.remove).toHaveBeenCalledWith('post-1');

      jest.clearAllMocks();
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.delete.mockResolvedValue(undefined);
      await service.delete('post-1');
      expect(indexerMock.remove).toHaveBeenCalledWith('post-1');
    });

    it('never lets an indexing failure fail the write', async () => {
      indexerMock.index.mockRejectedValue(new Error('engine down'));
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.setPublishState.mockResolvedValue(mockPost);

      await expect(service.publish('post-1', LOADED_AT)).resolves.toBeInstanceOf(BlogPostEntity);
    });
  });

  // TASK-543 — the header popup's light read: id/slug/title/cover, never the
  // article body, with the same index-first / Postgres-fallback order as findAll.
  describe('suggest (search autocomplete)', () => {
    const row = (id: string, slug: string) => ({
      id,
      slug,
      title: `Title ${id}`,
      coverImageUrl: null,
    });

    it('answers [] for a blank query without touching the index or Postgres', async () => {
      await expect(service.suggest('   ')).resolves.toEqual([]);

      expect(indexerMock.search).not.toHaveBeenCalled();
      expect(repositoryMock.findPublishedSuggestions).not.toHaveBeenCalled();
    });

    it('hydrates engine hits through the light re-read, in engine order', async () => {
      indexerMock.search.mockResolvedValue({ ids: ['post-3', 'post-1'], total: 2 });
      repositoryMock.findPublishedSuggestionsByIds.mockResolvedValue([
        row('post-1', 'a'),
        row('post-3', 'b'),
      ]);

      const result = await service.suggest(' павербнак ', 4);

      expect(indexerMock.search).toHaveBeenCalledWith({
        q: 'павербнак',
        page: 1,
        limit: 4,
        includeUnlisted: false,
      });
      expect(repositoryMock.findPublishedSuggestionsByIds).toHaveBeenCalledWith([
        'post-3',
        'post-1',
      ]);
      expect(result.map((s) => s.id)).toEqual(['post-3', 'post-1']);
      expect(result[0]).toBeInstanceOf(BlogPostSuggestionEntity);
      // The whole point: no body, no category, no author on the wire.
      expect(Object.keys(result[0]).sort()).toEqual(['coverImageUrl', 'id', 'slug', 'title']);
      expect(repositoryMock.findPublishedSuggestions).not.toHaveBeenCalled();
      // Never the heavy reads.
      expect(repositoryMock.findPublishedByIds).not.toHaveBeenCalled();
      expect(repositoryMock.findAll).not.toHaveBeenCalled();
    });

    it('falls back to Postgres when the engine cannot answer', async () => {
      indexerMock.search.mockResolvedValue(null);
      repositoryMock.findPublishedSuggestions.mockResolvedValue([row('post-1', 'a')]);

      const result = await service.suggest('чохол');

      expect(repositoryMock.findPublishedSuggestions).toHaveBeenCalledWith('чохол', 5);
      expect(result.map((s) => s.slug)).toEqual(['a']);
    });

    it('falls back to Postgres when the indexer throws', async () => {
      indexerMock.search.mockRejectedValue(new Error('meili down'));
      repositoryMock.findPublishedSuggestions.mockResolvedValue([row('post-1', 'a')]);

      const result = await service.suggest('чохол', 3);

      expect(repositoryMock.findPublishedSuggestions).toHaveBeenCalledWith('чохол', 3);
      expect(result).toHaveLength(1);
      expect(pinoLoggerMock.warn).toHaveBeenCalled();
    });

    it('falls back to Postgres when no engine hit survives the PUBLISHED re-read', async () => {
      indexerMock.search.mockResolvedValue({ ids: ['stale-post'], total: 1 });
      repositoryMock.findPublishedSuggestionsByIds.mockResolvedValue([]);
      repositoryMock.findPublishedSuggestions.mockResolvedValue([row('post-1', 'a')]);

      const result = await service.suggest('чохол');

      expect(repositoryMock.findPublishedSuggestions).toHaveBeenCalledWith('чохол', 5);
      expect(result.map((s) => s.id)).toEqual(['post-1']);
    });
  });

  describe('findPublishedBySlug (public gating)', () => {
    it('returns the post when published', async () => {
      repositoryMock.findPublishedBySlug.mockResolvedValue(mockPost);

      const result = await service.findPublishedBySlug('iphone16-vs-15');

      expect(result).toBeInstanceOf(BlogPostEntity);
      expect(result.slug).toBe('iphone16-vs-15');
    });

    it('throws NotFoundException when missing or unpublished (gate)', async () => {
      repositoryMock.findPublishedBySlug.mockResolvedValue(null);

      await expect(service.findPublishedBySlug('draft-post')).rejects.toThrow(NotFoundException);
    });
  });

  // TASK-668: the post a signed preview token opens.
  describe('findPreviewBySlug', () => {
    it('returns the post in ANY status when the token id lives at this slug', async () => {
      repositoryMock.findById.mockResolvedValue(draftPost);

      const result = await service.findPreviewBySlug('draft-post', 'post-2');

      expect(repositoryMock.findById).toHaveBeenCalledWith('post-2');
      expect(result).toBeInstanceOf(BlogPostEntity);
      expect(result?.status).toBe(PublishStatus.DRAFT);
      expect(repositoryMock.findPublishedBySlug).not.toHaveBeenCalled();
    });

    it('returns null for a token of a post at ANOTHER slug', async () => {
      repositoryMock.findById.mockResolvedValue(draftPost);

      await expect(service.findPreviewBySlug('iphone16-vs-15', 'post-2')).resolves.toBeNull();
    });

    it('returns null when the post no longer exists', async () => {
      repositoryMock.findById.mockResolvedValue(null);

      await expect(service.findPreviewBySlug('draft-post', 'gone')).resolves.toBeNull();
    });
  });

  describe('create', () => {
    it('auto-generates the slug, validates category, and sanitizes content', async () => {
      repositoryMock.findBySlugAny.mockResolvedValue(null);
      repositoryMock.findCategoryById.mockResolvedValue(category);
      repositoryMock.create.mockResolvedValue(draftPost);

      await service.create({
        title: 'iPhone 16 vs 15',
        excerpt: 'x',
        content: '<p>ok</p><script>alert(1)</script>',
        categoryId: 'cat-1',
        authorName: 'Олег',
      });

      expect(repositoryMock.findBySlugAny).toHaveBeenCalledWith('iphone-16-vs-15');
      const passed = repositoryMock.create.mock.calls[0][0] as { content: string };
      expect(passed.content).toContain('<p>ok</p>');
      expect(passed.content).not.toContain('script');
    });

    // TASK-437 — the article was the one content entity with no admin-editable
    // meta tags. The service maps the DTO field by field, so a new field that is
    // not listed there is silently dropped with no type error anywhere.
    it('passes the SEO overrides, tags and ogImage through to the repository', async () => {
      repositoryMock.findBySlugAny.mockResolvedValue(null);
      repositoryMock.findCategoryById.mockResolvedValue(category);
      repositoryMock.create.mockResolvedValue(draftPost);

      await service.create({
        title: 'iPhone 16 vs 15',
        excerpt: 'Картковий текст',
        content: '<p>ok</p>',
        categoryId: 'cat-1',
        authorName: 'Олег',
        metaTitle: 'iPhone 16 чи iPhone 15 у 2026',
        metaDescription: 'Інший текст — для видачі, не для картки.',
        keywords: ['iphone 16', 'порівняння'],
        ogImage: 'http://localhost:3001/uploads/content/iphone16-og.webp',
      });

      expect(repositoryMock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          metaTitle: 'iPhone 16 чи iPhone 15 у 2026',
          metaDescription: 'Інший текст — для видачі, не для картки.',
          keywords: ['iphone 16', 'порівняння'],
          ogImage: 'http://localhost:3001/uploads/content/iphone16-og.webp',
        }),
      );
    });

    it('rejects an unknown category with BadRequestException', async () => {
      repositoryMock.findBySlugAny.mockResolvedValue(null);
      repositoryMock.findCategoryById.mockResolvedValue(null);

      await expect(
        service.create({
          title: 'T',
          excerpt: 'x',
          content: '<p>x</p>',
          categoryId: 'missing',
          authorName: 'A',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(repositoryMock.create).not.toHaveBeenCalled();
    });

    it('defaults to DRAFT with no revalidation when status omitted', async () => {
      repositoryMock.findBySlugAny.mockResolvedValue(null);
      repositoryMock.findCategoryById.mockResolvedValue(category);
      repositoryMock.create.mockResolvedValue(draftPost);

      await service.create({
        title: 'Draft',
        excerpt: 'x',
        content: '<p>x</p>',
        categoryId: 'cat-1',
        authorName: 'A',
      });

      const passed = repositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        publishedAt: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.DRAFT);
      expect(passed.publishedAt).toBeNull();
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('stamps publishedAt and revalidates when created PUBLISHED', async () => {
      repositoryMock.findBySlugAny.mockResolvedValue(null);
      repositoryMock.findCategoryById.mockResolvedValue(category);
      repositoryMock.create.mockResolvedValue(mockPost);

      await service.create({
        title: 'iPhone 16 проти iPhone 15',
        excerpt: 'x',
        content: '<p>x</p>',
        categoryId: 'cat-1',
        authorName: 'A',
        status: PublishStatus.PUBLISHED,
      });

      const passed = repositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        publishedAt: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.PUBLISHED);
      expect(passed.publishedAt).toBeInstanceOf(Date);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith(
        expect.objectContaining({ tags: ['blog', 'blog:iphone16-vs-15'] }),
      );
    });

    it('keeps a future SCHEDULED post queued (no revalidation)', async () => {
      repositoryMock.findBySlugAny.mockResolvedValue(null);
      repositoryMock.findCategoryById.mockResolvedValue(category);
      repositoryMock.create.mockResolvedValue(draftPost);
      const future = new Date(Date.now() + 86_400_000).toISOString();

      await service.create({
        title: 'Scheduled',
        excerpt: 'x',
        content: '<p>x</p>',
        categoryId: 'cat-1',
        authorName: 'A',
        status: PublishStatus.SCHEDULED,
        scheduledAt: future,
      });

      const passed = repositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        scheduledAt: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.SCHEDULED);
      expect(passed.scheduledAt).toBeInstanceOf(Date);
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('throws ConflictException when the slug already exists', async () => {
      repositoryMock.findBySlugAny.mockResolvedValue(mockPost);

      await expect(
        service.create({
          title: 'iPhone 16 проти iPhone 15',
          excerpt: 'x',
          content: '<p>x</p>',
          categoryId: 'cat-1',
          authorName: 'A',
        }),
      ).rejects.toThrow(ConflictException);
      // TASK-1984: the code the admin form puts under the slug field.
      await expect(
        service.create({
          title: 'iPhone 16 проти iPhone 15',
          excerpt: 'x',
          content: '<p>x</p>',
          categoryId: 'cat-1',
          authorName: 'A',
        }),
      ).rejects.toMatchObject({
        response: { error: 'BLOG_POST_SLUG_CONFLICT', message: 'Slug is already taken' },
      });
    });
  });

  describe('update', () => {
    it('throws NotFoundException when the post is missing', async () => {
      repositoryMock.findById.mockResolvedValue(null);
      await expect(service.update('missing', { title: 'x' }, LOADED_AT)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('sanitizes content on update and revalidates a published post', async () => {
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.edit.mockResolvedValue(mockPost);

      await service.update(
        'post-1',
        { content: '<p>keep</p><img src="x" onerror="hack()" />' },
        LOADED_AT,
      );

      const passed = repositoryMock.edit.mock.calls[0][1] as { content: string };
      expect(passed.content).toContain('<p>keep</p>');
      expect(passed.content).not.toContain('onerror');
      expect(revalidationMock.revalidate).toHaveBeenCalledWith(
        expect.objectContaining({ tags: ['blog', 'blog:iphone16-vs-15'] }),
      );
    });

    it('leaves content undefined when not provided (no blanking)', async () => {
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.edit.mockResolvedValue(mockPost);

      await service.update('post-1', { title: 'Renamed' }, LOADED_AT);

      const passed = repositoryMock.edit.mock.calls[0][1] as { content?: string };
      expect(passed.content).toBeUndefined();
    });

    // TASK-437 — clearing an override is a null, not an omission: `undefined`
    // means "leave it alone", so a form that dropped its blank field could never
    // take a wrong meta title back off a live article.
    it('forwards an explicit null so an override can be cleared', async () => {
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.edit.mockResolvedValue(mockPost);

      await service.update('post-1', { metaTitle: null, ogImage: null, keywords: [] }, LOADED_AT);

      const passed = repositoryMock.edit.mock.calls[0][1] as {
        metaTitle: string | null;
        ogImage: string | null;
        keywords: string[];
      };
      expect(passed.metaTitle).toBeNull();
      expect(passed.ogImage).toBeNull();
      expect(passed.keywords).toEqual([]);
    });

    it('validates a moved category', async () => {
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.findCategoryById.mockResolvedValue(null);

      await expect(service.update('post-1', { categoryId: 'nope' }, LOADED_AT)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('preserves the original publishedAt when re-saving an already-PUBLISHED post', async () => {
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.edit.mockResolvedValue(mockPost);

      await service.update('post-1', { status: PublishStatus.PUBLISHED }, LOADED_AT);

      const passed = repositoryMock.edit.mock.calls[0][1] as { publishedAt?: Date | null };
      expect(passed.publishedAt).toEqual(mockPost.publishedAt);
    });

    it('purges both old and new slug when a published post is renamed', async () => {
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.findBySlugAny.mockResolvedValue(null);
      repositoryMock.edit.mockResolvedValue({ ...mockPost, slug: 'new-slug' });

      await service.update('post-1', { slug: 'new-slug' }, LOADED_AT);

      const target = revalidationMock.revalidate.mock.calls[0][0] as { tags: string[] };
      expect(target.tags).toEqual(expect.arrayContaining(['blog:iphone16-vs-15', 'blog:new-slug']));
    });

    it('records a slug redirect when renaming a PUBLISHED post', async () => {
      repositoryMock.findById.mockResolvedValue(mockPost); // PUBLISHED
      repositoryMock.findBySlugAny.mockResolvedValue(null);
      repositoryMock.edit.mockResolvedValue({ ...mockPost, slug: 'new-slug' });

      await service.update('post-1', { slug: 'new-slug' }, LOADED_AT);

      expect(repositoryMock.edit).toHaveBeenCalledWith(
        'post-1',
        expect.objectContaining({ slug: 'new-slug' }),
        LOADED_AT,
        { oldSlug: 'iphone16-vs-15', newSlug: 'new-slug' },
      );
    });

    it('does NOT record a redirect when renaming a DRAFT post', async () => {
      repositoryMock.findById.mockResolvedValue(draftPost); // DRAFT
      repositoryMock.findBySlugAny.mockResolvedValue(null);
      repositoryMock.edit.mockResolvedValue({ ...draftPost, slug: 'new-slug' });

      await service.update('post-2', { slug: 'new-slug' }, LOADED_AT);

      expect(repositoryMock.edit).toHaveBeenCalledWith(
        'post-2',
        expect.objectContaining({ slug: 'new-slug' }),
        LOADED_AT,
        undefined,
      );
    });

    it('does NOT record a redirect when updating a published post without changing the slug', async () => {
      repositoryMock.findById.mockResolvedValue(mockPost); // PUBLISHED
      repositoryMock.edit.mockResolvedValue({ ...mockPost, title: 'Renamed' });

      await service.update('post-1', { title: 'Renamed' }, LOADED_AT);

      expect(repositoryMock.edit).toHaveBeenCalledWith(
        'post-1',
        expect.objectContaining({ title: 'Renamed' }),
        LOADED_AT,
        undefined,
      );
    });
  });

  describe('publish / unpublish', () => {
    it('publish sets PUBLISHED and revalidates', async () => {
      repositoryMock.findById.mockResolvedValue(draftPost);
      repositoryMock.setPublishState.mockResolvedValue({
        ...draftPost,
        status: PublishStatus.PUBLISHED,
      });

      const result = await service.publish('post-2', LOADED_AT);

      expect(repositoryMock.setPublishState).toHaveBeenCalledWith(
        'post-2',
        expect.objectContaining({ status: PublishStatus.PUBLISHED, scheduledAt: null }),
        LOADED_AT,
      );
      expect(result.status).toBe(PublishStatus.PUBLISHED);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith(
        expect.objectContaining({ tags: ['blog', 'blog:draft-post'] }),
      );
    });

    it('unpublish sets DRAFT and revalidates', async () => {
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.setPublishState.mockResolvedValue({
        ...mockPost,
        status: PublishStatus.DRAFT,
      });

      const result = await service.unpublish('post-1', LOADED_AT);

      expect(repositoryMock.setPublishState).toHaveBeenCalledWith(
        'post-1',
        { status: PublishStatus.DRAFT, publishedAt: null, scheduledAt: null },
        LOADED_AT,
      );
      expect(result.status).toBe(PublishStatus.DRAFT);
      expect(revalidationMock.revalidate).toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it('hard-deletes and revalidates a published post', async () => {
      repositoryMock.findById.mockResolvedValue(mockPost);
      repositoryMock.delete.mockResolvedValue(mockPost);

      await service.delete('post-1');

      expect(repositoryMock.delete).toHaveBeenCalledWith('post-1');
      expect(revalidationMock.revalidate).toHaveBeenCalled();
    });

    it('does not revalidate when deleting a draft', async () => {
      repositoryMock.findById.mockResolvedValue(draftPost);
      repositoryMock.delete.mockResolvedValue(draftPost);

      await service.delete('post-2');

      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });
  });

  describe('categories', () => {
    it('lists categories', async () => {
      repositoryMock.findAllCategories.mockResolvedValue([
        { ...category, sortOrder: 0, createdAt: new Date(), updatedAt: new Date() },
      ]);

      const result = await service.findAllCategories();

      expect(result[0]).toBeInstanceOf(BlogCategoryEntity);
    });

    // TASK-357: the ADMIN list is a separate read — the public one must stay unpaginated
    // and unsearchable, because the storefront hub renders the complete filter strip.
    it('lists categories for the admin with an opt-in page and search', async () => {
      repositoryMock.findAllCategoriesAdmin.mockResolvedValue({
        categories: [{ ...category, sortOrder: 0, createdAt: new Date(), updatedAt: new Date() }],
        total: 12,
      });

      const result = await service.findAllCategoriesAdmin({ page: 2, limit: 5, search: 'гайд' });

      expect(repositoryMock.findAllCategoriesAdmin).toHaveBeenCalledWith({
        page: 2,
        limit: 5,
        search: 'гайд',
      });
      expect(result.items[0]).toBeInstanceOf(BlogCategoryEntity);
      expect(result.meta).toEqual({ total: 12, page: 2, limit: 5, totalPages: 3 });
      expect(repositoryMock.findAllCategories).not.toHaveBeenCalled();
    });

    it('reports the admin list as one page when page/limit are omitted', async () => {
      repositoryMock.findAllCategoriesAdmin.mockResolvedValue({
        categories: [{ ...category, sortOrder: 0, createdAt: new Date(), updatedAt: new Date() }],
        total: 1,
      });

      const result = await service.findAllCategoriesAdmin({});

      expect(result.meta).toEqual({ total: 1, page: 1, limit: 1, totalPages: 1 });
    });

    it('creates a category with an auto slug', async () => {
      repositoryMock.findCategoryBySlugAny.mockResolvedValue(null);
      repositoryMock.createCategory.mockResolvedValue({
        ...category,
        sortOrder: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await service.createCategory({ name: 'Порівняння' });

      expect(repositoryMock.createCategory).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Порівняння' }),
      );
    });

    it('refuses to delete a category that still has posts', async () => {
      repositoryMock.findCategoryById.mockResolvedValue(category);
      repositoryMock.countPostsInCategory.mockResolvedValue(3);

      await expect(service.deleteCategory('cat-1')).rejects.toThrow(ConflictException);
      expect(repositoryMock.deleteCategory).not.toHaveBeenCalled();
    });

    it('deletes an empty category and revalidates the hub', async () => {
      repositoryMock.findCategoryById.mockResolvedValue(category);
      repositoryMock.countPostsInCategory.mockResolvedValue(0);
      repositoryMock.deleteCategory.mockResolvedValue(category);

      await service.deleteCategory('cat-1');

      expect(repositoryMock.deleteCategory).toHaveBeenCalledWith('cat-1');
      expect(revalidationMock.revalidate).toHaveBeenCalledWith(
        expect.objectContaining({ tags: ['blog'] }),
      );
    });

    it('translates a Prisma P2002 race into ConflictException on create', async () => {
      repositoryMock.findCategoryBySlugAny.mockResolvedValue(null);
      repositoryMock.createCategory.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: '7.0.0',
        }),
      );

      await expect(service.createCategory({ name: 'Dup', slug: 'dup' })).rejects.toThrow(
        ConflictException,
      );
      // TASK-1984: the race answers the same code as the pre-check.
      await expect(service.createCategory({ name: 'Dup', slug: 'dup' })).rejects.toMatchObject({
        response: { error: 'BLOG_CATEGORY_SLUG_CONFLICT' },
      });
    });
  });

  // ─── reorderCategories (TASK-295) ───────────────────────────────────────────

  describe('reorderCategories', () => {
    const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const catRow = (id: string, sortOrder: number) => ({
      id,
      slug: `c-${sortOrder}`,
      name: `C${sortOrder}`,
      sortOrder,
      createdAt: new Date('2026-06-01T00:00:00.000Z'),
      updatedAt: new Date('2026-06-01T00:00:00.000Z'),
    });

    it('returns the refreshed list and purges the blog collection tag', async () => {
      repositoryMock.reorderCategories.mockResolvedValue([catRow(b, 0), catRow(a, 1)]);

      const result = await service.reorderCategories(
        { orderedIds: [b, a], expectedIds: [b, a] },
        'admin-1',
      );

      expect(repositoryMock.reorderCategories).toHaveBeenCalledWith([b, a], [b, a]);
      expect(result.items).toHaveLength(2);
      expect(result.items[0]).toBeInstanceOf(BlogCategoryEntity);
      expect(result.items[0].id).toBe(b);
      // Shape parity with the admin list — the panel writes this straight into its cache.
      expect(result.meta).toEqual({ total: 2, page: 1, limit: 2, totalPages: 1 });
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({
        tags: ['blog'],
        paths: ['/blog'],
      });
    });

    it('maps an unknown id onto a 404 and does not revalidate', async () => {
      repositoryMock.reorderCategories.mockRejectedValue(new ReorderNotFoundError());

      await expect(
        service.reorderCategories({ orderedIds: [a], expectedIds: [a] }, 'admin-1'),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });
  });
});
