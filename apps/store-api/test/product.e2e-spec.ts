import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { Prisma } from '@prisma/client';
import { AppModule } from '../src/app.module';
import { AuthRepository } from '../src/auth/auth.repository';
import { UserRepository } from '../src/user/user.repository';
import { ProductRepository, ProductsNotFoundError } from '../src/product/product.repository';
import { ProductCategoryGoneError } from '../src/product/product.errors';
import { CategoryRepository } from '../src/category/category.repository';
import { PrismaService } from '../src/prisma';
import { PermissionRepository } from '../src/auth/permissions';
import { createPermissionRepositoryMock } from './permission-repository.mock';
import { createGlobalValidationPipe } from '../src/common/pipes';
import { HttpExceptionFilter } from '../src/common/filters';
import { StaleWriteException } from '../src/common/concurrency';

/**
 * E2E tests for the Product module.
 *
 * Uses mocked AuthRepository, UserRepository, ProductRepository, and PrismaService
 * to avoid requiring a real database connection. JWT tokens are generated directly
 * via JwtService to bypass the rate-limited auth endpoints.
 *
 * ThrottlerGuard is overridden with a pass-through guard to avoid
 * rate limiting issues during test execution.
 */

// Pass-through guard that allows all requests (disables rate limiting in tests)
class ThrottlerGuardPassThrough extends ThrottlerGuard {
  protected async handleRequest(): Promise<boolean> {
    return true;
  }
}

