import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DiscountType, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { DiscountRepository } from '../src/discount/discount.repository';
import { DiscountService } from '../src/discount/discount.service';
import { PrismaService } from '../src/prisma';

/**
 * `PATCH /admin/discounts/:id` from two admin tabs (TASK-2537) — the REAL service and
 * repository against a REAL Postgres.
 *
 * Both operators open the same code; A saves a new value, then B saves the form it loaded
 * before A's save. B's write must be refused with 409 STALE_WRITE instead of silently
 * putting A's value back. The proof needs the real UPDATE: the version lives in its WHERE.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('DiscountService.update — a stale edit never overwrites a newer one (integration)', () => {
  let prisma: PrismaService;
  let service: DiscountService;

  const code = `STALE${randomUUID().slice(0, 8).toUpperCase()}`;
  let discountId: string;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [
        PrismaService,
        DiscountRepository,
        {
          provide: DiscountService,
          useFactory: (repo: DiscountRepository) => new DiscountService(repo, null as never),
          inject: [DiscountRepository],
        },
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    service = moduleRef.get(DiscountService);
  });

  beforeEach(async () => {
    await prisma.discount.deleteMany({ where: { code } });
    const created = await prisma.discount.create({
      data: { code, type: DiscountType.PERCENT, value: new Prisma.Decimal(10) },
    });
    discountId = created.id;
  });

  afterAll(async () => {
    await prisma.discount.deleteMany({ where: { code } });
    await prisma.$disconnect();
  });

  /** What both operators' forms were loaded with. */
  const loadedVersion = async () =>
    (
      await prisma.discount.findUniqueOrThrow({ where: { id: discountId } })
    ).updatedAt.toISOString();

  it('refuses B’s save over A’s newer one — 409 STALE_WRITE, A’s value stays', async () => {
    const version = await loadedVersion();

    // Built outside the call so the not-yet-declared field passes the compiler: the red
    // run must fail on behaviour (B's write goes through), not on a type error.
    const fromA = { value: 20, expectedUpdatedAt: version };
    const fromB = { value: 30, expectedUpdatedAt: version };
    await service.update(discountId, fromA);
    const caught = await service.update(discountId, fromB).catch((e: unknown) => e);

    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
    const row = await prisma.discount.findUniqueOrThrow({ where: { id: discountId } });
    expect(row.value.toString()).toBe('20');
  });

  it('lets a save from the current version through and moves the version on', async () => {
    const version = await loadedVersion();

    const edit = { value: 25, expectedUpdatedAt: version };
    const updated = await service.update(discountId, edit);

    expect(Number(updated.value)).toBe(25);
    expect(updated.updatedAt.toISOString()).not.toBe(version);
  });

  it('answers 404 (not 409) for a code that is gone', async () => {
    const version = await loadedVersion();
    await prisma.discount.delete({ where: { id: discountId } });

    const edit = { value: 25, expectedUpdatedAt: version };
    const caught = await service.update(discountId, edit).catch((e: unknown) => e);

    expect((caught as HttpException).getStatus()).toBe(404);
  });

  // ─── DELETE /admin/discounts/:id (TASK-2673) ────────────────────────────────

  describe('deactivate from the list row', () => {
    const stored = () => prisma.discount.findUniqueOrThrow({ where: { id: discountId } });

    it('refuses B’s deactivate over A’s edit — 409 STALE_WRITE, A’s edit stays and the code stays on', async () => {
      const version = await loadedVersion();

      await service.update(discountId, { value: 20, expectedUpdatedAt: version });
      const caught = await service.deactivate(discountId, version).catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(409);
      expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
      const row = await stored();
      expect(row.value.toString()).toBe('20');
      expect(row.isActive).toBe(true);
    });

    it('refuses B’s deactivate over A’s re-activation — the code A switched on stays on', async () => {
      await prisma.discount.update({ where: { id: discountId }, data: { isActive: false } });
      const version = await loadedVersion();

      await service.update(discountId, { isActive: true, expectedUpdatedAt: version });
      const caught = await service.deactivate(discountId, version).catch((e: unknown) => e);

      expect((caught as HttpException).getStatus()).toBe(409);
      expect((await stored()).isActive).toBe(true);
    });

    it('lets a deactivate from the current version through and moves the version on', async () => {
      const version = await loadedVersion();

      const off = await service.deactivate(discountId, version);

      expect(off.isActive).toBe(false);
      expect(off.updatedAt.toISOString()).not.toBe(version);
      expect(off.updatedAt.toISOString()).toBe((await stored()).updatedAt.toISOString());
    });

    it('answers 404 (not 409) for a code that is gone', async () => {
      const version = await loadedVersion();
      await prisma.discount.delete({ where: { id: discountId } });

      const caught = await service.deactivate(discountId, version).catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(404);
    });
  });
});
