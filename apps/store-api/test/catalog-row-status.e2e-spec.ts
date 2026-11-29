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
import { PrismaService } from '../src/prisma';
import { PermissionRepository } from '../src/auth/permissions';
import { createPermissionRepositoryMock } from './permission-repository.mock';
import { createGlobalValidationPipe } from '../src/common/pipes';

/**
 * E2E for the catalog list-row status toggles (TASK-2673):
 *
 *   PATCH /api/brands/:id/status
 *   PATCH /api/addon-services/:id/status
 *   PATCH /api/admin/devices/brands/:id/activate | /deactivate
 *   PATCH /api/admin/devices/models/:id/activate | /deactivate
 *   PATCH /api/admin/categories/:id/activate | /deactivate
 *   PATCH /api/products/:id/activate | /deactivate
 *
 * A toggle from a list row carries the row's `updatedAt` like any edit. A row that sends
 * none is refused by validation (400 naming `expectedUpdatedAt`) before the database is
 * touched — the stale-version 409 itself is covered against a real Postgres in
 * `catalog-dictionary-stale-write.int-spec.ts` (categories: `category-stale-write.int-spec.ts`,
 * products: `product-stale-write.int-spec.ts`).
 */

class ThrottlerGuardPassThrough extends ThrottlerGuard {
  protected async handleRequest(): Promise<boolean> {
    return true;
  }
}

describe('Catalog list-row status toggles — row version (e2e)', () => {
  let app: INestApplication;
  let jwtService: JwtService;

  const ID = '550e8400-e29b-41d4-a716-446655440001';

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

  const delegate = () => ({
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    updateMany: jest.fn(),
    update: jest.fn(),
  });

  const prismaServiceMock = {
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    $transaction: jest.fn(),
    user: { findUnique: jest.fn(), create: jest.fn() },
    refreshToken: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    brand: delegate(),
    addonService: delegate(),
    deviceBrand: delegate(),
    deviceModel: delegate(),
    category: delegate(),
    product: delegate(),
  };

  function adminToken(): string {
    return jwtService.sign(
      { sub: 'admin-e2e-1', email: 'admin-e2e-1@example.com', role: 'ADMIN' },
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

  async function expectVersionRequired(path: string, body: object): Promise<void> {
    const response = await request(app.getHttpServer())
      .patch(path)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send(body)
      .expect(400);

    expect(JSON.stringify(response.body.message)).toContain('expectedUpdatedAt');
  }

  describe('PATCH /api/brands/:id/status', () => {
    it('answers 400 naming expectedUpdatedAt when the row sends no version', async () => {
      await expectVersionRequired(`/api/brands/${ID}/status`, { isActive: false });

      expect(prismaServiceMock.brand.findUnique).not.toHaveBeenCalled();
      expect(prismaServiceMock.brand.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /api/addon-services/:id/status', () => {
    it('answers 400 naming expectedUpdatedAt when the row sends no version', async () => {
      await expectVersionRequired(`/api/addon-services/${ID}/status`, { isActive: false });

      expect(prismaServiceMock.addonService.findUnique).not.toHaveBeenCalled();
      expect(prismaServiceMock.addonService.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /api/admin/devices/{brands,models}/:id/{activate,deactivate}', () => {
    it.each([
      `/api/admin/devices/brands/${ID}/activate`,
      `/api/admin/devices/brands/${ID}/deactivate`,
      `/api/admin/devices/models/${ID}/activate`,
      `/api/admin/devices/models/${ID}/deactivate`,
    ])('%s answers 400 naming expectedUpdatedAt when the row sends no version', async (path) => {
      await expectVersionRequired(path, {});

      expect(prismaServiceMock.deviceBrand.findUnique).not.toHaveBeenCalled();
      expect(prismaServiceMock.deviceModel.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /api/admin/categories/:id/{activate,deactivate}', () => {
    it.each([`/api/admin/categories/${ID}/activate`, `/api/admin/categories/${ID}/deactivate`])(
      '%s answers 400 naming expectedUpdatedAt when the row sends no version',
      async (path) => {
        await expectVersionRequired(path, {});

        expect(prismaServiceMock.category.findFirst).not.toHaveBeenCalled();
        expect(prismaServiceMock.$transaction).not.toHaveBeenCalled();
      },
    );
  });

  describe('PATCH /api/products/:id/{activate,deactivate}', () => {
    it.each([`/api/products/${ID}/activate`, `/api/products/${ID}/deactivate`])(
      '%s answers 400 naming expectedUpdatedAt when the row sends no version',
      async (path) => {
        await expectVersionRequired(path, {});

        expect(prismaServiceMock.product.findFirst).not.toHaveBeenCalled();
        expect(prismaServiceMock.$transaction).not.toHaveBeenCalled();
      },
    );

    it('answers 400 for a malformed version too', async () => {
      await expectVersionRequired(`/api/products/${ID}/activate`, {
        expectedUpdatedAt: 'yesterday',
      });

      expect(prismaServiceMock.product.findFirst).not.toHaveBeenCalled();
    });
  });
});
