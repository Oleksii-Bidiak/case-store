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
import { FaqRepository } from '../src/faq/faq.repository';
import {
  ReorderDuplicateIdError,
  ReorderNotFoundError,
  ReorderStaleError,
} from '../src/common/reorder';
import { PrismaService } from '../src/prisma';
import { StaleWriteException } from '../src/common/concurrency';
import { PermissionRepository } from '../src/auth/permissions';
import { createPermissionRepositoryMock } from './permission-repository.mock';
import { createGlobalValidationPipe } from '../src/common/pipes';

/** TASK-2537: every admin edit echoes the `updatedAt` its form loaded. */
const LOADED_AT = '2026-01-01T00:00:00.000Z';

/**
 * E2E tests for the FAQ module (TASK-242).
 *
 * Mirrors seo-settings.e2e-spec.ts: mocks AuthRepository, UserRepository,
 * FaqRepository, and PrismaService so no real database is required. JWT tokens
 * are minted directly via JwtService to bypass the rate-limited auth endpoints.
 */

class ThrottlerGuardPassThrough extends ThrottlerGuard {
  protected async handleRequest(): Promise<boolean> {
    return true;
  }
}

describe('FAQ (e2e)', () => {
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

  const faqRepositoryMock = {
    findAllActive: jest.fn(),
    findAllAdmin: jest.fn(),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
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

  const faqRow = {
    id: 'faq-e2e-1',
    question: 'Скільки коштує доставка?',
    answer: 'Безкоштовно від 1 000 ₴.',
    sortOrder: 0,
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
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
      .overrideProvider(FaqRepository)
      .useValue(faqRepositoryMock)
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

  // ─── Public endpoint ──────────────────────────────────────────────────────────

  describe('GET /api/faq', () => {
    it('returns active FAQ items', async () => {
      faqRepositoryMock.findAllActive.mockResolvedValue([faqRow]);

      const response = await request(app.getHttpServer()).get('/api/faq').expect(200);

      expect(response.body.data).toHaveLength(1);
      expect(response.body.data[0]).toMatchObject({
        question: 'Скільки коштує доставка?',
        isActive: true,
        sortOrder: 0,
      });
    });

    it('returns an empty list when there are no active items', async () => {
      faqRepositoryMock.findAllActive.mockResolvedValue([]);

      const response = await request(app.getHttpServer()).get('/api/faq').expect(200);

      expect(response.body.data).toEqual([]);
    });
  });

  // ─── Admin guard ──────────────────────────────────────────────────────────────

  describe('admin FAQ (auth)', () => {
    it('returns 401 without a token', async () => {
      await request(app.getHttpServer()).get('/api/admin/faq').expect(401);
    });

    it('returns 403 for a customer token', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .post('/api/admin/faq')
        .set('Authorization', `Bearer ${token}`)
        .send({ question: 'Q', answer: 'A' })
        .expect(403);
    });
  });

  // ─── Admin CRUD ────────────────────────────────────────────────────────────────

  describe('admin FAQ CRUD (admin)', () => {
    it('lists all items (any status)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.findAllAdmin.mockResolvedValue({
        items: [faqRow, { ...faqRow, id: 'faq-e2e-2', isActive: false }],
        total: 2,
      });

      const response = await request(app.getHttpServer())
        .get('/api/admin/faq')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data).toHaveLength(2);
      // TASK-357: the default (unpaginated) response reports the whole list as one page,
      // so the panel gets a truthful count without asking for pages.
      expect(response.body.meta).toEqual({ total: 2, page: 1, limit: 2, totalPages: 1 });
    });

    it('forwards page, limit and search to the repository', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.findAllAdmin.mockResolvedValue({ items: [faqRow], total: 25 });

      const response = await request(app.getHttpServer())
        .get('/api/admin/faq?page=3&limit=10&search=dostavka')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(faqRepositoryMock.findAllAdmin).toHaveBeenCalledWith({
        page: 3,
        limit: 10,
        search: 'dostavka',
      });
      expect(response.body.meta).toEqual({ total: 25, page: 3, limit: 10, totalPages: 3 });
    });

    it('rejects limit above the cap with a 400 rather than clamping it silently', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .get('/api/admin/faq?limit=500')
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      expect(faqRepositoryMock.findAllAdmin).not.toHaveBeenCalled();
    });

    // The storefront renders the COMPLETE active FAQ (/info hub + PDP FAQPage JSON-LD).
    // The new query DTO is bound to the ADMIN route only, and the public handler declares
    // no `@Query()` at all — so a stray `?page=` reaches nothing and the public read still
    // returns everything. This is the proof the storefront path is untouched.
    it('leaves the PUBLIC FAQ route unpaginated — a stray ?page= changes nothing', async () => {
      faqRepositoryMock.findAllActive.mockResolvedValue([faqRow]);

      const response = await request(app.getHttpServer()).get('/api/faq?page=2').expect(200);

      expect(response.body.data).toHaveLength(1);
      expect(response.body.meta).toBeUndefined();
      expect(faqRepositoryMock.findAllActive).toHaveBeenCalledWith();
    });

    it('creates an item and returns the created entity', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      const body = { question: 'Нове питання?', answer: 'Нова відповідь.', sortOrder: 2 };
      faqRepositoryMock.create.mockResolvedValue({ ...faqRow, ...body });

      const response = await request(app.getHttpServer())
        .post('/api/admin/faq')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(201);

      expect(response.body.data).toMatchObject(body);
      expect(faqRepositoryMock.create).toHaveBeenCalledWith({
        question: 'Нове питання?',
        answer: 'Нова відповідь.',
        sortOrder: 2,
        isActive: undefined,
      });
    });

    it('returns 400 when question is missing', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .post('/api/admin/faq')
        .set('Authorization', `Bearer ${token}`)
        .send({ answer: 'Відповідь без питання.' })
        .expect(400);
    });

    it('updates an existing item', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.findById.mockResolvedValue(faqRow);
      faqRepositoryMock.update.mockResolvedValue({ ...faqRow, isActive: false });

      const response = await request(app.getHttpServer())
        .put('/api/admin/faq/faq-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, isActive: false })
        .expect(200);

      expect(response.body.data.isActive).toBe(false);
      expect(faqRepositoryMock.update).toHaveBeenCalledWith(
        'faq-e2e-1',
        expect.objectContaining({ isActive: false }),
        LOADED_AT,
      );
    });

    // TASK-2537: the token is required (the list's show/hide toggle included), and a stale
    // one is a 409 the panel keys off.
    it('answers 400 naming expectedUpdatedAt when the save sends no token', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      const response = await request(app.getHttpServer())
        .put('/api/admin/faq/faq-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ isActive: false })
        .expect(400);

      expect(JSON.stringify(response.body.message)).toContain('expectedUpdatedAt');
      expect(faqRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('answers 409 STALE_WRITE when the item changed since it loaded', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.findById.mockResolvedValue(faqRow);
      faqRepositoryMock.update.mockRejectedValue(new StaleWriteException());

      const response = await request(app.getHttpServer())
        .put('/api/admin/faq/faq-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, isActive: false })
        .expect(409);

      expect(response.body.error).toBe('STALE_WRITE');
    });

    it('returns 404 when updating a missing item', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .put('/api/admin/faq/ghost')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: LOADED_AT, question: 'X' })
        .expect(404);
    });

    it('deletes an item and returns its id', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.findById.mockResolvedValue(faqRow);
      faqRepositoryMock.delete.mockResolvedValue(faqRow);

      const response = await request(app.getHttpServer())
        .delete('/api/admin/faq/faq-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data).toEqual({ id: 'faq-e2e-1' });
    });

    it('returns 404 when deleting a missing item', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .delete('/api/admin/faq/ghost')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });
  });

  // ─── PATCH /api/admin/faq/reorder (TASK-428) ──────────────────────────────────

  describe('PATCH /api/admin/faq/reorder', () => {
    const body = { orderedIds: [idB, idA], expectedIds: [idA, idB] };

    it('returns 401 without an auth token', async () => {
      await request(app.getHttpServer()).patch('/api/admin/faq/reorder').send(body).expect(401);
    });

    it('returns 403 for a non-admin user', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .patch('/api/admin/faq/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(403);

      expect(faqRepositoryMock.reorderAll).not.toHaveBeenCalled();
    });

    it('returns 400 when an ordered id is not a uuid', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .patch('/api/admin/faq/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send({ orderedIds: ['not-a-uuid'], expectedIds: [idA] })
        .expect(400);

      expect(faqRepositoryMock.reorderAll).not.toHaveBeenCalled();
    });

    // Route-order regression guard: `reorder` is declared BEFORE `:id`, so it must reach
    // the reorder handler — never a `:id` route with `id = 'reorder'`.
    it('is matched by the reorder handler, NOT captured as an :id route', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.reorderAll.mockResolvedValue({ items: [faqRow], total: 1 });

      await request(app.getHttpServer())
        .patch('/api/admin/faq/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(200);

      expect(faqRepositoryMock.reorderAll).toHaveBeenCalledTimes(1);
      expect(faqRepositoryMock.findById).not.toHaveBeenCalled();
      expect(faqRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('returns 200 with the refreshed full admin FAQ list', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.reorderAll.mockResolvedValue({ items: [faqRow], total: 1 });

      const response = await request(app.getHttpServer())
        .patch('/api/admin/faq/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(200);

      expect(response.body.data[0]).toMatchObject({ id: 'faq-e2e-1' });
      expect(response.body.meta).toEqual({ total: 1, page: 1, limit: 1, totalPages: 1 });
      expect(faqRepositoryMock.reorderAll).toHaveBeenCalledWith([idB, idA], [idA, idB]);
    });

    // The stable codes are the contract the admin panel keys its UA announcements off.
    it('surfaces REORDER_STALE as 409 with the stable code', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.reorderAll.mockRejectedValue(new ReorderStaleError());

      const response = await request(app.getHttpServer())
        .patch('/api/admin/faq/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(409);

      expect(response.body.error).toBe('REORDER_STALE');
    });

    it('surfaces REORDER_NOT_FOUND as 404 with the stable code', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.reorderAll.mockRejectedValue(new ReorderNotFoundError());

      const response = await request(app.getHttpServer())
        .patch('/api/admin/faq/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(404);

      expect(response.body.error).toBe('REORDER_NOT_FOUND');
    });

    it('surfaces REORDER_DUPLICATE_ID as 400 with the stable code', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      faqRepositoryMock.reorderAll.mockRejectedValue(new ReorderDuplicateIdError());

      const response = await request(app.getHttpServer())
        .patch('/api/admin/faq/reorder')
        .set('Authorization', `Bearer ${token}`)
        .send({ orderedIds: [idA, idA], expectedIds: [idA, idB] })
        .expect(400);

      expect(response.body.error).toBe('REORDER_DUPLICATE_ID');
    });
  });
});