describe('ProductController (e2e)', () => {
  let app: INestApplication;
  let jwtService: JwtService;

  // Mock AuthRepository — for JWT strategy user lookup
  const authRepositoryMock = {
    findByEmail: jest.fn(),
    findById: jest.fn(),
    createUser: jest.fn(),
    findRefreshToken: jest.fn(),
    saveRefreshToken: jest.fn(),
    revokeToken: jest.fn(),
    revokeAllUserTokens: jest.fn(),
  };

  // Mock UserRepository — for user management
  const userRepositoryMock = {
    findById: jest.fn(),
    findByEmail: jest.fn(),
    findAll: jest.fn(),
    update: jest.fn(),
    deactivate: jest.fn(),
    activate: jest.fn(),
  };

  // Mock ProductRepository — for product management
  const productRepositoryMock = {
    findById: jest.fn(),
    findBySlug: jest.fn(),
    findBySku: jest.fn(),
    findBySlugWithRelations: jest.fn(),
    findAll: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    deactivate: jest.fn(),
    activate: jest.fn(),
    setActiveMany: jest.fn(),
    // TASK-427: DELETE /api/products/:id finally has a caller in the panel, so
    // the soft-delete path is exercised here too.
    softDelete: jest.fn(),
    // TASK-656: POST /api/products/:id/restore reads the tombstone and writes it back.
    findDeletedById: jest.fn(),
    restore: jest.fn(),
    // TASK-254: adminFindAll/findById/preview enrich with the derived reserved
    // aggregate; default to an empty map (no reservations) for these mocked reads.
    getReservedQtyByProductId: jest.fn().mockResolvedValue(new Map<string, number>()),
    // TASK-2573: what the publish-readiness rule judges on every show path.
    findPublishFacts: jest.fn(),
  };

  /** A product's publish facts (TASK-2573) — ready unless a field is overridden. */
  function publishFacts(id: string, overrides: Record<string, unknown> = {}) {
    return {
      id,
      name: `Product ${id}`,
      categoryId: 'category-e2e-1',
      price: new Prisma.Decimal('29.99'),
      imageCount: 1,
      category: {
        id: 'category-e2e-1',
        name: 'Phone Cases',
        isActive: true,
        ancestorsActive: true,
        parentId: null,
        deletedAt: null,
      },
      ...overrides,
    };
  }

  // Mock CategoryRepository — ProductService depends on it for the TASK-236
  // subtree rollup. `findSubtreeIds` echoes the requested id as a single-element
  // subtree so the (mocked) ProductRepository receives a well-formed id list.
  //
  // `findById`/`findBySlug` back the TASK-420 slug → id resolver (the real one
  // runs here, over these mocks). Both echo the requested key back as a resolved
  // row, so either spelling of a filter reaches the repository unchanged.
  type SlugRow = { id: string; slug: string };
  const categoryRepositoryMock = {
    findSubtreeIds: jest.fn((id: string) => Promise.resolve([id])),
    findById: jest.fn((id: string): Promise<SlugRow | null> =>
      Promise.resolve({ id, slug: `slug-of-${id}` }),
    ),
    findBySlug: jest.fn((slug: string): Promise<SlugRow | null> =>
      Promise.resolve({ id: `id-of-${slug}`, slug }),
    ),
  };

  // Mock PrismaService — prevents database connection errors
  const prismaServiceMock = {
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    user: {
      findUnique: jest.fn(),
      create: jest.fn(),
      // TASK-1830: the deleted list names who deleted each product.
      findMany: jest.fn().mockResolvedValue([]),
    },
    // TASK-1830: the action log the deleted list reads its actors from.
    auditLog: {
      findMany: jest.fn().mockResolvedValue([]),
      // TASK-2573: the bulk status route writes its own row.
      create: jest.fn().mockResolvedValue({}),
    },
    refreshToken: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    // The public PDP hydrates device compatibility (TASK-190) via the real
    // ProductDeviceCompatRepository; default to no compat rows so the detail
    // path resolves cleanly with an empty `compatibleDeviceModels`.
    productDeviceCompat: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    // TASK-2537: the admin echoes carry the section tokens, read through the real
    // spec / compat repositories — the stored spec rows and the group's positions.
    productAttributeValue: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    product: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    // TASK-420: `?brand=`/`?device=` are resolved by the REAL BrandRepository /
    // DeviceRepository (neither is overridden here), which read through this
    // mock. Echoing the requested slug back as a row keeps the filter intact all
    // the way to the (mocked) product repository.
    brand: {
      findUnique: jest.fn(({ where }: { where: { slug?: string; id?: string } }) =>
        Promise.resolve(
          where.slug
            ? { id: `id-of-${where.slug}`, slug: where.slug }
            : { id: where.id, slug: `slug-of-${where.id}` },
        ),
      ),
    },
    deviceModel: {
      // TASK-2077: the multi-slug `?device=a,b` lookup — echoes each slug back.
      findMany: jest.fn(({ where }: { where: { slug: { in: string[] } } }) =>
        Promise.resolve(where.slug.in.map((slug) => ({ id: `id-of-${slug}`, slug }))),
      ),
      findUnique: jest.fn(({ where }: { where: { slug?: string; id?: string } }) =>
        Promise.resolve(
          where.slug
            ? { id: `id-of-${where.slug}`, slug: where.slug }
            : { id: where.id, slug: `slug-of-${where.id}` },
        ),
      ),
    },
  };

  // Test data
  const testAdmin = {
    id: 'admin-e2e-1',
    email: 'e2e-admin@example.com',
    passwordHash: '$argon2id$hash',
    firstName: 'Admin',
    lastName: 'User',
    phone: null,
    role: 'ADMIN' as const,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  const testCustomer = {
    id: 'customer-e2e-1',
    email: 'e2e-customer@example.com',
    passwordHash: '$argon2id$hash',
    firstName: 'Customer',
    lastName: 'User',
    phone: null,
    role: 'CUSTOMER' as const,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  const testProduct = {
    id: 'product-e2e-1',
    name: 'iPhone 15 Pro Case — Clear MagSafe',
    slug: 'iphone-15-pro-case-clear-magsafe',
    description: 'Premium clear case with MagSafe compatibility',
    price: { toString: () => '29.99' },
    compareAtPrice: { toString: () => '39.99' },
    sku: 'IP15-PRO-CASE-CLR',
    categoryId: 'category-e2e-1',
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  const testProductWithRelations = {
    ...testProduct,
    category: { id: 'category-e2e-1', name: 'Phone Cases', slug: 'phone-cases' },
    group: null,
    images: [],
  };

  /**
   * Generate a JWT access token for a given user ID and role.
   * Bypasses the rate-limited auth register endpoint.
   */
  function generateAccessToken(userId: string, role: string): string {
    return jwtService.sign(
      { sub: userId, role },
      {
        secret: process.env.JWT_SECRET,
        expiresIn: '15m',
      },
    );
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: ['.env'],
        }),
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
      .overrideProvider(ProductRepository)
      .useValue(productRepositoryMock)
      .overrideProvider(CategoryRepository)
      .useValue(categoryRepositoryMock)
      .overrideProvider(APP_GUARD)
      .useClass(ThrottlerGuardPassThrough)
      .compile();

    app = moduleFixture.createNestApplication();
    jwtService = moduleFixture.get<JwtService>(JwtService);

    app.useGlobalPipes(createGlobalValidationPipe());
    // The production error envelope (main.ts), so a pass-through key such as the
    // PRODUCT_NOT_READY `blockers` (TASK-2573) is asserted as clients receive it.
    app.useGlobalFilters(moduleFixture.get(HttpExceptionFilter));

    app.setGlobalPrefix('api', {
      exclude: ['health'],
    });

    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  // Reset mocks between tests
  afterEach(() => {
    jest.clearAllMocks();
  });

  // ─── GET /api/products (public) ──────────────────────────────────────────────

  describe('GET /api/products', () => {
    it('should return 200 with paginated product list (no auth required)', async () => {
      productRepositoryMock.findAll.mockResolvedValue({
        products: [testProduct],
        total: 1,
      });

      const response = await request(app.getHttpServer()).get('/api/products').expect(200);

      expect(response.body).toHaveProperty('data');
      expect(response.body).toHaveProperty('meta');
      expect(response.body.meta).toHaveProperty('total');
      expect(response.body.meta).toHaveProperty('page');
      expect(response.body.meta).toHaveProperty('limit');
      expect(response.body.meta).toHaveProperty('totalPages');
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should pass query parameters for filtering', async () => {
      productRepositoryMock.findAll.mockResolvedValue({
        products: [testProduct],
        total: 1,
      });

      const response = await request(app.getHttpServer())
        .get(
          '/api/products?categoryId=550e8400-e29b-41d4-a716-446655440000&isActive=true&search=iphone&page=1&limit=10',
        )
        .expect(200);

      expect(response.body).toHaveProperty('data');
      // TASK-236: the single categoryId is resolved to its subtree id list
      // before hitting the repository (here a single-element subtree from the
      // mock). The rollup itself is proven in product-rollup.int-spec.ts.
      expect(categoryRepositoryMock.findSubtreeIds).toHaveBeenCalledWith(
        '550e8400-e29b-41d4-a716-446655440000',
      );
      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          categoryIds: ['550e8400-e29b-41d4-a716-446655440000'],
          isActive: true,
          search: 'iphone',
          page: 1,
          limit: 10,
        }),
      );
    });

    // TASK-420: the catalogue's public URL contract. A slug must reach the
    // repository as the id it names — and a slug that is not a uuid must not be
    // rejected by validation on the way, which is exactly what happened before
    // (`@IsUUID` on all three axes made `?brand=apple` a 400).
    it('accepts the slug-shaped filter params', async () => {
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });

      await request(app.getHttpServer())
        .get(
          `/api/products?category=phone-cases&brand=apple&device=iphone-15&search=task420-slugs-${Date.now()}`,
        )
        .expect(200);

      expect(categoryRepositoryMock.findBySlug).toHaveBeenCalledWith('phone-cases', {
        activeOnly: false,
      });
      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          categoryIds: ['id-of-phone-cases'],
          brandId: 'id-of-apple',
          deviceModelIds: ['id-of-iphone-15'],
        }),
      );
    });

    // TASK-2077: «усі мої пристрої» — a comma list, OR-ed into one id set.
    it('ORs a comma-separated device list', async () => {
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/products')
        .query({ device: 'iphone-15,galaxy-s24', search: `task2077-${Date.now()}` })
        .expect(200);

      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ deviceModelIds: ['id-of-galaxy-s24', 'id-of-iphone-15'] }),
      );
    });

    it('rejects a device list longer than 20 slugs with a 400', async () => {
      const slugs = Array.from({ length: 21 }, (_, i) => `model-${i}`).join(',');

      await request(app.getHttpServer()).get('/api/products').query({ device: slugs }).expect(400);
    });

    // Degrade, don't refuse: a dead catalogue link is not a client error. It is
    // also not permission to show the whole catalogue — the filter stays applied
    // and matches nothing.
    it('answers an unknown slug with an empty page, not a 400', async () => {
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });
      categoryRepositoryMock.findBySlug.mockResolvedValueOnce(null);

      const response = await request(app.getHttpServer())
        .get(`/api/products?category=no-such-category&search=task420-miss-${Date.now()}`)
        .expect(200);

      expect(response.body.data).toEqual([]);
      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          categoryIds: ['00000000-0000-0000-0000-000000000000'],
        }),
      );
    });

    // TASK-230: deactivated products leaked into the public list because the
    // service forwarded `isActive` as-is (undefined = no filter). The public
    // endpoint must be active-only whatever the caller sends. A unique search
    // term keeps these requests out of the (real) list cache shared across
    // tests — a cache HIT would skip the repository and void the assertion.
    it('forces the active-only filter when no isActive is sent (no inactive leak)', async () => {
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });

      await request(app.getHttpServer())
        .get(`/api/products?search=task230-default-${Date.now()}`)
        .expect(200);

      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: true }),
      );
    });

    it('overrides an explicit isActive=false from a public caller', async () => {
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });

      await request(app.getHttpServer())
        .get(`/api/products?isActive=false&search=task230-override-${Date.now()}`)
        .expect(200);

      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: true }),
      );
    });

    // TASK-427: the admin listing gained a tombstone filter. The DTO is shared
    // with this public endpoint, so `?deleted=true` is now a query string any
    // visitor can type — and a soft-deleted product is one whose slug and sku
    // have been mangled and handed to whatever product took its place. The
    // public service path must drop the flag, not forward it.
    it('ignores ?deleted=true from a public caller (tombstones never leak)', async () => {
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });

      await request(app.getHttpServer())
        .get(`/api/products?deleted=true&search=task427-public-${Date.now()}`)
        .expect(200);

      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ deleted: undefined, isActive: true }),
      );
    });
  });

  // ─── GET /api/products/admin/list (admin, TASK-230) ──────────────────────────

  describe('GET /api/products/admin/list', () => {
    it('should return 401 without auth token', async () => {
      await request(app.getHttpServer()).get('/api/products/admin/list').expect(401);
    });

    it('should return 403 for non-admin user', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .get('/api/products/admin/list')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    });

    it('lists ALL products (no isActive filter) for an admin by default', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findAll.mockResolvedValue({
        products: [{ ...testProduct, isActive: false }],
        total: 1,
      });

      const response = await request(app.getHttpServer())
        .get('/api/products/admin/list')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      // The literal "list" segment must route here, not into admin/:id.
      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: undefined }),
      );
      expect(response.body.data[0].isActive).toBe(false);
    });

    it('respects an explicit isActive=false filter for an admin', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/products/admin/list?isActive=false')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: false }),
      );
    });

    // ── the tombstone filter (TASK-427) ──────────────────────────────────────

    it('hides soft-deleted products unless they are asked for', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/products/admin/list')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ deleted: undefined }),
      );
    });

    it('forwards deleted=true so the operator can find what they removed', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/products/admin/list?deleted=true')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ deleted: true }),
      );
    });

    // TASK-1830 (Т8): each deleted row says WHEN (the real deletedAt) and BY WHOM (the
    // actor of the latest product.remove in the action log).
    it('answers the deleted list with deletedAt and deletedBy on every row', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      const deletedAt = new Date('2026-10-01T09:30:00.000Z');
      productRepositoryMock.findAll.mockResolvedValue({
        products: [
          { ...testProduct, id: 'gone-1', isActive: false, deletedAt },
          { ...testProduct, id: 'gone-2', isActive: false, deletedAt },
          { ...testProduct, id: 'gone-3', isActive: false, deletedAt },
        ],
        total: 3,
      });
      prismaServiceMock.auditLog.findMany.mockResolvedValueOnce([
        { entityId: 'gone-1', actorId: testAdmin.id },
        // An actor whose account is gone: on record, but with no name to show.
        { entityId: 'gone-3', actorId: 'account-gone' },
      ]);
      prismaServiceMock.user.findMany.mockResolvedValueOnce([
        { id: testAdmin.id, firstName: 'Олена', lastName: 'Коваль' },
      ]);

      const response = await request(app.getHttpServer())
        .get('/api/products/admin/list?deleted=true')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(prismaServiceMock.auditLog.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            action: 'product.remove',
            entityType: 'product',
            entityId: { in: ['gone-1', 'gone-2', 'gone-3'] },
          }),
        }),
      );
      expect(response.body.data[0]).toMatchObject({
        id: 'gone-1',
        deletedAt: deletedAt.toISOString(),
        deletedBy: { id: testAdmin.id, name: 'Олена Коваль' },
      });
      expect(response.body.data[1]).toMatchObject({ id: 'gone-2', deletedBy: null });
      // Name null, never the email the log recorded — the admin shows «співробітник».
      expect(response.body.data[2]).toMatchObject({
        id: 'gone-3',
        deletedBy: { id: 'account-gone', name: null },
      });
      expect(
        JSON.stringify(response.body.data.map((row: { deletedBy: unknown }) => row.deletedBy)),
      ).not.toContain('@');
    });

    it('answers the live list with deletedAt and deletedBy null, without reading the log', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findAll.mockResolvedValue({
        products: [{ ...testProduct, deletedAt: null }],
        total: 1,
      });
      prismaServiceMock.auditLog.findMany.mockClear();

      const response = await request(app.getHttpServer())
        .get('/api/products/admin/list')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data[0]).toMatchObject({ deletedAt: null, deletedBy: null });
      expect(prismaServiceMock.auditLog.findMany).not.toHaveBeenCalled();
    });

    // TASK-656 (Т8): through the real ValidationPipe — a class-field default on
    // `sortBy` would turn the absent value into `createdAt` before the service
    // could pick the deleted list's own default.
    it('lists the deleted products newest-deletion first by default', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/products/admin/list?deleted=true')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ deleted: true, sortBy: 'deletedAt', sortOrder: 'desc' }),
      );
    });

    it('accepts sortBy=deletedAt and keeps the live list on createdAt', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/products/admin/list?sortBy=deletedAt')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ sortBy: 'createdAt' }),
      );
    });

    // The `enableImplicitConversion` trap (TASK-150 B5): `Boolean('false')` is
    // `true`, so without the DTO's `obj[key]` transform this request would list
    // ONLY the tombstones — the exact opposite of what it says.
    it('reads deleted=false as false, not as a truthy string', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findAll.mockResolvedValue({ products: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/products/admin/list?deleted=false')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(productRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ deleted: false }),
      );
    });
  });

  // ─── GET /api/products/:slug (public) ────────────────────────────────────────

  describe('GET /api/products/:slug', () => {
    it('should return 200 with product detail for valid slug', async () => {
      productRepositoryMock.findBySlugWithRelations.mockResolvedValue(testProductWithRelations);

      const response = await request(app.getHttpServer())
        .get('/api/products/iphone-15-pro-case-clear-magsafe')
        .expect(200);

      expect(response.body).toHaveProperty('data');
      expect(response.body).toHaveProperty('category');
      expect(response.body).toHaveProperty('group');
      expect(response.body).toHaveProperty('images');
      expect(response.body.data).toHaveProperty('id');
      expect(response.body.data).toHaveProperty('name');
      expect(response.body.data).toHaveProperty('slug');
      expect(response.body.data).toHaveProperty('price');
    });

    it('should return 404 for non-existent slug', async () => {
      productRepositoryMock.findBySlugWithRelations.mockResolvedValue(null);

      await request(app.getHttpServer()).get('/api/products/nonexistent-slug').expect(404);
    });

    it('should return 404 when the repository returns null (deactivated or missing product) (TASK-145)', async () => {
      // After the guard fix, a deactivated product's slug resolves to null in the
      // repository (isActive: true filter), so the endpoint must return 404 —
      // identical to a missing slug, leaking nothing about the hidden product.
      productRepositoryMock.findBySlugWithRelations.mockResolvedValue(null);

      await request(app.getHttpServer()).get('/api/products/discontinued-case').expect(404);
    });

    it('should return 200 for an active product slug (TASK-145 regression guard)', async () => {
      productRepositoryMock.findBySlugWithRelations.mockResolvedValue(testProductWithRelations);

      const response = await request(app.getHttpServer())
        .get('/api/products/iphone-15-pro-case-clear-magsafe')
        .expect(200);

      expect(response.body).toHaveProperty('data');
      expect(response.body.data).toHaveProperty('slug');
    });
  });

  // ─── GET /api/products/admin/preview/:slug (admin) ───────────────────────────

  describe('GET /api/products/admin/preview/:slug', () => {
    const inactiveProductWithRelations = {
      ...testProduct,
      id: 'product-e2e-inactive',
      name: 'Discontinued Case',
      slug: 'discontinued-case',
      stock: 0,
      groupId: null,
      attributes: {},
      positionOrder: 0,
      isActive: false,
      category: { id: 'category-e2e-1', name: 'Phone Cases', slug: 'phone-cases' },
      group: null,
      images: [],
    };

    it('should return 401 without auth token', async () => {
      await request(app.getHttpServer())
        .get('/api/products/admin/preview/discontinued-case')
        .expect(401);
    });

    it('should return 403 for non-admin user', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .get('/api/products/admin/preview/discontinued-case')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    });

    it('should return 200 with full detail for a deactivated product (admin)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findBySlugWithRelations.mockResolvedValue(inactiveProductWithRelations);

      const response = await request(app.getHttpServer())
        .get('/api/products/admin/preview/discontinued-case')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body).toHaveProperty('data');
      expect(response.body).toHaveProperty('category');
      expect(response.body).toHaveProperty('group');
      expect(response.body).toHaveProperty('images');
      expect(response.body.data.slug).toBe('discontinued-case');
      expect(response.body.data.isActive).toBe(false);
      // The "preview" string must route to this handler, not to admin/:id.
      expect(productRepositoryMock.findBySlugWithRelations).toHaveBeenCalledWith(
        'discontinued-case',
        {
          activeOnly: false,
        },
      );
    });

    it('should return 404 when the repository returns null (admin)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findBySlugWithRelations.mockResolvedValue(null);

      await request(app.getHttpServer())
        .get('/api/products/admin/preview/missing-slug')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });
  });

  // ─── POST /api/products (admin) ──────────────────────────────────────────────

  describe('POST /api/products', () => {
    it('should return 401 without auth token', async () => {
      await request(app.getHttpServer())
        .post('/api/products')
        .send({
          name: 'New Product',
          price: 29.99,
          categoryId: 'category-uuid-1',
        })
        .expect(401);
    });

    it('should return 403 for non-admin user', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .post('/api/products')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'New Product',
          price: 29.99,
          categoryId: 'category-uuid-1',
        })
        .expect(403);
    });

    it('should create a product and return 201 for admin', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findBySlug.mockResolvedValue(null);
      productRepositoryMock.create.mockResolvedValue(testProduct);

      const response = await request(app.getHttpServer())
        .post('/api/products')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'iPhone 15 Pro Case — Clear MagSafe',
          slug: 'iphone-15-pro-case-clear-magsafe',
          price: 29.99,
          compareAtPrice: 39.99,
          sku: 'IP15-PRO-CASE-CLR',
          categoryId: '550e8400-e29b-41d4-a716-446655440000',
        })
        .expect(201);

      expect(response.body).toHaveProperty('data');
      expect(response.body.data).toHaveProperty('id');
      expect(response.body.data).toHaveProperty('name');
      expect(response.body.data).toHaveProperty('slug');
    });

    it('accepts and persists metaTitle/metaDescription (TASK-241)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findBySlug.mockResolvedValue(null);
      productRepositoryMock.create.mockResolvedValue({
        ...testProduct,
        metaTitle: 'Clear MagSafe Case | Store',
        metaDescription: 'MagSafe-ready clear case for iPhone 15 Pro.',
      });

      const response = await request(app.getHttpServer())
        .post('/api/products')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'iPhone 15 Pro Case — Clear MagSafe',
          slug: 'iphone-15-pro-case-clear-magsafe',
          price: 29.99,
          categoryId: '550e8400-e29b-41d4-a716-446655440000',
          metaTitle: 'Clear MagSafe Case | Store',
          metaDescription: 'MagSafe-ready clear case for iPhone 15 Pro.',
        })
        .expect(201);

      expect(productRepositoryMock.create).toHaveBeenCalledWith(
        expect.objectContaining({
          metaTitle: 'Clear MagSafe Case | Store',
          metaDescription: 'MagSafe-ready clear case for iPhone 15 Pro.',
        }),
      );
      expect(response.body.data.metaTitle).toBe('Clear MagSafe Case | Store');
      expect(response.body.data.metaDescription).toBe(
        'MagSafe-ready clear case for iPhone 15 Pro.',
      );
    });

    it('should return 409 when slug is already taken', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findBySlug.mockResolvedValue(testProduct);

      await request(app.getHttpServer())
        .post('/api/products')
        .set('Authorization', `Bearer ${token}`)
        .send({
          name: 'Duplicate Product',
          slug: 'iphone-15-pro-case-clear-magsafe',
          price: 19.99,
          categoryId: '550e8400-e29b-41d4-a716-446655440000',
        })
        .expect(409);
    });

    it('should return 400 when required fields are missing', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .post('/api/products')
        .set('Authorization', `Bearer ${token}`)
        .send({ description: 'Missing required fields' })
        .expect(400);
    });
  });

  // ─── PUT /api/products/:id (admin) ───────────────────────────────────────────

  describe('PUT /api/products/:id', () => {
    // TASK-2537: every save echoes the updatedAt its form loaded.
    const LOADED_AT = '2026-01-01T00:00:00.000Z';

    it('should return 401 without auth token', async () => {
      await request(app.getHttpServer())
        .put('/api/products/product-e2e-1')
        .send({ expectedUpdatedAt: LOADED_AT, name: 'Updated Name' })
        .expect(401);
    });

    it('should return 403 for non-admin user', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .put('/api/products/product-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, name: 'Updated Name' })
        .expect(403);
    });

    it('should update a product and return updated product for admin', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findById.mockResolvedValue(testProduct);
      productRepositoryMock.update.mockResolvedValue({
        ...testProduct,
        name: 'Updated Product Name',
        updatedAt: new Date('2026-05-05T12:00:00.000Z'),
      });

      const response = await request(app.getHttpServer())
        .put('/api/products/product-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, name: 'Updated Product Name' })
        .expect(200);

      expect(response.body).toHaveProperty('data');
      expect(response.body.data.name).toBe('Updated Product Name');
    });

    it('should return 404 when product is not found', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .put('/api/products/nonexistent-id')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, name: 'Updated Name' })
        .expect(404);
    });

    it('should return 409 when updating slug to one already taken', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findById.mockResolvedValue(testProduct);
      productRepositoryMock.findBySlug.mockResolvedValue({
        ...testProduct,
        id: 'other-product-id',
        slug: 'taken-slug',
      });

      await request(app.getHttpServer())
        .put('/api/products/product-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, slug: 'taken-slug' })
        .expect(409);
    });

    // TASK-397. The admin form round-trips the ids it was given: it reads
    // categoryId/groupId/brandId out of the product it just fetched and sends
    // them straight back. When the DTO pinned `@IsUUID(4)` any row whose id was
    // not specifically a v4 — every seeded ProductGroup, because the seed's
    // `deterministicUuid` never set the version nibble — made "save" answer 400
    // with no way for the operator to save the product at all.
    //
    // The pin is now `'loose'` at all 33 `@IsUUID` sites, not the `'all'` default:
    // `'all'` still demands a version nibble in `[1-8]` and a variant in `[89ab]`
    // (node_modules/validator/lib/isUUID.js), and only 11% of the ids the old seed
    // wrote satisfy that — so `'all'` would have left the 400 in place on the
    // database as it stands today. `SEED_SHAPED_GROUP_ID` below is deliberately
    // outside `[1-8]`/`[89ab]`: it passes `'loose'` and fails `'all'`.
    const SEED_SHAPED_GROUP_ID = 'aaaaaaaa-bbbb-0ccc-0ddd-eeeeeeeeeeee';

    it('accepts a non-v4 groupId that already exists in the database (TASK-397)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      // A well-formed UUID whose version nibble is 1, not 4.
      const nonV4GroupId = '11f6ad8e-c52a-11d4-abaa-fd7c3b516503';

      productRepositoryMock.findById.mockResolvedValue({
        ...testProduct,
        groupId: nonV4GroupId,
      });
      productRepositoryMock.update.mockResolvedValue({
        ...testProduct,
        groupId: nonV4GroupId,
        name: 'Updated Product Name',
      });

      const response = await request(app.getHttpServer())
        .put('/api/products/product-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, name: 'Updated Product Name', groupId: nonV4GroupId })
        .expect(200);

      expect(response.body.data.name).toBe('Updated Product Name');
      // Read positionally rather than with toHaveBeenCalledWith: the service
      // passes a third `slugRename` argument, so a two-argument expectation would
      // fail on the arity instead of on the id under test.
      const [updatedId, updatePayload] = productRepositoryMock.update.mock.calls[0] as [
        string,
        Record<string, unknown>,
      ];
      expect(updatedId).toBe('product-e2e-1');
      expect(updatePayload).toEqual(expect.objectContaining({ groupId: nonV4GroupId }));
    });

    it('accepts a seed-shaped groupId whose version nibble is outside [1-8] (TASK-397)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findById.mockResolvedValue({
        ...testProduct,
        groupId: SEED_SHAPED_GROUP_ID,
      });
      productRepositoryMock.update.mockResolvedValue({
        ...testProduct,
        groupId: SEED_SHAPED_GROUP_ID,
        name: 'Updated Product Name',
      });

      const response = await request(app.getHttpServer())
        .put('/api/products/product-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({
          expectedUpdatedAt: LOADED_AT,
          name: 'Updated Product Name',
          groupId: SEED_SHAPED_GROUP_ID,
        })
        .expect(200);

      expect(response.body.data.name).toBe('Updated Product Name');
      const [, updatePayload] = productRepositoryMock.update.mock.calls[0] as [
        string,
        Record<string, unknown>,
      ];
      expect(updatePayload).toEqual(expect.objectContaining({ groupId: SEED_SHAPED_GROUP_ID }));
    });

    // The second half of the TASK-397 acceptance run: "lower the quantity and
    // save". It is the same PUT with the same round-tripped groupId, so it failed
    // for the same reason — worth its own case because stock is what the operator
    // actually edits day to day.
    it('saves a lower stock alongside the seed-shaped groupId (TASK-397)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findById.mockResolvedValue({
        ...testProduct,
        groupId: SEED_SHAPED_GROUP_ID,
        stock: 12,
      });
      productRepositoryMock.update.mockResolvedValue({
        ...testProduct,
        groupId: SEED_SHAPED_GROUP_ID,
        stock: 3,
      });

      const response = await request(app.getHttpServer())
        .put('/api/products/product-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({
          expectedUpdatedAt: LOADED_AT,
          stock: 3,
          expectedStock: 12,
          groupId: SEED_SHAPED_GROUP_ID,
        })
        .expect(200);

      expect(response.body.data.stock).toBe(3);
      const [, updatePayload] = productRepositoryMock.update.mock.calls[0] as [
        string,
        Record<string, unknown>,
      ];
      // TASK-2704: the stock the form loaded travels to the repository's guard.
      expect(updatePayload).toEqual(
        expect.objectContaining({ stock: 3, expectedStock: 12, groupId: SEED_SHAPED_GROUP_ID }),
      );
    });

    // TASK-2704: a sale no longer moves `updatedAt`, so a stock write without the stock
    // it started from could silently undo a sale — refused before it reaches the service.
    it('refuses a stock write without expectedStock — 400 on that field (TASK-2704)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      const response = await request(app.getHttpServer())
        .put('/api/products/product-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, stock: 3 })
        .expect(400);

      expect(response.body.fieldErrors).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'expectedStock' })]),
      );
      expect(productRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('still rejects an id that is not a UUID at all (TASK-397)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findById.mockResolvedValue(testProduct);

      const response = await request(app.getHttpServer())
        .put('/api/products/product-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, groupId: 'not-a-uuid' })
        .expect(400);

      expect(JSON.stringify(response.body.message)).toContain('Group ID must be a valid UUID');
      expect(productRepositoryMock.update).not.toHaveBeenCalled();
    });

    // TASK-2537 — the version token over HTTP. The guarded write itself is proven
    // against Postgres in product-stale-write.int-spec.ts.
    it('refuses a save without expectedUpdatedAt — 400 naming the field, nothing written', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findById.mockResolvedValue(testProduct);

      const response = await request(app.getHttpServer())
        .put('/api/products/product-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Updated Name' })
        .expect(400);

      expect(JSON.stringify(response.body.message)).toContain('expectedUpdatedAt');
      expect(productRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('forwards the token and answers a stale save with 409 STALE_WRITE', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findById.mockResolvedValue(testProduct);
      productRepositoryMock.update.mockRejectedValue(new StaleWriteException());

      const response = await request(app.getHttpServer())
        .put('/api/products/product-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, name: 'Updated Name' })
        .expect(409);

      expect(response.body.error).toBe('STALE_WRITE');
      const [, payload, , forwarded] = productRepositoryMock.update.mock.calls[0] as unknown[];
      expect(payload).not.toHaveProperty('expectedUpdatedAt');
      expect(forwarded).toBe(LOADED_AT);
    });
  });

  // ─── The section saves carry their own version (TASK-2537) ──────────────────

  describe('PUT specs / device-compat / group device-compat without expectedVersion', () => {
    it.each([
      ['/api/products/product-e2e-1/specs', { specs: [] }],
      ['/api/products/product-e2e-1/device-compat', { deviceModelIds: [] }],
      [
        '/api/products/group/aaaaaaaa-bbbb-0ccc-0ddd-eeeeeeeeeeee/device-compat',
        { deviceModelIds: [] },
      ],
    ])('%s answers 400 naming expectedVersion', async (url, body) => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      const response = await request(app.getHttpServer())
        .put(url)
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(400);

      expect(JSON.stringify(response.body.message)).toContain('expectedVersion');
    });
  });

  // ─── PATCH /api/products/:id/deactivate (admin) ─────────────────────────────

  // ─── PATCH /api/products/status (bulk, admin, TASK-355) ─────────────────────

  describe('PATCH /api/products/status', () => {
    const bulkUrl = '/api/products/status';

    it('is not shadowed by the :id routes — `status` reaches the bulk handler', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.setActiveMany.mockResolvedValue([
        { id: '11111111-1111-4111-8111-111111111111', slug: 'a', isActive: false },
      ]);

      const response = await request(app.getHttpServer())
        .patch(bulkUrl)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids: ['11111111-1111-4111-8111-111111111111'], isActive: false })
        .expect(200);

      expect(response.body.data.updatedCount).toBe(1);
      expect(productRepositoryMock.setActiveMany).toHaveBeenCalled();
    });

    it('returns 401 without a token', async () => {
      await request(app.getHttpServer())
        .patch(bulkUrl)
        .send({ ids: ['11111111-1111-4111-8111-111111111111'], isActive: true })
        .expect(401);
    });

    it('returns 403 for a customer', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .patch(bulkUrl)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids: ['11111111-1111-4111-8111-111111111111'], isActive: true })
        .expect(403);
    });

    it('rejects an empty id list rather than writing nothing silently', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .patch(bulkUrl)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids: [], isActive: true })
        .expect(400);

      expect(productRepositoryMock.setActiveMany).not.toHaveBeenCalled();
    });

    it('rejects a repeated id instead of 404ing on a product that exists', async () => {
      // Prisma's `id: { in: }` collapses duplicates, so the repository's
      // found-vs-asked count check would read `[X, X]` as one missing id and
      // abort the whole batch with a 404 that names no ids at all.
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      const id = '11111111-1111-4111-8111-111111111111';

      await request(app.getHttpServer())
        .patch(bulkUrl)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids: [id, id], isActive: true })
        .expect(400);

      expect(productRepositoryMock.setActiveMany).not.toHaveBeenCalled();
    });

    it('rejects non-UUID ids', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .patch(bulkUrl)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids: ['not-a-uuid'], isActive: true })
        .expect(400);

      expect(productRepositoryMock.setActiveMany).not.toHaveBeenCalled();
    });

    it('rejects an unknown id with 404 — the batch is all-or-nothing', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.setActiveMany.mockRejectedValue(
        new ProductsNotFoundError(['22222222-2222-4222-8222-222222222222']),
      );

      await request(app.getHttpServer())
        .patch(bulkUrl)
        .set('Authorization', `Bearer ${token}`)
        .send({
          ids: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'],
          isActive: false,
        })
        .expect(404);
    });

    it('rejects an unexpected extra field (global forbidNonWhitelisted)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .patch(bulkUrl)
        .set('Authorization', `Bearer ${token}`)
        .send({
          ids: ['11111111-1111-4111-8111-111111111111'],
          isActive: true,
          cascade: true,
        })
        .expect(400);
    });

    // TASK-2573: a bulk show writes the ready products and reports the rest.
    it('shows only the ready products and returns the others as skipped', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      const ready = '11111111-1111-4111-8111-111111111111';
      const noPhoto = '22222222-2222-4222-8222-222222222222';
      productRepositoryMock.findPublishFacts.mockResolvedValue([
        publishFacts(ready),
        publishFacts(noPhoto, { name: 'No photo', imageCount: 0 }),
      ]);
      productRepositoryMock.setActiveMany.mockResolvedValue([
        { id: ready, slug: 'a', isActive: true },
      ]);

      const response = await request(app.getHttpServer())
        .patch(bulkUrl)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids: [ready, noPhoto], isActive: true })
        .expect(200);

      expect(response.body.data).toEqual({
        updatedCount: 1,
        skipped: [{ id: noPhoto, name: 'No photo', blockers: ['photo'] }],
      });
      expect(productRepositoryMock.setActiveMany).toHaveBeenCalledWith([ready], true);
    });

    it('logs the products actually shown and the skipped ones — one row, not the request body', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      const ready = '11111111-1111-4111-8111-111111111111';
      const noPhoto = '22222222-2222-4222-8222-222222222222';
      productRepositoryMock.findPublishFacts.mockResolvedValue([
        publishFacts(ready),
        publishFacts(noPhoto, { name: 'No photo', imageCount: 0 }),
      ]);
      productRepositoryMock.setActiveMany.mockResolvedValue([
        { id: ready, slug: 'a', isActive: true },
      ]);
      prismaServiceMock.auditLog.create.mockClear();

      await request(app.getHttpServer())
        .patch(bulkUrl)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids: [ready, noPhoto], isActive: true })
        .expect(200);

      expect(prismaServiceMock.auditLog.create).toHaveBeenCalledTimes(1);
      const row = prismaServiceMock.auditLog.create.mock.calls[0][0].data;
      expect(row.action).toBe('product.setStatusMany');
      expect(row.diff).toEqual({
        ids: { to: [ready] },
        isActive: { to: true },
        skipped: { to: [{ id: noPhoto, blockers: 'photo' }] },
      });
    });
  });

  /** The `updatedAt` a list row was loaded with (TASK-2673). */
  const ROW_LOADED_AT = '2026-01-01T00:00:00.000Z';

  describe('PATCH /api/products/:id/deactivate', () => {
    it('should return 401 without auth token', async () => {
      await request(app.getHttpServer()).patch('/api/products/some-id/deactivate').expect(401);
    });

    it('should return 403 for non-admin user', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .patch('/api/products/some-id/deactivate')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    });

    it('should deactivate product and return updated product for admin', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findById.mockResolvedValue({
        ...testProduct,
        id: 'product-to-deactivate',
        isActive: true,
      });
      productRepositoryMock.deactivate.mockResolvedValue({
        ...testProduct,
        id: 'product-to-deactivate',
        isActive: false,
      });

      const response = await request(app.getHttpServer())
        .patch('/api/products/product-to-deactivate/deactivate')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ROW_LOADED_AT })
        .expect(200);

      expect(response.body).toHaveProperty('data');
      expect(response.body.data.isActive).toBe(false);
      // TASK-2673: the list row's version reaches the guarded write.
      expect(productRepositoryMock.deactivate).toHaveBeenCalledWith(
        'product-to-deactivate',
        ROW_LOADED_AT,
      );
    });

    it('should return 404 when deactivating non-existent product', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .patch('/api/products/nonexistent-id/deactivate')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ROW_LOADED_AT })
        .expect(404);
    });
  });

  // ─── PATCH /api/products/:id/activate (admin) ───────────────────────────────

  // ─── GET /api/products/:id/publish-state (admin, TASK-2573) ─────────────────
  describe('GET /api/products/:id/publish-state', () => {
    const url = '/api/products/product-e2e-1/publish-state';

    it('returns the blockers and the hiding category (none) for products:read', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findPublishFacts.mockResolvedValue([
        publishFacts('product-e2e-1', { imageCount: 0 }),
      ]);

      const response = await request(app.getHttpServer())
        .get(url)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body).toEqual({ data: { blockers: ['photo'], hiddenByCategory: null } });
      expect(productRepositoryMock.findPublishFacts).toHaveBeenCalledWith(['product-e2e-1']);
    });

    it('names the category that hides an active product (TASK-2574)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findPublishFacts.mockResolvedValue([
        publishFacts('product-e2e-1', {
          category: {
            id: 'category-e2e-1',
            name: 'Phone Cases',
            isActive: false,
            ancestorsActive: true,
            parentId: null,
            deletedAt: null,
          },
        }),
      ]);

      const response = await request(app.getHttpServer())
        .get(url)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data).toEqual({
        blockers: [],
        hiddenByCategory: { id: 'category-e2e-1', name: 'Phone Cases' },
      });
    });

    it('answers 404 for an unknown or deleted product', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findPublishFacts.mockResolvedValue([]);

      await request(app.getHttpServer())
        .get(url)
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });

    it('returns 403 for a staff member without products:read', async () => {
      const token = generateAccessToken('manager-e2e-1', 'MANAGER');

      await request(app.getHttpServer())
        .get(url)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);

      expect(productRepositoryMock.findPublishFacts).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /api/products/:id/activate', () => {
    it('should return 401 without auth token', async () => {
      await request(app.getHttpServer()).patch('/api/products/some-id/activate').expect(401);
    });

    it('should return 403 for non-admin user', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .patch('/api/products/some-id/activate')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    });

    it('should activate product and return updated product for admin', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findById.mockResolvedValue({
        ...testProduct,
        id: 'product-to-activate',
        isActive: false,
      });
      // A ready product (TASK-2573): a photo and a price above zero.
      productRepositoryMock.findPublishFacts.mockResolvedValue([
        publishFacts('product-to-activate'),
      ]);
      productRepositoryMock.activate.mockResolvedValue({
        ...testProduct,
        id: 'product-to-activate',
        isActive: true,
      });

      const response = await request(app.getHttpServer())
        .patch('/api/products/product-to-activate/activate')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ROW_LOADED_AT })
        .expect(200);

      expect(response.body).toHaveProperty('data');
      expect(response.body.data.isActive).toBe(true);
    });

    it('answers 400 PRODUCT_NOT_READY with the blockers for a product not ready', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findById.mockResolvedValue({
        ...testProduct,
        id: 'product-not-ready',
        isActive: false,
      });
      productRepositoryMock.findPublishFacts.mockResolvedValue([
        publishFacts('product-not-ready', { price: new Prisma.Decimal('0'), imageCount: 0 }),
      ]);

      const response = await request(app.getHttpServer())
        .patch('/api/products/product-not-ready/activate')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ROW_LOADED_AT })
        .expect(400);

      expect(response.body).toMatchObject({
        statusCode: 400,
        error: 'PRODUCT_NOT_READY',
        blockers: ['price', 'photo'],
      });
      expect(productRepositoryMock.activate).not.toHaveBeenCalled();
    });

    it('should return 404 when activating non-existent product', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      productRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .patch('/api/products/nonexistent-id/activate')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ROW_LOADED_AT })
        .expect(404);
    });
  });

  // ─── DELETE /api/products/:id (admin, soft delete) ───────────────────────────
  //
  // The route has existed since TASK-140 and had no caller and no e2e case:
  // TASK-427 gave the admin panel a delete button, so the contract it now
  // depends on is pinned here — 204 with no body, a tombstone stamped through
  // `softDelete` with BOTH unique columns mangled, and 404 rather than a silent
  // success on an id that is already gone.
  describe('DELETE /api/products/:id', () => {
    it('should return 401 without auth token', async () => {
      await request(app.getHttpServer()).delete('/api/products/product-e2e-1').expect(401);
    });

    it('should return 403 for non-admin user', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .delete('/api/products/product-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    });

    it('soft-deletes with a mangled slug AND sku, and answers 204 with no body', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findById.mockResolvedValue(testProduct);
      productRepositoryMock.softDelete.mockResolvedValue({
        ...testProduct,
        isActive: false,
        slug: `deleted:${testProduct.id}:${testProduct.slug}`,
        sku: `deleted:${testProduct.id}:${testProduct.sku}`,
        deletedAt: new Date('2026-09-12T10:00:00.000Z'),
      });

      const response = await request(app.getHttpServer())
        .delete(`/api/products/${testProduct.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(204);

      expect(response.body).toEqual({});
      expect(productRepositoryMock.softDelete).toHaveBeenCalledWith(
        testProduct.id,
        `deleted:${testProduct.id}:${testProduct.slug}`,
        `deleted:${testProduct.id}:${testProduct.sku}`,
      );
    });

    it('should return 404 for an unknown or already deleted product', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .delete('/api/products/nonexistent-id')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);

      expect(productRepositoryMock.softDelete).not.toHaveBeenCalled();
    });
  });

  // ─── POST /api/products/:id/restore (admin, TASK-656) ────────────────────────
  //
  // The inverse of DELETE, under the same `products:delete` key. The product comes
  // back HIDDEN on its native slug/SKU; a slot a live product now holds is a 409
  // whose `error` names the field, and nothing is written.
  describe('POST /api/products/:id/restore', () => {
    const prefix = `deleted:${testProduct.id}:`;
    const tombstone = {
      ...testProduct,
      isActive: false,
      slug: `${prefix}${testProduct.slug}`,
      sku: `${prefix}${testProduct.sku}`,
      deletedAt: new Date('2026-09-12T10:00:00.000Z'),
    };
    const liveHolder = { ...testProduct, id: 'product-e2e-new' };

    beforeEach(() => {
      productRepositoryMock.findDeletedById.mockResolvedValue(tombstone);
      productRepositoryMock.findBySlug.mockResolvedValue(null);
      productRepositoryMock.findBySku.mockResolvedValue(null);
      productRepositoryMock.restore.mockImplementation(
        (id: string, slug: string, sku: string | null) =>
          Promise.resolve({ ...tombstone, id, slug, sku, isActive: false, deletedAt: null }),
      );
    });

    it('should return 401 without auth token', async () => {
      await request(app.getHttpServer())
        .post(`/api/products/${testProduct.id}/restore`)
        .send({})
        .expect(401);
    });

    it('should return 403 for a customer', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .post(`/api/products/${testProduct.id}/restore`)
        .set('Authorization', `Bearer ${token}`)
        .send({})
        .expect(403);
    });

    it('should return 403 for a manager without products:delete', async () => {
      const token = generateAccessToken('manager-e2e-1', 'MANAGER');

      await request(app.getHttpServer())
        .post(`/api/products/${testProduct.id}/restore`)
        .set('Authorization', `Bearer ${token}`)
        .send({})
        .expect(403);

      expect(productRepositoryMock.restore).not.toHaveBeenCalled();
    });

    it('restores hidden on the native slug and sku, answering 200 { data }', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      const response = await request(app.getHttpServer())
        .post(`/api/products/${testProduct.id}/restore`)
        .set('Authorization', `Bearer ${token}`)
        .send({})
        .expect(200);

      expect(productRepositoryMock.restore).toHaveBeenCalledWith(
        testProduct.id,
        testProduct.slug,
        testProduct.sku,
        testProduct.slug, // the native slug (TASK-1828)
      );
      expect(response.body.data).toMatchObject({
        id: testProduct.id,
        slug: testProduct.slug,
        sku: testProduct.sku,
        isActive: false,
      });
      expect(response.body.data).not.toHaveProperty('deletedAt');
    });

    it('accepts a request with no body at all', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .post(`/api/products/${testProduct.id}/restore`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
    });

    it('should return 404 for a live or unknown id, writing nothing', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findDeletedById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .post('/api/products/nonexistent-id/restore')
        .set('Authorization', `Bearer ${token}`)
        .send({})
        .expect(404);

      expect(productRepositoryMock.restore).not.toHaveBeenCalled();
    });

    it.each([
      ['slug', true, false, 'PRODUCT_SLUG_CONFLICT'],
      ['sku', false, true, 'PRODUCT_SKU_CONFLICT'],
      ['slug and sku', true, true, 'PRODUCT_SLUG_SKU_CONFLICT'],
    ])(
      'should return 409 naming the taken %s and leave the product deleted',
      async (_label, slugTaken, skuTaken, code) => {
        const token = generateAccessToken(testAdmin.id, 'ADMIN');
        productRepositoryMock.findBySlug.mockResolvedValue(slugTaken ? liveHolder : null);
        productRepositoryMock.findBySku.mockResolvedValue(skuTaken ? liveHolder : null);

        const response = await request(app.getHttpServer())
          .post(`/api/products/${testProduct.id}/restore`)
          .set('Authorization', `Bearer ${token}`)
          .send({})
          .expect(409);

        expect(response.body.error).toBe(code);
        expect(productRepositoryMock.restore).not.toHaveBeenCalled();
      },
    );

    it('restores on a new slug sent after a 409', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.findBySlug.mockImplementation((slug: string) =>
        Promise.resolve(slug === testProduct.slug ? liveHolder : null),
      );

      const response = await request(app.getHttpServer())
        .post(`/api/products/${testProduct.id}/restore`)
        .set('Authorization', `Bearer ${token}`)
        .send({ slug: `${testProduct.slug}-2` })
        .expect(200);

      expect(productRepositoryMock.restore).toHaveBeenCalledWith(
        testProduct.id,
        `${testProduct.slug}-2`,
        testProduct.sku,
        testProduct.slug, // native → new is redirected (TASK-1828)
      );
      expect(response.body.data.slug).toBe(`${testProduct.slug}-2`);
    });

    // TASK-1831: the category is gone — a stable code instead of a bare 400 the
    // dialog had to interpret from the status and an empty body.
    it('should return 400 PRODUCT_CATEGORY_GONE when the category is deleted (early check)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      categoryRepositoryMock.findById.mockResolvedValueOnce(null);

      const response = await request(app.getHttpServer())
        .post(`/api/products/${testProduct.id}/restore`)
        .set('Authorization', `Bearer ${token}`)
        .send({})
        .expect(400);

      expect(response.body).toMatchObject({
        error: 'PRODUCT_CATEGORY_GONE',
        message: 'Category not found',
      });
      expect(productRepositoryMock.restore).not.toHaveBeenCalled();
    });

    it('should return the same 400 PRODUCT_CATEGORY_GONE from the under-lock check', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      productRepositoryMock.restore.mockRejectedValueOnce(new ProductCategoryGoneError());

      const response = await request(app.getHttpServer())
        .post(`/api/products/${testProduct.id}/restore`)
        .set('Authorization', `Bearer ${token}`)
        .send({})
        .expect(400);

      expect(response.body).toHaveProperty('error', 'PRODUCT_CATEGORY_GONE');
    });

    it('should return 400 for a malformed slug or an unknown field', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .post(`/api/products/${testProduct.id}/restore`)
        .set('Authorization', `Bearer ${token}`)
        .send({ slug: 'Not A Slug' })
        .expect(400);
      await request(app.getHttpServer())
        .post(`/api/products/${testProduct.id}/restore`)
        .set('Authorization', `Bearer ${token}`)
        .send({ isActive: true })
        .expect(400);

      expect(productRepositoryMock.restore).not.toHaveBeenCalled();
    });
  });
});
