import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ContactMessageStatus } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { AuthRepository } from '../src/auth/auth.repository';
import { HttpExceptionFilter } from '../src/common/filters';
import { ContactMessagesNotFoundError, ContactRepository } from '../src/contact/contact.repository';
import { PrismaService } from '../src/prisma';
import { StaleWriteException } from '../src/common/concurrency';
import { PermissionRepository } from '../src/auth/permissions';
import { createPermissionRepositoryMock } from './permission-repository.mock';
import { createGlobalValidationPipe } from '../src/common/pipes';

/** TASK-2537: every admin edit echoes the `updatedAt` its form loaded. */
const LOADED_AT = '2026-01-01T00:00:00.000Z';

/**
 * E2E tests for the Contact module: the admin inbox (TASK-177 + TASK-256) and
 * the public submit's anti-spam rules (TASK-452).
 *
 * Mirrors site-contact.e2e-spec.ts: mocks AuthRepository, ContactRepository,
 * and PrismaService so no real database is required. JWT tokens are minted
 * directly via JwtService to bypass the rate-limited auth endpoints.
 *
 * TASK-256 coverage: the IN_PROGRESS status round-trips through the list
 * filter and the PATCH endpoint, and `matchedUserId` reflects the (mocked)
 * live sender→user email match.
 */

class ThrottlerGuardPassThrough extends ThrottlerGuard {
  protected async handleRequest(): Promise<boolean> {
    return true;
  }
}

