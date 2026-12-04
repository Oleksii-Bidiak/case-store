import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { AuthRepository } from '../src/auth/auth.repository';
import { UserRepository } from '../src/user/user.repository';
import { PageRepository } from '../src/pages/pages.repository';
import { ReorderNotFoundError, ReorderStaleError } from '../src/common/reorder';
import { PrismaService } from '../src/prisma';
import { StaleWriteException } from '../src/common/concurrency';
import { PermissionRepository } from '../src/auth/permissions';
import { createPermissionRepositoryMock } from './permission-repository.mock';
import { createGlobalValidationPipe } from '../src/common/pipes';

/** TASK-2537: every admin edit echoes the `updatedAt` its form loaded. */
const LOADED_AT = '2026-01-01T00:00:00.000Z';

/**
 * E2E tests for the Pages module (TASK-153).
 *
 * Mirrors category.e2e-spec.ts: mocks AuthRepository, UserRepository,
 * PageRepository, and PrismaService so no real database is required. JWT tokens
 * are minted directly via JwtService to bypass the rate-limited auth endpoints.
 */

class ThrottlerGuardPassThrough extends ThrottlerGuard {
  protected async handleRequest(): Promise<boolean> {
    return true;
  }
}

describe('Pages (e2e)', () => {
  let app: INestApplication;
  let jwtService: JwtService;

  const authRepositoryMock = {
    findByEmail: jest.fn(),
    findById: jest.fn(),
    createUser: jest.fn(),
    findRefreshToken: jest.fn(),
    saveRefreshToken: jest.fn(),
    revokeToken: jest.fn(),
    revokeAllUserTokens: jest.fn(),
  };

  const userRepositoryMock = {
    findById: jest.fn(),
    findByEmail: jest.fn(),
    findAll: jest.fn(),
    update: jest.fn(),
    deactivate: jest.fn(),
    activate: jest.fn(),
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
    publishDue: jest.fn(),
    updateMany: jest.fn(),
    reorderAll: jest.fn(),
  };

  /** Real UUIDs — `orderedIds` is `@IsUUID('loose', { each: true })`. */
  const idA = '550e8400-e29b-41d4-a716-446655440001';
  const idB = '550e8400-e29b-41d4-a716-446655440002';

  const prismaServiceMock = {
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    user: { findUnique: jest.fn(), create: jest.fn() },
    refreshToken: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
  };

  const testAdmin = { id: 'admin-e2e-1', role: 'ADMIN' as const };
  const testCustomer = { id: 'customer-e2e-1', role: 'CUSTOMER' as const };

  const publishedPage = {
    id: 'page-e2e-1',
    slug: 'privacy-policy',
    kind: 'LEGAL' as const,
    title: 'Privacy Policy',
    content: '<p>How we handle your data.</p>',
    excerpt: null,
    metaTitle: null,
    metaDescription: null,
    keywords: [],
    ogImage: null,
    status: 'PUBLISHED' as const,
    publishedAt: new Date('2026-01-01T00:00:00.000Z'),
    scheduledAt: null,
    isActive: true,
    sortOrder: 0,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  const draftPage = {
    ...publishedPage,
    id: 'page-e2e-2',
    slug: 'faq',
    title: 'FAQ',
    status: 'DRAFT' as const,
    publishedAt: null,
    isActive: false,
  };

  function generateAccessToken(userId: string, role: string): string {
    return jwtService.sign(
      { sub: userId, role },
      { secret: process.env.JWT_SECRET, expiresIn: '15m' },
    );
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env'] }),
        ThrottlerModule.forRoot([{ ttl: 60000, limit: 100000 }]),
        AppModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaServiceMock)
      .overrideProvider(PermissionRepository)
      .useValue(createPermissionRepositoryMock())
      .overrideProvider(AuthRepository)
      .useValue(authRepositoryMock)
      .overrideProvider(UserRepository)
      .useValue(userRepositoryMock)
      .overrideProvider(PageRepository)
      .useValue(pageRepositoryMock)
      .overrideProvider(APP_GUARD)
      .useClass(ThrottlerGuardPassThrough)
      .compile();

    app = moduleFixture.createNestApplication();
    jwtService = moduleFixture.get<JwtService>(JwtService);

    app.useGlobalPipes(createGlobalValidationPipe());
    app.setGlobalPrefix('api', { exclude: ['health'] });

    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  // ─── Public endpoints ───────────────────────────────────────────────────────

  describe('GET /api/pages', () => {
    it('forwards ?kind= so the /legal hub never lists help or hub rows', async () => {
      pageRepositoryMock.findAll.mockResolvedValue({ pages: [publishedPage], total: 1 });

      await request(app.getHttpServer()).get('/api/pages?kind=LEGAL').expect(200);

      expect(pageRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'LEGAL' }),
      );
    });

    it('returns only published pages', async () => {
      pageRepositoryMock.findAll.mockResolvedValue({ pages: [publishedPage], total: 1 });

      const response = await request(app.getHttpServer()).get('/api/pages').expect(200);

      expect(response.body.data).toHaveLength(1);
      expect(response.body.data[0]).toMatchObject({ slug: 'privacy-policy', isActive: true });
      expect(response.body.meta).toMatchObject({ total: 1, page: 1 });
    });
  });

  describe('GET /api/pages/:slug', () => {
    it('returns the published page by slug', async () => {
      pageRepositoryMock.findBySlug.mockResolvedValue(publishedPage);

      const response = await request(app.getHttpServer())
        .get('/api/pages/privacy-policy')
        .expect(200);

      expect(response.body.data).toMatchObject({ slug: 'privacy-policy' });
    });

    it('returns 404 when the page is a draft (repository filters it out)', async () => {
      // findBySlug filters isActive:true, so a draft slug resolves to null.
      pageRepositoryMock.findBySlug.mockResolvedValue(null);

      await request(app.getHttpServer()).get('/api/pages/faq').expect(404);
    });

    it('returns 404 for an unknown slug', async () => {
      pageRepositoryMock.findBySlug.mockResolvedValue(null);

      await request(app.getHttpServer()).get('/api/pages/does-not-exist').expect(404);
    });

    // TASK-435 — the storefront's two page routes ask for the kind they serve;
    // the kind reaches the repository query, which is the single place the
    // invariant is enforced (see pages.repository.spec.ts for the SQL shape).
    it('carries the requested kind through to the repository query', async () => {
      pageRepositoryMock.findBySlug.mockResolvedValue(publishedPage);

      await request(app.getHttpServer()).get('/api/pages/privacy-policy?kind=LEGAL').expect(200);

      expect(pageRepositoryMock.findBySlug).toHaveBeenCalledWith('privacy-policy', 'LEGAL');
    });

    it('404s an INFO page asked for under /legal — kinds do not cross routes', async () => {
      // What /legal/[slug] does: asks for LEGAL. The row is INFO, so the query
      // finds nothing and the shopper gets a 404 rather than a help page dressed
      // up as a legal document.
      pageRepositoryMock.findBySlug.mockResolvedValue(null);

      await request(app.getHttpServer()).get('/api/pages/about?kind=LEGAL').expect(404);

      expect(pageRepositoryMock.findBySlug).toHaveBeenCalledWith('about', 'LEGAL');
    });

    it('rejects an unknown kind instead of silently ignoring the filter', async () => {
      await request(app.getHttpServer()).get('/api/pages/privacy-policy?kind=NOPE').expect(400);

      expect(pageRepositoryMock.findBySlug).not.toHaveBeenCalled();
    });
  });

  // ─── Admin guard ────────────────────────────────────────────────────────────

  describe('POST /api/admin/pages (auth)', () => {
    it('returns 401 without a token', async () => {
      await request(app.getHttpServer())
        .post('/api/admin/pages')
        .send({ title: 'X', content: '<p>x</p>' })
        .expect(401);
    });

    it('returns 403 for a customer token', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .post('/api/admin/pages')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'X', content: '<p>x</p>' })
        .expect(403);
    });

    it('creates a page with an admin token', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue(publishedPage);

      const response = await request(app.getHttpServer())
        .post('/api/admin/pages')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Privacy Policy', content: '<p>How we handle your data.</p>' })
        .expect(201);

      expect(response.body.data).toMatchObject({ slug: 'privacy-policy' });
    });

    // TASK-437 — the tag list and the OG override travel the whole way through
    // the pipe: transformed (trimmed, de-duplicated), validated, and written.
    it('stores tags and an ogImage, normalising the tag list on the way in', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue({
        ...publishedPage,
        keywords: ['доставка', 'нова пошта'],
        ogImage: 'http://localhost:3001/uploads/content/delivery-og.webp',
      });

      const response = await request(app.getHttpServer())
        .post('/api/admin/pages')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Доставка і оплата',
          content: '<p>x</p>',
          keywords: ['  доставка ', 'Доставка', '', 'нова пошта'],
          ogImage: 'http://localhost:3001/uploads/content/delivery-og.webp',
        })
        .expect(201);

      expect(pageRepositoryMock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          keywords: ['доставка', 'нова пошта'],
          ogImage: 'http://localhost:3001/uploads/content/delivery-og.webp',
        }),
      );
      expect(response.body.data.keywords).toEqual(['доставка', 'нова пошта']);
    });

    it('rejects an ogImage that is not a URL (400)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);

      await request(app.getHttpServer())
        .post('/api/admin/pages')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'X', content: '<p>x</p>', ogImage: 'javascript:alert(1)' })
        .expect(400);

      expect(pageRepositoryMock.create).not.toHaveBeenCalled();
    });

    // TASK-435 — a HUB row is meta tags for an EXISTING hub route, named by its
    // slug. Any other slug would be a ghost: editable, attached to nothing.
    it('rejects a HUB page whose slug names no hub route (400)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .post('/api/admin/pages')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Про нас', content: '<p>x</p>', slug: 'pro-nas', kind: 'HUB' })
        .expect(400);

      expect(pageRepositoryMock.create).not.toHaveBeenCalled();
    });

    it('accepts a HUB page on one of the six hub slugs', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findBySlugAny.mockResolvedValue(null);
      pageRepositoryMock.create.mockResolvedValue({
        ...publishedPage,
        id: 'page-e2e-3',
        slug: 'blog',
        kind: 'HUB',
        title: 'Блог',
      });

      const response = await request(app.getHttpServer())
        .post('/api/admin/pages')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Блог', content: '<p>x</p>', slug: 'blog', kind: 'HUB' })
        .expect(201);

      expect(response.body.data).toMatchObject({ slug: 'blog', kind: 'HUB' });
    });

    it('returns 409 on a duplicate slug', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findBySlugAny.mockResolvedValue(publishedPage);

      await request(app.getHttpServer())
        .post('/api/admin/pages')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Privacy Policy', content: '<p>dup</p>' })
        .expect(409);
    });

    // TASK-566 — a slug is unique per kind: /legal/delivery and /info/delivery coexist.
    it('creates an INFO page on a slug a LEGAL page already uses — only the same kind is checked', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findBySlugAny.mockImplementation((slug: string, kind: string) =>
        Promise.resolve(
          slug === 'delivery' && kind === 'LEGAL' ? { ...publishedPage, slug: 'delivery' } : null,
        ),
      );
      pageRepositoryMock.create.mockResolvedValue({
        ...publishedPage,
        slug: 'delivery',
        kind: 'INFO',
      });

      const response = await request(app.getHttpServer())
        .post('/api/admin/pages')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Доставка', content: '<p>x</p>', slug: 'delivery', kind: 'INFO' })
        .expect(201);

      expect(pageRepositoryMock.findBySlugAny).toHaveBeenCalledWith('delivery', 'INFO');
      expect(response.body.data).toMatchObject({ slug: 'delivery', kind: 'INFO' });
    });

    it('names the kind of the owning row and a stable code in the 409', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findBySlugAny.mockResolvedValue({
        ...publishedPage,
        slug: 'delivery',
        kind: 'INFO',
      });

      const response = await request(app.getHttpServer())
        .post('/api/admin/pages')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Доставка', content: '<p>x</p>', slug: 'delivery', kind: 'INFO' })
        .expect(409);

      expect(response.body).toMatchObject({
        error: 'PAGE_SLUG_TAKEN',
        message: 'Slug "delivery" is already taken by an INFO page',
      });
    });
  });

  // ─── Admin listing (TASK-357) ─────────────────────────────────────────────────

  describe('GET /api/admin/pages', () => {
    it('paginates with honest meta so the panel can render a pager instead of truncating', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findAllAdmin.mockResolvedValue({ pages: [publishedPage], total: 42 });

      const response = await request(app.getHttpServer())
        .get('/api/admin/pages?page=3&limit=20')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(pageRepositoryMock.findAllAdmin).toHaveBeenCalledWith(
        expect.objectContaining({ page: 3, limit: 20 }),
      );
      expect(response.body.meta).toEqual({ total: 42, page: 3, limit: 20, totalPages: 3 });
    });

    /**
     * TASK-429 / review finding #12 — `?page=` WITHOUT `?limit=`.
     *
     * Since TASK-428 the two are independently optional, and the repository and the service
     * then disagreed about the default: the repository sliced 20 rows while the meta said
     * `limit: total, totalPages: 1`. The pager in the panel is driven by this very meta, so
     * a 45-row list rendered "сторінка 2 з 1" and hid everything past the first page. The
     * response must describe the slice that was actually taken.
     */
    it('reports the repository page size for ?page= given without ?limit=', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findAllAdmin.mockResolvedValue({ pages: [publishedPage], total: 45 });

      const response = await request(app.getHttpServer())
        .get('/api/admin/pages?page=2')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(pageRepositoryMock.findAllAdmin).toHaveBeenCalledWith(
        expect.objectContaining({ page: 2, limit: undefined }),
      );
      expect(response.body.meta).toEqual({ total: 45, page: 2, limit: 20, totalPages: 3 });
    });

    it('forwards the kind tab filter (the panel edits hub rows, so it sees them)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findAllAdmin.mockResolvedValue({ pages: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/admin/pages?kind=HUB')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(pageRepositoryMock.findAllAdmin).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'HUB' }),
      );
    });

    it('forwards the search term', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findAllAdmin.mockResolvedValue({ pages: [publishedPage], total: 1 });

      await request(app.getHttpServer())
        .get('/api/admin/pages?search=privacy')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(pageRepositoryMock.findAllAdmin).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'privacy' }),
      );
    });

    /**
     * TASK-428 — the contract the reorder UI stands on: absence of BOTH `page` and
     * `limit` means "return everything". Before TASK-428 the admin DTO inherited the
     * public one's `page = 1` / `limit = 20` FIELD INITIALIZERS, so the complete list was
     * unreachable and a drag on page 1 of a 42-page list would have PATCHed a 20-id
     * payload the server rightly rejects as a lost update.
     */
    it('returns the COMPLETE list when neither page nor limit is given', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findAllAdmin.mockResolvedValue({
        pages: [publishedPage, draftPage],
        total: 2,
      });

      const response = await request(app.getHttpServer())
        .get('/api/admin/pages')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(pageRepositoryMock.findAllAdmin).toHaveBeenCalledWith(
        expect.objectContaining({ page: undefined, limit: undefined }),
      );
      expect(response.body.data).toHaveLength(2);
      // One page holding everything — an honest count without inventing a page size.
      expect(response.body.meta).toEqual({ total: 2, page: 1, limit: 2, totalPages: 1 });
    });

    // `search` is declared on the ADMIN subclass only; the public /legal hub has nothing to
    // search, and `forbidNonWhitelisted` keeps that boundary mechanical.
    it('rejects ?search= on the PUBLIC page list', async () => {
      await request(app.getHttpServer()).get('/api/pages?search=privacy').expect(400);

      expect(pageRepositoryMock.findAll).not.toHaveBeenCalled();
    });
  });

  // ─── Admin mutations ──────────────────────────────────────────────────────────

  describe('admin updates / status / delete', () => {
    it('PUT updates the title and content', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findById.mockResolvedValue(publishedPage);
      pageRepositoryMock.update.mockResolvedValue({
        ...publishedPage,
        title: 'Updated',
        content: '<p>new</p>',
      });

      const response = await request(app.getHttpServer())
        .put(`/api/admin/pages/${publishedPage.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, title: 'Updated', content: '<p>new</p>' })
        .expect(200);

      expect(response.body.data).toMatchObject({ title: 'Updated', content: '<p>new</p>' });
      expect(pageRepositoryMock.update).toHaveBeenCalledWith(
        publishedPage.id,
        expect.objectContaining({ title: 'Updated' }),
        LOADED_AT,
        undefined,
      );
    });

    // TASK-2537: the token is required, and a stale one is a 409 the panel keys off.
    it('PUT answers 400 naming expectedUpdatedAt when the form sends no token', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      const response = await request(app.getHttpServer())
        .put(`/api/admin/pages/${publishedPage.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Updated' })
        .expect(400);

      expect(JSON.stringify(response.body.message)).toContain('expectedUpdatedAt');
      expect(pageRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('PUT answers 409 STALE_WRITE when the page changed since the form loaded', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findById.mockResolvedValue(publishedPage);
      pageRepositoryMock.update.mockRejectedValue(new StaleWriteException());

      const response = await request(app.getHttpServer())
        .put(`/api/admin/pages/${publishedPage.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, title: 'Updated' })
        .expect(409);

      expect(response.body.error).toBe('STALE_WRITE');
    });

    it('PATCH publish sets status = PUBLISHED', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findById.mockResolvedValue(draftPage);
      pageRepositoryMock.publish.mockResolvedValue({
        ...draftPage,
        status: 'PUBLISHED',
        isActive: true,
      });

      const response = await request(app.getHttpServer())
        .patch(`/api/admin/pages/${draftPage.id}/publish`)
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT })
        .expect(200);

      expect(response.body.data).toMatchObject({ status: 'PUBLISHED', isActive: true });
      expect(pageRepositoryMock.publish).toHaveBeenCalledWith(draftPage.id, LOADED_AT);
    });

    // (TASK-2673) a list-row action carries the row's version like any edit.
    it('PATCH publish answers 400 naming expectedUpdatedAt when the row sends no version', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      const response = await request(app.getHttpServer())
        .patch(`/api/admin/pages/${draftPage.id}/publish`)
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      expect(JSON.stringify(response.body.message)).toContain('expectedUpdatedAt');
      expect(pageRepositoryMock.publish).not.toHaveBeenCalled();
    });

    it('PATCH unpublish sets status = DRAFT', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findById.mockResolvedValue(publishedPage);
      pageRepositoryMock.unpublish.mockResolvedValue({
        ...publishedPage,
        status: 'DRAFT',
        isActive: false,
      });

      const response = await request(app.getHttpServer())
        .patch(`/api/admin/pages/${publishedPage.id}/unpublish`)
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT })
        .expect(200);

      expect(response.body.data).toMatchObject({ status: 'DRAFT', isActive: false });
    });

    it('DELETE removes the page (204) then GET by slug is 404', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findById.mockResolvedValue(publishedPage);
      pageRepositoryMock.delete.mockResolvedValue(publishedPage);

      await request(app.getHttpServer())
        .delete(`/api/admin/pages/${publishedPage.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(204);

      pageRepositoryMock.findBySlug.mockResolvedValue(null);
      await request(app.getHttpServer()).get('/api/pages/privacy-policy').expect(404);
    });

    it('PUT returns 404 for a missing page', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .put('/api/admin/pages/missing')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, title: 'X' })
        .expect(404);
    });
  });

  // ─── PATCH /api/admin/pages/reorder (TASK-428) ────────────────────────────────

  describe('PATCH /api/admin/pages/reorder', () => {
    const body = { orderedIds: [idB, idA], expectedIds: [idA, idB] };

    it('returns 401 without an auth token', async () => {
      await request(app.getHttpServer()).patch('/api/admin/pages/reorder').send(body).expect(401);
    });

    it('returns 403 for a non-admin user', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .patch('/api/admin/pages/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(403);

      expect(pageRepositoryMock.reorderAll).not.toHaveBeenCalled();
    });

    it('returns 400 when an ordered id is not a uuid', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .patch('/api/admin/pages/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send({ orderedIds: ['not-a-uuid'], expectedIds: [idA] })
        .expect(400);

      expect(pageRepositoryMock.reorderAll).not.toHaveBeenCalled();
    });

    // Route-order regression guard: `reorder` is declared BEFORE `:id`, so it must reach
    // the reorder handler — never a `:id` route with `id = 'reorder'`.
    it('is matched by the reorder handler, NOT captured as an :id route', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.reorderAll.mockResolvedValue({ pages: [publishedPage], total: 1 });

      await request(app.getHttpServer())
        .patch('/api/admin/pages/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(200);

      expect(pageRepositoryMock.reorderAll).toHaveBeenCalledTimes(1);
      expect(pageRepositoryMock.findById).not.toHaveBeenCalled();
      expect(pageRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('returns 200 with the refreshed full admin page list', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.reorderAll.mockResolvedValue({ pages: [publishedPage], total: 1 });

      const response = await request(app.getHttpServer())
        .patch('/api/admin/pages/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(200);

      expect(response.body.data[0]).toMatchObject({ slug: 'privacy-policy' });
      expect(response.body.meta).toEqual({ total: 1, page: 1, limit: 1, totalPages: 1 });
      expect(pageRepositoryMock.reorderAll).toHaveBeenCalledWith([idB, idA], [idA, idB]);
    });

    // The stable codes are the contract the admin panel keys its UA announcements off.
    it('surfaces REORDER_STALE as 409 with the stable code', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.reorderAll.mockRejectedValue(new ReorderStaleError());

      const response = await request(app.getHttpServer())
        .patch('/api/admin/pages/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(409);

      expect(response.body.error).toBe('REORDER_STALE');
    });

    it('surfaces REORDER_NOT_FOUND as 404 with the stable code', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      pageRepositoryMock.reorderAll.mockRejectedValue(new ReorderNotFoundError());

      const response = await request(app.getHttpServer())
        .patch('/api/admin/pages/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(404);

      expect(response.body.error).toBe('REORDER_NOT_FOUND');
    });
  });
});
