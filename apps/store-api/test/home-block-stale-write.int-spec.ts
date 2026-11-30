import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { CarouselSource, HomeBlockType, PublishStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { CarouselService } from '../src/carousels';
import { HomeBlockRepository } from '../src/home-block/home-block.repository';
import { HomeBlockService } from '../src/home-block/home-block.service';
import { PrismaService } from '../src/prisma';
import { RevalidationNotifier } from '../src/publishing';

/**
 * The homepage block editor from two admin tabs (TASK-2537, TASK-1906) — the REAL
 * service and repository against a REAL Postgres. Every client of `PUT
 * /admin/home-blocks/:id` (the block dialog, the schedule dialog, «Додати на головну» in
 * carousels) sends the `updatedAt` it loaded: of two tabs the later save is refused with
 * 409 STALE_WRITE and the first one's block — row AND tab list — stays as it was saved.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('home block admin edit — a stale save never overwrites a newer one (integration)', () => {
  let prisma: PrismaService;
  let service: HomeBlockService;

  const tag = randomUUID().slice(0, 8);
  let carouselA: string;
  let carouselB: string;
  let tabsBlockId: string;
  let carouselBlockId: string;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [PrismaService, HomeBlockRepository],
    }).compile();
    prisma = moduleRef.get(PrismaService);

    // Only the existence check of the carousel service is reached by an edit.
    const carousels = {
      findByIds: (ids: readonly string[]) =>
        prisma.carousel.findMany({ where: { id: { in: [...ids] } } }),
    } as unknown as CarouselService;
    const revalidation = { revalidate: async () => undefined } as unknown as RevalidationNotifier;
    service = new HomeBlockService(moduleRef.get(HomeBlockRepository), carousels, revalidation);

    const carousel = (title: string) =>
      prisma.carousel.create({
        data: { title: `${title} ${tag}`, source: CarouselSource.MANUAL, sortOrder: 900 },
      });
    carouselA = (await carousel('Rail A')).id;
    carouselB = (await carousel('Rail B')).id;
  });

  beforeEach(async () => {
    await prisma.homeBlock.deleteMany({ where: { title: { endsWith: tag } } });
    await prisma.homeBlock.deleteMany({ where: { carouselId: { in: [carouselA, carouselB] } } });
    tabsBlockId = (
      await prisma.homeBlock.create({
        data: {
          type: HomeBlockType.TABS,
          title: `Tabs ${tag}`,
          sortOrder: 900,
          status: PublishStatus.DRAFT,
          tabs: { create: [{ carouselId: carouselA, sortOrder: 0 }] },
        },
      })
    ).id;
    carouselBlockId = (
      await prisma.homeBlock.create({
        data: {
          type: HomeBlockType.CAROUSEL,
          carouselId: carouselA,
          sortOrder: 901,
          status: PublishStatus.DRAFT,
        },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.homeBlock.deleteMany({ where: { id: { in: [tabsBlockId, carouselBlockId] } } });
    await prisma.carousel.deleteMany({ where: { id: { in: [carouselA, carouselB] } } });
    await prisma.$disconnect();
  });

  const iso = (value: Date | string): string => new Date(value).toISOString();
  const load = async (id: string) => iso((await service.findByIdAdmin(id)).updatedAt);
  const tabsOf = async (id: string) =>
    (
      await prisma.homeBlockTab.findMany({
        where: { homeBlockId: id },
        orderBy: { sortOrder: 'asc' },
      })
    ).map((tab) => tab.carouselId);

  function expectStale(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  it('refuses B’s tab list over A’s title — 409, A’s title stays and the tabs are untouched', async () => {
    const version = await load(tabsBlockId);

    await service.update(tabsBlockId, { title: `From A ${tag}` }, version);
    const caught = await service
      .update(tabsBlockId, { tabs: [carouselB, carouselA] }, version)
      .catch((e: unknown) => e);

    expectStale(caught);
    const row = await prisma.homeBlock.findUniqueOrThrow({ where: { id: tabsBlockId } });
    expect(row.title).toBe(`From A ${tag}`);
    expect(await tabsOf(tabsBlockId)).toEqual([carouselA]);
  });

  it('a tabs-only save moves the version: a stale title save after it is refused', async () => {
    const version = await load(tabsBlockId);

    await service.update(tabsBlockId, { tabs: [carouselB] }, version);
    const caught = await service
      .update(tabsBlockId, { title: `Late ${tag}` }, version)
      .catch((e: unknown) => e);

    expectStale(caught);
    expect(await tabsOf(tabsBlockId)).toEqual([carouselB]);
    const row = await prisma.homeBlock.findUniqueOrThrow({ where: { id: tabsBlockId } });
    expect(row.title).toBe(`Tabs ${tag}`);
  });

  it('the schedule dialog is guarded too: a stale schedule does not undo a carousel switch', async () => {
    const version = await load(carouselBlockId);

    await service.update(carouselBlockId, { carouselId: carouselB }, version);
    const caught = await service
      .update(
        carouselBlockId,
        { status: PublishStatus.SCHEDULED, scheduledAt: '2099-01-01T09:00:00.000Z' },
        version,
      )
      .catch((e: unknown) => e);

    expectStale(caught);
    const row = await prisma.homeBlock.findUniqueOrThrow({ where: { id: carouselBlockId } });
    expect(row.carouselId).toBe(carouselB);
    expect(row.status).toBe(PublishStatus.DRAFT);
  });

  it('lets a save from the current version through; the echo carries the version it produced', async () => {
    const version = await load(tabsBlockId);

    const saved = await service.update(
      tabsBlockId,
      { title: `Renamed ${tag}`, tabs: [carouselB, carouselA] },
      version,
    );

    expect(saved.title).toBe(`Renamed ${tag}`);
    expect(iso(saved.updatedAt)).not.toBe(version);
    const row = await prisma.homeBlock.findUniqueOrThrow({ where: { id: tabsBlockId } });
    expect(iso(saved.updatedAt)).toBe(iso(row.updatedAt));
    expect(await tabsOf(tabsBlockId)).toEqual([carouselB, carouselA]);

    // …and that echoed version is good for the next save from the same dialog.
    await expect(
      service.update(tabsBlockId, { title: `Again ${tag}` }, iso(saved.updatedAt)),
    ).resolves.toBeTruthy();
  });

  it('a block deleted meanwhile is a 404, not a 409', async () => {
    const version = await load(carouselBlockId);
    await prisma.homeBlock.delete({ where: { id: carouselBlockId } });

    const caught = await service
      .update(carouselBlockId, { carouselId: carouselB }, version)
      .catch((e: unknown) => e);

    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(404);
  });

  // ─── PATCH /admin/home-blocks/:id/publish | /unpublish (TASK-2673) ────────────

  describe('publish / unpublish from the list row', () => {
    const statusOf = async (id: string) =>
      (await prisma.homeBlock.findUniqueOrThrow({ where: { id } })).status;
    const toLive = (id: string) =>
      prisma.homeBlock.update({
        where: { id },
        data: { status: PublishStatus.PUBLISHED, publishedAt: new Date('2026-01-01T00:00:00Z') },
      });

    it('refuses B’s unpublish over A’s publish — 409 STALE_WRITE, the block stays shown', async () => {
      const version = await load(carouselBlockId);

      await service.publish(carouselBlockId, version);
      const caught = await service.unpublish(carouselBlockId, version).catch((e: unknown) => e);

      expectStale(caught);
      expect(await statusOf(carouselBlockId)).toBe(PublishStatus.PUBLISHED);
    });

    it('refuses B’s publish over A’s unpublish — 409 STALE_WRITE, the block stays hidden', async () => {
      await toLive(carouselBlockId);
      const version = await load(carouselBlockId);

      await service.unpublish(carouselBlockId, version);
      const caught = await service.publish(carouselBlockId, version).catch((e: unknown) => e);

      expectStale(caught);
      expect(await statusOf(carouselBlockId)).toBe(PublishStatus.DRAFT);
    });

    it('an already shown block with a stale version is a 409 too, not a silent no-op', async () => {
      await toLive(carouselBlockId);
      const version = await load(carouselBlockId);

      await service.update(carouselBlockId, { carouselId: carouselB }, version);
      const caught = await service.publish(carouselBlockId, version).catch((e: unknown) => e);

      expectStale(caught);
    });

    it('an already shown block with the current version is returned as it is — publishedAt kept', async () => {
      await toLive(carouselBlockId);
      const version = await load(carouselBlockId);

      const same = await service.publish(carouselBlockId, version);

      expect(iso(same.updatedAt)).toBe(version);
      const row = await prisma.homeBlock.findUniqueOrThrow({ where: { id: carouselBlockId } });
      expect(row.publishedAt?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    });

    it('lets a row action from the current version through and moves the version on', async () => {
      const version = await load(carouselBlockId);

      const shown = await service.publish(carouselBlockId, version);
      expect(shown.status).toBe(PublishStatus.PUBLISHED);
      expect(iso(shown.updatedAt)).not.toBe(version);

      const hidden = await service.unpublish(carouselBlockId, iso(shown.updatedAt));
      expect(hidden.status).toBe(PublishStatus.DRAFT);
      const row = await prisma.homeBlock.findUniqueOrThrow({ where: { id: carouselBlockId } });
      expect(iso(hidden.updatedAt)).toBe(iso(row.updatedAt));
    });

    it('a block deleted meanwhile is a 404, not a 409', async () => {
      const version = await load(carouselBlockId);
      await prisma.homeBlock.delete({ where: { id: carouselBlockId } });

      const caught = await service.publish(carouselBlockId, version).catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(404);
    });
  });
});