describe('Contact (e2e)', () => {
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
    savePasswordResetToken: jest.fn(),
    findPasswordResetToken: jest.fn(),
    markPasswordResetTokenUsed: jest.fn(),
    invalidateActivePasswordResetTokens: jest.fn(),
    updatePasswordHash: jest.fn(),
  };

  const contactRepositoryMock = {
    create: jest.fn(),
    findAll: jest.fn(),
    findById: jest.fn(),
    update: jest.fn(),
    setStatusMany: jest.fn(),
    countByStatus: jest.fn(),
    findMatchingUserId: jest.fn(),
    findMatchingUserIds: jest.fn(),
    findLatestMessageAgeMsByEmail: jest.fn(),
  };

  const prismaServiceMock = {
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    user: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn() },
    refreshToken: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
  };

  const testAdmin = { id: 'admin-e2e-1', role: 'ADMIN' as const };
  const testCustomer = { id: 'customer-e2e-1', role: 'CUSTOMER' as const };

  const now = new Date('2026-07-10T10:00:00.000Z');

  const makeMessageRow = (overrides: Record<string, unknown> = {}) => ({
    id: '550e8400-e29b-41d4-a716-446655440000',
    name: 'Ivan Petrenko',
    phone: '+380671234567',
    email: 'ivan@example.com',
    topic: 'order',
    orderRef: 'ORD-10231',
    message: 'Доброго дня! Питання по замовленню.',
    status: ContactMessageStatus.NEW,
    adminNote: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });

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
      .overrideProvider(ContactRepository)
      .useValue(contactRepositoryMock)
      .overrideProvider(APP_GUARD)
      .useClass(ThrottlerGuardPassThrough)
      .compile();

    app = moduleFixture.createNestApplication();
    jwtService = moduleFixture.get<JwtService>(JwtService);

    app.useGlobalPipes(createGlobalValidationPipe());
    app.setGlobalPrefix('api', { exclude: ['health'] });
    // The production envelope (main.ts): TASK-762 is about what survives it.
    app.useGlobalFilters(moduleFixture.get(HttpExceptionFilter));

    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  // ─── Public submit: honeypot + per-email cooldown (TASK-452) ───────────────────

  describe('POST /api/contact (anti-spam)', () => {
    const body = {
      name: 'Ivan Petrenko',
      phone: '+380 67 123 45 67',
      email: 'ivan@example.com',
      message: 'Доброго дня! Питання по замовленню.',
    };

    it('stores a normal submission and returns 201 { data: { id } }', async () => {
      contactRepositoryMock.findLatestMessageAgeMsByEmail.mockResolvedValue(null);
      contactRepositoryMock.create.mockResolvedValue(makeMessageRow());

      const res = await request(app.getHttpServer()).post('/api/contact').send(body).expect(201);

      expect(res.body).toEqual({ data: { id: '550e8400-e29b-41d4-a716-446655440000' } });
      expect(contactRepositoryMock.create).toHaveBeenCalledTimes(1);
    });

    it('answers a filled honeypot with the same 201 shape and files it as SPAM (TASK-761)', async () => {
      contactRepositoryMock.create.mockResolvedValue(
        makeMessageRow({ status: ContactMessageStatus.SPAM }),
      );

      const res = await request(app.getHttpServer())
        .post('/api/contact')
        .send({ ...body, website: 'https://spam.example' })
        .expect(201);

      expect(Object.keys(res.body)).toEqual(['data']);
      expect(Object.keys(res.body.data)).toEqual(['id']);
      expect(res.body.data.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(contactRepositoryMock.create).toHaveBeenCalledWith(
        expect.objectContaining({ status: ContactMessageStatus.SPAM }),
      );
      expect(contactRepositoryMock.findLatestMessageAgeMsByEmail).not.toHaveBeenCalled();
    });

    it('accepts an empty honeypot as a human submission', async () => {
      contactRepositoryMock.findLatestMessageAgeMsByEmail.mockResolvedValue(null);
      contactRepositoryMock.create.mockResolvedValue(makeMessageRow());

      await request(app.getHttpServer())
        .post('/api/contact')
        .send({ ...body, website: '' })
        .expect(201);

      expect(contactRepositoryMock.create).toHaveBeenCalledTimes(1);
    });

    it('refuses a second message from the same email within 10 minutes with 429 CONTACT_COOLDOWN', async () => {
      contactRepositoryMock.findLatestMessageAgeMsByEmail.mockResolvedValue(60 * 1000);

      const res = await request(app.getHttpServer())
        .post('/api/contact')
        .send({ ...body, email: 'IVAN@example.com' })
        .expect(429);

      expect(res.body).toEqual(expect.objectContaining({ error: 'CONTACT_COOLDOWN' }));
      expect(contactRepositoryMock.findLatestMessageAgeMsByEmail).toHaveBeenCalledWith(
        'ivan@example.com',
      );
      expect(contactRepositoryMock.create).not.toHaveBeenCalled();

      // TASK-762 — in the SAME request, because the route's own 5/min throttle
      // counts every POST in this file: how long is REALLY left, as a body key
      // and as the Retry-After header. Written a minute ago → nine remain.
      expect(res.body.retryAfterSeconds).toBeGreaterThan(530);
      expect(res.body.retryAfterSeconds).toBeLessThanOrEqual(540);
      expect(res.headers['retry-after']).toBe(String(res.body.retryAfterSeconds));
      // Still the one envelope — nothing else leaked through with it.
      expect(Object.keys(res.body).sort()).toEqual(
        ['error', 'message', 'path', 'retryAfterSeconds', 'statusCode', 'timestamp'].sort(),
      );
    });

    it('bounds the honeypot like any other string field (400 over 255 chars)', async () => {
      // A non-string does NOT 400: `enableImplicitConversion` turns `42` into
      // "42", which is simply a filled honeypot. The length bound is what keeps
      // the field from carrying a megabyte.
      const res = await request(app.getHttpServer())
        .post('/api/contact')
        .send({ ...body, website: 'x'.repeat(256), phone: '050 111 2233 ccc' })
        .expect(400);

      expect(contactRepositoryMock.create).not.toHaveBeenCalled();
      // TASK-1984 (D2 + D3), asserted in this SAME request because the route's
      // 5/min throttle counts every POST in this file: letters glued to a valid
      // number are refused server-side, and the production envelope says which
      // field failed which rule next to the unchanged joined `message`.
      expect(typeof res.body.message).toBe('string');
      expect(res.body.fieldErrors).toEqual(
        expect.arrayContaining([
          { field: 'website', constraint: 'maxLength' },
          { field: 'phone', constraint: 'isUaPhone' },
        ]),
      );
    });
  });

  // ─── Auth guard ───────────────────────────────────────────────────────────────

  describe('GET /api/contact/admin (auth)', () => {
    it('returns 401 without a token', async () => {
      await request(app.getHttpServer()).get('/api/contact/admin').expect(401);
    });

    it('returns 403 for a customer token', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .get('/api/contact/admin')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    });
  });

  // ─── List + IN_PROGRESS filter (TASK-256) ─────────────────────────────────────

  describe('GET /api/contact/admin', () => {
    it('accepts ?status=IN_PROGRESS and passes it through to the repository', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      contactRepositoryMock.findAll.mockResolvedValue({
        messages: [makeMessageRow({ status: ContactMessageStatus.IN_PROGRESS })],
        total: 1,
      });
      contactRepositoryMock.countByStatus.mockResolvedValue(0);
      contactRepositoryMock.findMatchingUserIds.mockResolvedValue(new Map());

      const response = await request(app.getHttpServer())
        .get('/api/contact/admin')
        .query({ status: 'IN_PROGRESS' })
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data[0].status).toBe('IN_PROGRESS');
      expect(contactRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ status: ContactMessageStatus.IN_PROGRESS }),
      );
    });

    it('accepts ?status=SPAM — the only way to reach honeypot hits (TASK-761)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      contactRepositoryMock.findAll.mockResolvedValue({
        messages: [makeMessageRow({ status: ContactMessageStatus.SPAM })],
        total: 1,
      });
      contactRepositoryMock.countByStatus.mockResolvedValue(0);
      contactRepositoryMock.findMatchingUserIds.mockResolvedValue(new Map());

      const response = await request(app.getHttpServer())
        .get('/api/contact/admin')
        .query({ status: 'SPAM' })
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data[0].status).toBe('SPAM');
      expect(contactRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ status: ContactMessageStatus.SPAM }),
      );
      // The unread badge counts NEW only, so SPAM never inflates it.
      expect(contactRepositoryMock.countByStatus).toHaveBeenCalledWith(ContactMessageStatus.NEW);
    });

    it('rejects an unknown status value with 400', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .get('/api/contact/admin')
        .query({ status: 'BOGUS' })
        .set('Authorization', `Bearer ${token}`)
        .expect(400);
    });

    it('passes ?sortBy/?sortOrder through to the repository (TASK-354)', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      contactRepositoryMock.findAll.mockResolvedValue({ messages: [], total: 0 });
      contactRepositoryMock.countByStatus.mockResolvedValue(0);
      contactRepositoryMock.findMatchingUserIds.mockResolvedValue(new Map());

      await request(app.getHttpServer())
        .get('/api/contact/admin')
        .query({ sortBy: 'name', sortOrder: 'asc' })
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(contactRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ sortBy: 'name', sortOrder: 'asc' }),
      );
    });

    it('rejects an unknown sortBy with 400 rather than falling back or 500ing', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .get('/api/contact/admin')
        .query({ sortBy: 'adminNote' })
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      expect(contactRepositoryMock.findAll).not.toHaveBeenCalled();
    });

    it('rejects an unknown sortOrder with 400', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .get('/api/contact/admin')
        .query({ sortOrder: 'sideways' })
        .set('Authorization', `Bearer ${token}`)
        .expect(400);
    });

    it('populates matchedUserId per row from the batched email match', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      contactRepositoryMock.findAll.mockResolvedValue({
        messages: [
          makeMessageRow(),
          makeMessageRow({
            id: '550e8400-e29b-41d4-a716-446655440002',
            email: 'guest@example.com',
          }),
        ],
        total: 2,
      });
      contactRepositoryMock.countByStatus.mockResolvedValue(1);
      contactRepositoryMock.findMatchingUserIds.mockResolvedValue(
        new Map([['ivan@example.com', 'user-uuid-1']]),
      );

      const response = await request(app.getHttpServer())
        .get('/api/contact/admin')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data).toHaveLength(2);
      expect(response.body.data[0].matchedUserId).toBe('user-uuid-1');
      expect(response.body.data[1].matchedUserId).toBeNull();
    });
  });

  // ─── Bulk status change (TASK-354) ────────────────────────────────────────────

  describe('PATCH /api/contact/admin/status', () => {
    const url = '/api/contact/admin/status';
    const ids = ['550e8400-e29b-41d4-a716-446655440000', '550e8400-e29b-41d4-a716-446655440001'];

    it('is not shadowed by GET/PATCH :id — status reaches the bulk handler', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      contactRepositoryMock.setStatusMany.mockResolvedValue(2);

      const response = await request(app.getHttpServer())
        .patch(url)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids, status: 'READ' })
        .expect(200);

      expect(response.body.data.updatedCount).toBe(2);
      expect(contactRepositoryMock.setStatusMany).toHaveBeenCalledWith(
        ids,
        ContactMessageStatus.READ,
      );
      // The literal "status" never reached the per-row handler as an id.
      expect(contactRepositoryMock.findById).not.toHaveBeenCalled();
      expect(contactRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('returns 401 without a token', async () => {
      await request(app.getHttpServer()).patch(url).send({ ids, status: 'READ' }).expect(401);
    });

    it('returns 403 for a customer token', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .patch(url)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids, status: 'READ' })
        .expect(403);
    });

    it('rejects an empty selection with 400', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .patch(url)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids: [], status: 'READ' })
        .expect(400);

      expect(contactRepositoryMock.setStatusMany).not.toHaveBeenCalled();
    });

    it('rejects a non-UUID id with 400', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .patch(url)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids: ['not-a-uuid'], status: 'READ' })
        .expect(400);

      expect(contactRepositoryMock.setStatusMany).not.toHaveBeenCalled();
    });

    it('rejects an unknown status with 400', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .patch(url)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids, status: 'BOGUS' })
        .expect(400);
    });

    it('rejects an unexpected body field with 400', async () => {
      // The global pipe runs `forbidNonWhitelisted`. `adminNote` is deliberately
      // absent from the bulk DTO, and this is what proves a caller cannot smuggle
      // one sentence onto every selected conversation.
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .patch(url)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids, status: 'READ', adminNote: 'bulk note' })
        .expect(400);

      expect(contactRepositoryMock.setStatusMany).not.toHaveBeenCalled();
    });

    it('404s on an unknown id — the batch is all-or-nothing', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      contactRepositoryMock.setStatusMany.mockRejectedValue(
        new ContactMessagesNotFoundError([ids[1]]),
      );

      await request(app.getHttpServer())
        .patch(url)
        .set('Authorization', `Bearer ${token}`)
        .send({ ids, status: 'READ' })
        .expect(404);
    });
  });

  // ─── Single message (TASK-256 matchedUserId) ──────────────────────────────────

  describe('GET /api/contact/admin/:id', () => {
    it('returns matchedUserId when the sender email matches a registered user', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      contactRepositoryMock.findById.mockResolvedValue(makeMessageRow());
      contactRepositoryMock.findMatchingUserId.mockResolvedValue('user-uuid-1');

      const response = await request(app.getHttpServer())
        .get('/api/contact/admin/550e8400-e29b-41d4-a716-446655440000')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.matchedUserId).toBe('user-uuid-1');
      expect(contactRepositoryMock.findMatchingUserId).toHaveBeenCalledWith('ivan@example.com');
    });

    it('returns matchedUserId: null when there is no registered match', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      contactRepositoryMock.findById.mockResolvedValue(makeMessageRow());
      contactRepositoryMock.findMatchingUserId.mockResolvedValue(null);

      const response = await request(app.getHttpServer())
        .get('/api/contact/admin/550e8400-e29b-41d4-a716-446655440000')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.matchedUserId).toBeNull();
    });

    it('returns 404 for a missing message', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      contactRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .get('/api/contact/admin/550e8400-e29b-41d4-a716-446655440099')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });
  });

  // ─── Status transition to IN_PROGRESS (TASK-256) ──────────────────────────────

  describe('PATCH /api/contact/admin/:id', () => {
    it('accepts { status: IN_PROGRESS } and returns the updated message', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      contactRepositoryMock.findById.mockResolvedValue(makeMessageRow());
      contactRepositoryMock.update.mockResolvedValue(
        makeMessageRow({ status: ContactMessageStatus.IN_PROGRESS }),
      );
      contactRepositoryMock.findMatchingUserId.mockResolvedValue('user-uuid-1');

      const response = await request(app.getHttpServer())
        .patch('/api/contact/admin/550e8400-e29b-41d4-a716-446655440000')
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'IN_PROGRESS', expectedUpdatedAt: LOADED_AT })
        .expect(200);

      expect(response.body.data.status).toBe('IN_PROGRESS');
      expect(response.body.data.matchedUserId).toBe('user-uuid-1');
      expect(contactRepositoryMock.update).toHaveBeenCalledWith(
        '550e8400-e29b-41d4-a716-446655440000',
        expect.objectContaining({ status: ContactMessageStatus.IN_PROGRESS }),
        LOADED_AT,
      );
    });

    // TASK-2537: the token is required, and a stale one is a 409 the inbox keys off.
    it('rejects an edit without expectedUpdatedAt with 400 naming the field', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      const response = await request(app.getHttpServer())
        .patch('/api/contact/admin/550e8400-e29b-41d4-a716-446655440000')
        .set('Authorization', `Bearer ${token}`)
        .send({ adminNote: 'Передзвонити' })
        .expect(400);

      expect(JSON.stringify(response.body.message)).toContain('expectedUpdatedAt');
      expect(contactRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('answers 409 STALE_WRITE when a colleague changed the message since it loaded', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');
      contactRepositoryMock.findById.mockResolvedValue(makeMessageRow());
      contactRepositoryMock.update.mockRejectedValue(new StaleWriteException());

      const response = await request(app.getHttpServer())
        .patch('/api/contact/admin/550e8400-e29b-41d4-a716-446655440000')
        .set('Authorization', `Bearer ${token}`)
        .send({ adminNote: 'Передзвонити', expectedUpdatedAt: LOADED_AT })
        .expect(409);

      expect(response.body.error).toBe('STALE_WRITE');
    });

    it('rejects an unknown status with 400', async () => {
      const token = generateAccessToken(testAdmin.id, 'ADMIN');

      await request(app.getHttpServer())
        .patch('/api/contact/admin/550e8400-e29b-41d4-a716-446655440000')
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'BOGUS', expectedUpdatedAt: LOADED_AT })
        .expect(400);
    });

    it('returns 403 for a customer token', async () => {
      const token = generateAccessToken(testCustomer.id, 'CUSTOMER');

      await request(app.getHttpServer())
        .patch('/api/contact/admin/550e8400-e29b-41d4-a716-446655440000')
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'IN_PROGRESS' })
        .expect(403);
    });
  });
});
