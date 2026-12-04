import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { PageKind, Prisma, PublishStatus } from '@prisma/client';
import { PageRepository } from './pages.repository';
import { PageService } from './pages.service';
import { PageEntity } from './entities';
import { PAGE_ROOT_PATHS } from './hub-routes';
import { RevalidationNotifier } from '../publishing';
import { ReorderNotFoundError, ReorderStaleError } from '../common/reorder';

/** TASK-2537: every admin edit echoes the `updatedAt` its form loaded. */
const LOADED_AT = '2026-01-01T00:00:00.000Z';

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

const draftPage = {
  ...mockPage,
  id: 'page-uuid-2',
  slug: 'faq',
  title: 'FAQ',
  status: PublishStatus.DRAFT,
  publishedAt: null,
  isActive: false,
};

const pageRepositoryMock = {
  findAll: jest.fn(),
  findBySlug: jest.fn(),
  findById: jest.fn(),
  findBySlugAny: jest.fn(),
  findAllAdmin: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  publish: jest.fn(),
  unpublish: jest.fn(),
  delete: jest.fn(),
  reorderAll: jest.fn(),
};

const revalidationMock = { revalidate: jest.fn() };

describe('PageService', () => {
  let service: PageService;

  beforeEach(async () => {
    jest.clearAllMocks();
    revalidationMock.revalidate.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PageService,
        { provide: PageRepository, useValue: pageRepositoryMock },
        { provide: RevalidationNotifier, useValue: revalidationMock },
      ],
    }).compile();

    service = module.get<PageService>(PageService);
  });

  describe('findAll', () => {
    it('returns published pages with pagination meta', async () => {
      pageRepositoryMock.findAll.mockResolvedValue({ pages: [mockPage], total: 1 });

      const result = await service.findAll({ page: 1, limit: 20 });

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toBeInstanceOf(PageEntity);
      expect(result.meta).toEqual({ total: 1, page: 1, limit: 20, totalPages: 1 });
    });
  });

  describe('findPublishedBySlug', () => {
    it('returns the page when published', async () => {
      pageRepositoryMock.findBySlug.mockResolvedValue(mockPage);

      const result = await service.findPublishedBySlug('privacy-policy');

      expect(result).toBeInstanceOf(PageEntity);
      expect(result.slug).toBe('privacy-policy');
    });

    it('throws NotFoundException when missing or unpublished', async () => {
      pageRepositoryMock.findBySlug.mockResolvedValue(null);

      await expect(service.findPublishedBySlug('faq')).rejects.toThrow(NotFoundException);
    });
  });

  // TASK-668: the page a signed preview token opens.
  describe('findPreviewBySlug', () => {
    it('returns the page in ANY status when the token id lives at this slug', async () => {
      pageRepositoryMock.findById.mockResolvedValue(draftPage);

      const result = await service.findPreviewBySlug('faq', undefined, 'page-uuid-2');

      expect(pageRepositoryMock.findById).toHaveBeenCalledWith('page-uuid-2');
      expect(result).toBeInstanceOf(PageEntity);
      expect(result?.status).toBe(PublishStatus.DRAFT);
      // Never the published-only read.
      expect(pageRepositoryMock.findBySlug).not.toHaveBeenCalled();
    });

    it('returns the page when the requested kind matches', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage);

      await expect(
        service.findPreviewBySlug('privacy-policy', PageKind.LEGAL, 'page-uuid-1'),
      ).resolves.toBeInstanceOf(PageEntity);
    });

    it('returns null for a token of a page at ANOTHER slug', async () => {
      pageRepositoryMock.findById.mockResolvedValue(draftPage);

      await expect(
        service.findPreviewBySlug('privacy-policy', undefined, 'page-uuid-2'),
      ).resolves.toBeNull();
    });

    it('returns null for a HUB row, even at its own slug', async () => {
      pageRepositoryMock.findById.mockResolvedValue({ ...draftPage, kind: PageKind.HUB });

      await expect(service.findPreviewBySlug('faq', undefined, 'page-uuid-2')).resolves.toBeNull();
    });

    it('returns null when the storefront asked for a different kind', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage); // LEGAL

      await expect(
        service.findPreviewBySlug('privacy-policy', PageKind.INFO, 'page-uuid-1'),
      ).resolves.toBeNull();
    });

    it('returns null when the page no longer exists', async () => {
      pageRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.findPreviewBySlug('faq', undefined, 'gone')).resolves.toBeNull();
    });
  });

  describe('findAllAdmin', () => {
    it('forwards the status filter and returns drafts + published', async () => {
      pageRepositoryMock.findAllAdmin.mockResolvedValue({ pages: [mockPage, draftPage], total: 2 });

      const result = await service.findAllAdmin({ page: 1, limit: 20, status: undefined });

      expect(result.items).toHaveLength(2);
      expect(pageRepositoryMock.findAllAdmin).toHaveBeenCalledWith({
        page: 1,
        limit: 20,
        status: undefined,
        search: undefined,
        kind: undefined,
      });
    });

    it('forwards the search term to the repository', async () => {
      pageRepositoryMock.findAllAdmin.mockResolvedValue({ pages: [mockPage], total: 1 });

      await service.findAllAdmin({ page: 1, limit: 20, search: 'достав' });

      expect(pageRepositoryMock.findAllAdmin).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'достав' }),
      );
    });

    /**
     * TASK-429 / review finding #12. `page` and `limit` became independently optional in
     * TASK-428, and the two sides then disagreed about what a bare `?page=2` means: the
     * repository sliced with its DEFAULT_ADMIN_PAGE_SIZE while the meta fell back to
     * `limit = total`. With 45 rows the response carried rows 21-40 under
     * `{ page: 2, limit: 45, totalPages: 1 }` — the panel renders "сторінка 2 з 1" and
     * every row past the first page is unreachable. The meta must describe the slice the
     * repository actually took.
     */
    it('reports the repository default page size for ?page=2 with no limit', async () => {
      pageRepositoryMock.findAllAdmin.mockResolvedValue({ pages: [mockPage], total: 45 });

      const result = await service.findAllAdmin({ page: 2 });

      expect(result.meta).toEqual({ total: 45, page: 2, limit: 20, totalPages: 3 });
    });

    it('keeps the complete-list meta when NEITHER page nor limit is given', async () => {
      pageRepositoryMock.findAllAdmin.mockResolvedValue({ pages: [mockPage, draftPage], total: 2 });

      const result = await service.findAllAdmin({});

      // One page holding everything — the mode the reorder UI depends on.
      expect(result.meta).toEqual({ total: 2, page: 1, limit: 2, totalPages: 1 });
    });

    // `limit` alone is already a paginated read in the repository (`page ?? 1`), so the
    // meta must not fall back to `total` there either.
    it('honours a bare ?limit= as page 1 of that size', async () => {
      pageRepositoryMock.findAllAdmin.mockResolvedValue({ pages: [mockPage], total: 45 });

      const result = await service.findAllAdmin({ limit: 10 });

      expect(result.meta).toEqual({ total: 45, page: 1, limit: 10, totalPages: 5 });
    });
  });

  describe('findByIdAdmin', () => {
    it('returns the page when found', async () => {
      pageRepositoryMock.findById.mockResolvedValue(draftPage);

      const result = await service.findByIdAdmin('page-uuid-2');

      expect(result).toBeInstanceOf(PageEntity);
    });

    it('throws NotFoundException when not found', async () => {
      pageRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.findByIdAdmin('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('create', () => {
    it('auto-generates the slug from the title when omitted', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue(mockPage);

      await service.create({ title: 'Privacy Policy', content: '<p>Hello</p>' });

      expect(pageRepositoryMock.findBySlugAny).toHaveBeenCalledWith(
        'privacy-policy',
        PageKind.LEGAL,
      );
      expect(pageRepositoryMock.create).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'privacy-policy', title: 'Privacy Policy' }),
      );
    });

    it('sanitizes the content HTML before persisting', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue(mockPage);

      await service.create({
        title: 'Privacy Policy',
        content: '<p>ok</p><script>alert(1)</script>',
      });

      const passed = pageRepositoryMock.create.mock.calls[0][0] as { content: string };
      expect(passed.content).toContain('<p>ok</p>');
      expect(passed.content).not.toContain('script');
      expect(passed.content).not.toContain('alert(1)');
    });

    // TASK-437 — the service builds its repository input field by field, so a
    // field missing from that list is dropped with no compile error.
    it('passes tags and ogImage through to the repository', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue(mockPage);

      await service.create({
        title: 'Доставка і оплата',
        content: '<p>x</p>',
        keywords: ['доставка', 'нова пошта'],
        ogImage: 'http://localhost:3001/uploads/content/delivery-og.webp',
      });

      expect(pageRepositoryMock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          keywords: ['доставка', 'нова пошта'],
          ogImage: 'http://localhost:3001/uploads/content/delivery-og.webp',
        }),
      );
    });

    it('defaults to DRAFT (no publish, no revalidation) when status is omitted', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue(draftPage);

      await service.create({ title: 'FAQ', content: '<p>x</p>' });

      const passed = pageRepositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        publishedAt: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.DRAFT);
      expect(passed.publishedAt).toBeNull();
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('stamps publishedAt and revalidates when created PUBLISHED', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue(mockPage);

      await service.create({
        title: 'Privacy Policy',
        content: '<p>x</p>',
        status: PublishStatus.PUBLISHED,
      });

      const passed = pageRepositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        publishedAt: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.PUBLISHED);
      expect(passed.publishedAt).toBeInstanceOf(Date);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith(
        expect.objectContaining({ tags: ['pages', 'page:privacy-policy'] }),
      );
    });

    it('keeps a future SCHEDULED page unpublished with scheduledAt set', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue(draftPage);
      const future = new Date(Date.now() + 86_400_000).toISOString();

      await service.create({
        title: 'FAQ',
        content: '<p>x</p>',
        status: PublishStatus.SCHEDULED,
        scheduledAt: future,
      });

      const passed = pageRepositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        publishedAt: Date | null;
        scheduledAt: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.SCHEDULED);
      expect(passed.publishedAt).toBeNull();
      expect(passed.scheduledAt).toBeInstanceOf(Date);
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('throws ConflictException when the slug already exists', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(mockPage);

      await expect(
        service.create({ title: 'Privacy Policy', content: '<p>x</p>' }),
      ).rejects.toThrow(ConflictException);
      expect(pageRepositoryMock.create).not.toHaveBeenCalled();
    });

    it('translates a Prisma P2002 race into ConflictException', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: '7.0.0',
        }),
      );

      await expect(
        service.create({ title: 'Privacy Policy', content: '<p>x</p>' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('update', () => {
    it('throws NotFoundException when the page is missing', async () => {
      pageRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.update('missing', { title: 'x' }, LOADED_AT)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('rejects changing the slug to one already taken by another page', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage);
      pageRepositoryMock.findBySlugAny.mockResolvedValue({ ...mockPage, id: 'other' });

      await expect(service.update('page-uuid-1', { slug: 'faq' }, LOADED_AT)).rejects.toThrow(
        ConflictException,
      );
      expect(pageRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('updates when the slug is unchanged', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage);
      pageRepositoryMock.update.mockResolvedValue({ ...mockPage, title: 'Renamed' });

      const result = await service.update('page-uuid-1', { title: 'Renamed' }, LOADED_AT);

      expect(result.title).toBe('Renamed');
      expect(pageRepositoryMock.findBySlugAny).not.toHaveBeenCalled();
    });

    it('sanitizes content on update when content is provided', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage);
      pageRepositoryMock.update.mockResolvedValue(mockPage);

      await service.update(
        'page-uuid-1',
        {
          content: '<p>keep</p><img src="x" onerror="alert(1)" />',
        },
        LOADED_AT,
      );

      const passed = pageRepositoryMock.update.mock.calls[0][1] as { content: string };
      expect(passed.content).toContain('<p>keep</p>');
      expect(passed.content).not.toContain('onerror');
    });

    it('leaves content undefined when not provided (no blanking)', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage);
      pageRepositoryMock.update.mockResolvedValue(mockPage);

      await service.update('page-uuid-1', { title: 'Renamed' }, LOADED_AT);

      const passed = pageRepositoryMock.update.mock.calls[0][1] as { content?: string };
      expect(passed.content).toBeUndefined();
    });

    it('does not touch publish fields when status is omitted', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage);
      pageRepositoryMock.update.mockResolvedValue(mockPage);

      await service.update('page-uuid-1', { title: 'Renamed' }, LOADED_AT);

      const passed = pageRepositoryMock.update.mock.calls[0][1] as {
        status?: PublishStatus;
        publishedAt?: Date | null;
      };
      expect(passed.status).toBeUndefined();
      expect(passed.publishedAt).toBeUndefined();
    });

    it('preserves the original publishedAt when re-saving an already-PUBLISHED page', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage); // already PUBLISHED
      pageRepositoryMock.update.mockResolvedValue(mockPage);

      await service.update('page-uuid-1', { status: PublishStatus.PUBLISHED }, LOADED_AT);

      const passed = pageRepositoryMock.update.mock.calls[0][1] as {
        status?: PublishStatus;
        publishedAt?: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.PUBLISHED);
      expect(passed.publishedAt).toEqual(mockPage.publishedAt);
    });

    it('records a slug redirect when renaming a PUBLISHED page', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage); // PUBLISHED
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.update.mockResolvedValue({ ...mockPage, slug: 'new-slug' });

      await service.update('page-uuid-1', { slug: 'new-slug' }, LOADED_AT);

      expect(pageRepositoryMock.update).toHaveBeenCalledWith(
        'page-uuid-1',
        expect.objectContaining({ slug: 'new-slug' }),
        LOADED_AT,
        {
          from: { kind: PageKind.LEGAL, slug: 'privacy-policy' },
          to: { kind: PageKind.LEGAL, slug: 'new-slug' },
        },
      );
    });

    it('purges BOTH old and new slug cache targets when a published page is renamed', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage); // PUBLISHED
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.update.mockResolvedValue({ ...mockPage, slug: 'new-slug' });

      await service.update('page-uuid-1', { slug: 'new-slug' }, LOADED_AT);

      expect(revalidationMock.revalidate).toHaveBeenCalledWith(
        expect.objectContaining({
          tags: expect.arrayContaining(['pages', 'page:privacy-policy', 'page:new-slug']),
          paths: expect.arrayContaining(['/legal', '/legal/privacy-policy', '/legal/new-slug']),
        }),
      );
    });

    it('does NOT record a redirect when renaming a DRAFT page', async () => {
      pageRepositoryMock.findById.mockResolvedValue(draftPage); // DRAFT
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.update.mockResolvedValue({ ...draftPage, slug: 'new-slug' });

      await service.update('page-uuid-2', { slug: 'new-slug' }, LOADED_AT);

      expect(pageRepositoryMock.update).toHaveBeenCalledWith(
        'page-uuid-2',
        expect.objectContaining({ slug: 'new-slug' }),
        LOADED_AT,
        undefined,
      );
    });

    it('does NOT record a redirect when updating a published page without changing the slug', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage); // PUBLISHED
      pageRepositoryMock.update.mockResolvedValue({ ...mockPage, title: 'Renamed' });

      await service.update('page-uuid-1', { title: 'Renamed' }, LOADED_AT);

      expect(pageRepositoryMock.update).toHaveBeenCalledWith(
        'page-uuid-1',
        expect.objectContaining({ title: 'Renamed' }),
        LOADED_AT,
        undefined,
      );
    });

    it('does NOT record a redirect when the submitted slug equals the current one', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage); // PUBLISHED
      pageRepositoryMock.update.mockResolvedValue(mockPage);

      await service.update('page-uuid-1', { slug: 'privacy-policy' }, LOADED_AT);

      expect(pageRepositoryMock.update).toHaveBeenCalledWith(
        'page-uuid-1',
        expect.objectContaining({ slug: 'privacy-policy' }),
        LOADED_AT,
        undefined,
      );
    });
  });

  describe('publish / unpublish', () => {
    it('publish throws NotFoundException when missing', async () => {
      pageRepositoryMock.findById.mockResolvedValue(null);
      await expect(service.publish('missing', LOADED_AT)).rejects.toThrow(NotFoundException);
    });

    it('publish sets the page PUBLISHED and revalidates the storefront', async () => {
      pageRepositoryMock.findById.mockResolvedValue(draftPage);
      pageRepositoryMock.publish.mockResolvedValue({
        ...draftPage,
        status: PublishStatus.PUBLISHED,
        isActive: true,
      });

      const result = await service.publish('page-uuid-2', LOADED_AT);

      expect(pageRepositoryMock.publish).toHaveBeenCalledWith('page-uuid-2', LOADED_AT);
      expect(result.status).toBe(PublishStatus.PUBLISHED);
      expect(result.isActive).toBe(true);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith(
        expect.objectContaining({ tags: ['pages', 'page:faq'] }),
      );
    });

    it('unpublish sets the page DRAFT and revalidates the storefront', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage);
      pageRepositoryMock.unpublish.mockResolvedValue({
        ...mockPage,
        status: PublishStatus.DRAFT,
        isActive: false,
      });

      const result = await service.unpublish('page-uuid-1', LOADED_AT);

      expect(pageRepositoryMock.unpublish).toHaveBeenCalledWith('page-uuid-1', LOADED_AT);
      expect(result.status).toBe(PublishStatus.DRAFT);
      expect(result.isActive).toBe(false);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith(
        expect.objectContaining({ tags: ['pages', 'page:privacy-policy'] }),
      );
    });
  });

  describe('delete', () => {
    it('throws NotFoundException when missing', async () => {
      pageRepositoryMock.findById.mockResolvedValue(null);
      await expect(service.delete('missing')).rejects.toThrow(NotFoundException);
    });

    it('hard-deletes an existing page', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage);
      pageRepositoryMock.delete.mockResolvedValue(mockPage);

      await service.delete('page-uuid-1');

      expect(pageRepositoryMock.delete).toHaveBeenCalledWith('page-uuid-1');
    });
  });

  // ─── reorder (TASK-428) ────────────────────────────────────────────────────

  describe('reorder', () => {
    it('returns the refreshed COMPLETE list with meta and revalidates the /legal hub', async () => {
      pageRepositoryMock.reorderAll.mockResolvedValue({ pages: [mockPage, draftPage], total: 2 });

      const result = await service.reorder({
        orderedIds: ['page-uuid-1', 'page-uuid-2'],
        expectedIds: ['page-uuid-1', 'page-uuid-2'],
      });

      expect(pageRepositoryMock.reorderAll).toHaveBeenCalledWith(
        ['page-uuid-1', 'page-uuid-2'],
        ['page-uuid-1', 'page-uuid-2'],
      );
      expect(result.items[0]).toBeInstanceOf(PageEntity);
      // The unpaginated shape: one page holding everything (the panel writes this
      // response straight into the list query's cache).
      expect(result.meta).toEqual({ total: 2, page: 1, limit: 2, totalPages: 1 });
      // The hubs only: a reorder changes the sequence a hub renders, never the
      // content of any single document route. Both hubs, not just /legal —
      // TASK-435 gave pages a second surface, and this list is where that is
      // kept honest.
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({
        tags: ['pages'],
        paths: [...PAGE_ROOT_PATHS],
      });
    });

    it('maps REORDER_STALE onto 409 with the stable code on the wire', async () => {
      pageRepositoryMock.reorderAll.mockRejectedValue(new ReorderStaleError());

      await expect(
        service.reorder({ orderedIds: ['page-uuid-1'], expectedIds: ['page-uuid-1'] }),
      ).rejects.toMatchObject({
        status: 409,
        response: { error: 'REORDER_STALE' },
      });
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('maps REORDER_NOT_FOUND onto 404 with the stable code on the wire', async () => {
      pageRepositoryMock.reorderAll.mockRejectedValue(new ReorderNotFoundError());

      await expect(
        service.reorder({ orderedIds: ['ghost'], expectedIds: ['ghost'] }),
      ).rejects.toMatchObject({
        status: 404,
        response: { error: 'REORDER_NOT_FOUND' },
      });
    });
  });

  // TASK-435 — `kind` is what keeps /legal and /info from bleeding into each
  // other, and what keeps a HUB row (meta tags for an existing listing route)
  // from ever answering as a document. The rule is enforced in ONE place — the
  // repository query — and the service is what carries the caller's kind to it.
  describe('page kinds (TASK-435)', () => {
    const infoPage = {
      ...mockPage,
      id: 'page-uuid-3',
      slug: 'about',
      kind: PageKind.INFO,
      title: 'Про нас',
    };
    const hubPage = {
      ...mockPage,
      id: 'page-uuid-4',
      slug: 'blog',
      kind: PageKind.HUB,
      title: 'Блог',
    };

    it('asks the repository for exactly the kind the route serves', async () => {
      pageRepositoryMock.findBySlug.mockResolvedValue(infoPage);

      await service.findPublishedBySlug('about', PageKind.INFO);

      expect(pageRepositoryMock.findBySlug).toHaveBeenCalledWith('about', PageKind.INFO);
    });

    it('404s an INFO page requested under the LEGAL route (and the reverse)', async () => {
      // The repository's kind clause is what returns null here; the service turns
      // that into the 404 the storefront renders.
      pageRepositoryMock.findBySlug.mockResolvedValue(null);

      await expect(service.findPublishedBySlug('about', PageKind.LEGAL)).rejects.toThrow(
        NotFoundException,
      );
      expect(pageRepositoryMock.findBySlug).toHaveBeenCalledWith('about', PageKind.LEGAL);
    });

    it('forwards the kind filter of a public list request', async () => {
      pageRepositoryMock.findAll.mockResolvedValue({ pages: [mockPage], total: 1 });

      await service.findAll({ page: 1, limit: 20, kind: PageKind.LEGAL });

      expect(pageRepositoryMock.findAll).toHaveBeenCalledWith({
        page: 1,
        limit: 20,
        kind: PageKind.LEGAL,
      });
    });

    it('forwards the kind filter of an admin list request (the panel tabs)', async () => {
      pageRepositoryMock.findAllAdmin.mockResolvedValue({ pages: [hubPage], total: 1 });

      await service.findAllAdmin({ page: 1, limit: 20, kind: PageKind.HUB });

      expect(pageRepositoryMock.findAllAdmin).toHaveBeenCalledWith(
        expect.objectContaining({ kind: PageKind.HUB }),
      );
    });

    it('creates a LEGAL page when no kind is given (safe default)', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue(mockPage);

      await service.create({ title: 'Privacy Policy', content: '<p>x</p>' });

      expect(pageRepositoryMock.create).toHaveBeenCalledWith(
        expect.objectContaining({ kind: PageKind.LEGAL }),
      );
    });

    it('rejects a HUB row whose slug names no hub route — no ghost hubs', async () => {
      await expect(
        service.create({ title: 'Про нас', content: '<p>x</p>', kind: PageKind.HUB }),
      ).rejects.toThrow(BadRequestException);
      expect(pageRepositoryMock.create).not.toHaveBeenCalled();
    });

    it('accepts a HUB row on one of the six hub slugs', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue(hubPage);

      await service.create({
        title: 'Блог',
        content: '<p>x</p>',
        slug: 'blog',
        kind: PageKind.HUB,
      });

      expect(pageRepositoryMock.create).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'blog', kind: PageKind.HUB }),
      );
    });

    it('rejects flipping an existing page to HUB while it keeps a non-hub slug', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage); // slug privacy-policy

      await expect(
        service.update('page-uuid-1', { kind: PageKind.HUB }, LOADED_AT),
      ).rejects.toThrow(BadRequestException);
      expect(pageRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('purges the info hub and the info document for an INFO page', async () => {
      pageRepositoryMock.findById.mockResolvedValue(infoPage);
      pageRepositoryMock.update.mockResolvedValue(infoPage);

      await service.update('page-uuid-3', { title: 'Про нас' }, LOADED_AT);

      expect(revalidationMock.revalidate).toHaveBeenCalledWith({
        tags: ['pages', 'page:about'],
        paths: ['/info', '/info/about'],
      });
    });

    it('purges only the described hub route for a HUB row', async () => {
      pageRepositoryMock.findById.mockResolvedValue(hubPage);
      pageRepositoryMock.update.mockResolvedValue(hubPage);

      await service.update('page-uuid-4', { metaTitle: 'Блог — новини' }, LOADED_AT);

      expect(revalidationMock.revalidate).toHaveBeenCalledWith({
        tags: ['pages', 'page:blog'],
        paths: ['/blog'],
      });
    });

    // ── TASK-566: a slug is unique per kind, not globally. ────────────────────

    it('creates /info/delivery beside /legal/delivery — uniqueness is checked in the kind only', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue({ ...infoPage, slug: 'delivery' });

      await service.create({
        title: 'Доставка',
        content: '<p>x</p>',
        slug: 'delivery',
        kind: PageKind.INFO,
      });

      expect(pageRepositoryMock.findBySlugAny).toHaveBeenCalledWith('delivery', PageKind.INFO);
      expect(pageRepositoryMock.create).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'delivery', kind: PageKind.INFO }),
      );
    });

    it('names the kind of the owning row in the conflict', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue({ ...infoPage, slug: 'delivery' });

      await expect(
        service.create({ title: 'x', content: '<p>x</p>', slug: 'delivery', kind: PageKind.INFO }),
      ).rejects.toThrow('Slug "delivery" is already taken by an INFO page');
    });

    it('names the kind in a P2002 race conflict too', async () => {
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '7.0.0' }),
      );

      await expect(
        service.create({ title: 'x', content: '<p>x</p>', slug: 'terms', kind: PageKind.LEGAL }),
      ).rejects.toThrow('Slug "terms" is already taken by a LEGAL page');
    });

    it('checks the DESTINATION kind when a page changes kind but keeps its slug', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage); // LEGAL privacy-policy
      pageRepositoryMock.findBySlugAny.mockResolvedValue({
        ...infoPage,
        id: 'other',
        slug: 'privacy-policy',
      });

      await expect(
        service.update('page-uuid-1', { kind: PageKind.INFO }, LOADED_AT),
      ).rejects.toThrow('Slug "privacy-policy" is already taken by an INFO page');
      expect(pageRepositoryMock.findBySlugAny).toHaveBeenCalledWith(
        'privacy-policy',
        PageKind.INFO,
      );
      expect(pageRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('records a kind move of a PUBLISHED page as a redirect between namespaces', async () => {
      pageRepositoryMock.findById.mockResolvedValue(mockPage); // LEGAL, PUBLISHED
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.update.mockResolvedValue({ ...mockPage, kind: PageKind.INFO });

      await service.update('page-uuid-1', { kind: PageKind.INFO }, LOADED_AT);

      expect(pageRepositoryMock.update).toHaveBeenCalledWith(
        'page-uuid-1',
        expect.objectContaining({ kind: PageKind.INFO }),
        LOADED_AT,
        {
          from: { kind: PageKind.LEGAL, slug: 'privacy-policy' },
          to: { kind: PageKind.INFO, slug: 'privacy-policy' },
        },
      );
    });

    it('records nothing for a HUB row — it has no address to redirect from', async () => {
      pageRepositoryMock.findById.mockResolvedValue(hubPage); // HUB blog, PUBLISHED
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.update.mockResolvedValue({ ...hubPage, slug: 'promo' });

      await service.update('page-uuid-4', { slug: 'promo' }, LOADED_AT);

      expect(pageRepositoryMock.update).toHaveBeenCalledWith(
        'page-uuid-4',
        expect.objectContaining({ slug: 'promo' }),
        LOADED_AT,
        undefined,
      );
    });

    it('purges BOTH surfaces when a published page changes kind', async () => {
      // A legal document reclassified as a help page leaves /legal and joins
      // /info; purging only the destination would leave it listed on the hub it
      // just left.
      pageRepositoryMock.findById.mockResolvedValue(mockPage); // LEGAL, PUBLISHED
      pageRepositoryMock.update.mockResolvedValue({ ...mockPage, kind: PageKind.INFO });

      await service.update('page-uuid-1', { kind: PageKind.INFO }, LOADED_AT);

      expect(revalidationMock.revalidate).toHaveBeenCalledWith(
        expect.objectContaining({
          paths: expect.arrayContaining([
            '/legal',
            '/legal/privacy-policy',
            '/info',
            '/info/privacy-policy',
          ]),
        }),
      );
    });
  });
});
