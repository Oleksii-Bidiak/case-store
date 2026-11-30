import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { CarouselSource, Prisma, PublishStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { CarouselRepository } from '../src/carousels/carousels.repository';
import { CarouselService } from '../src/carousels/carousels.service';
import { CategoryRepository } from '../src/category/category.repository';
import { PrismaService } from '../src/prisma';
import { ProductService } from '../src/product/product.service';
import { SlugRedirectRepository } from '../src/slug-redirect';

/**
 * The carousel edit page from two admin tabs (TASK-2537) — the REAL service and
 * repository against a REAL Postgres. The page saves TWO things from one load: the
 * carousel form (`PUT /admin/carousels/:id`, guarded by the carousel's `updatedAt`) and
 * its hand-picked items (`PUT /admin/carousels/:id/items`, guarded by `version` — a
 * fingerprint of the item list). Each is refused with 409 STALE_WRITE when a colleague
 * saved it meanwhile; and because neither write moves the other's token, the page
 * saving both from one load never refuses itself.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('carousel admin edits — a stale save never overwrites a newer one (integration)', () => {
  let prisma: PrismaService;
  let carousels: CarouselService;

  const tag = randomUUID().slice(0, 8);
  let carouselId: string;
  let productA: string;
  let productB: string;
  let categoryId: string;

  /** Any method, any argument: resolves to nothing. Revalidation. */
  const inert = (): never =>
    new Proxy({}, { get: () => () => Promise.resolve(undefined) }) as never;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [PrismaService, SlugRedirectRepository, CarouselRepository, CategoryRepository],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    // The item and form writes never resolve products — only the public read does.
    carousels = new CarouselService(
      moduleRef.get(CarouselRepository),
      inert() as ProductService,
      moduleRef.get(CategoryRepository),
      inert(),
    );

    categoryId = (
      await prisma.category.create({ data: { name: `Rails ${tag}`, slug: `rails-${tag}` } })
    ).id;
    const product = async (n: string) =>
      (
        await prisma.product.create({
          data: {
            name: `${n} ${tag}`,
            slug: `${n.toLowerCase()}-${tag}`,
            price: new Prisma.Decimal(100),
            categoryId,
          },
        })
      ).id;
    productA = await product('Case');
    productB = await product('Glass');
  });

  beforeEach(async () => {
    await prisma.carousel.deleteMany({ where: { title: { endsWith: tag } } });
    carouselId = (
      await prisma.carousel.create({
        data: {
          title: `Hits ${tag}`,
          source: CarouselSource.MANUAL,
          sortOrder: 900,
          items: { create: [{ productId: productA, sortOrder: 0 }] },
        },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.carousel.deleteMany({ where: { title: { endsWith: tag } } });
    await prisma.product.deleteMany({ where: { id: { in: [productA, productB] } } });
    await prisma.category.deleteMany({ where: { id: categoryId } });
    await prisma.$disconnect();
  });

  const iso = (value: Date | string): string => new Date(value).toISOString();
  const loadForm = async () => iso((await carousels.findByIdAdmin(carouselId)).updatedAt);
  const loadItems = async () => (await carousels.getItems(carouselId)).version;
  const storedItems = async () =>
    (
      await prisma.carouselItem.findMany({
        where: { carouselId },
        orderBy: { sortOrder: 'asc' },
      })
    ).map((item) => item.productId);

  function expectStale(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  // ─── PUT /admin/carousels/:id ─────────────────────────────────────────────────

  describe('carousel form', () => {
    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s title stays', async () => {
      const version = await loadForm();

      await carousels.update(carouselId, { title: `From A ${tag}` }, version);
      const caught = await carousels
        .update(carouselId, { itemLimit: 4 }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.carousel.findUniqueOrThrow({ where: { id: carouselId } });
      expect(row.title).toBe(`From A ${tag}`);
      expect(row.itemLimit).toBe(12);
    });

    it('lets a save from the current version through; the echo carries the version it produced', async () => {
      const version = await loadForm();

      const saved = await carousels.update(carouselId, { title: `Renamed ${tag}` }, version);

      expect(iso(saved.updatedAt)).not.toBe(version);
      const row = await prisma.carousel.findUniqueOrThrow({ where: { id: carouselId } });
      expect(iso(saved.updatedAt)).toBe(iso(row.updatedAt));
    });
  });

  // ─── PATCH /admin/carousels/:id/publish | /unpublish (TASK-2673) ──────────────

  describe('publish / unpublish from the list row', () => {
    const statusOf = async () =>
      (await prisma.carousel.findUniqueOrThrow({ where: { id: carouselId } })).status;

    it('refuses B’s unpublish over A’s publish — 409 STALE_WRITE, the carousel stays live', async () => {
      const version = await loadForm();

      await carousels.publish(carouselId, version);
      const caught = await carousels.unpublish(carouselId, version).catch((e: unknown) => e);

      expectStale(caught);
      expect(await statusOf()).toBe(PublishStatus.PUBLISHED);
    });

    it('refuses B’s publish over A’s unpublish — 409 STALE_WRITE, the carousel stays a draft', async () => {
      await prisma.carousel.update({
        where: { id: carouselId },
        data: { status: PublishStatus.PUBLISHED, publishedAt: new Date() },
      });
      const version = await loadForm();

      await carousels.unpublish(carouselId, version);
      const caught = await carousels.publish(carouselId, version).catch((e: unknown) => e);

      expectStale(caught);
      expect(await statusOf()).toBe(PublishStatus.DRAFT);
    });

    it('lets a row action from the current version through and moves the version on', async () => {
      const version = await loadForm();

      const shown = await carousels.publish(carouselId, version);
      expect(shown.status).toBe(PublishStatus.PUBLISHED);
      expect(iso(shown.updatedAt)).not.toBe(version);

      const hidden = await carousels.unpublish(carouselId, iso(shown.updatedAt));
      expect(hidden.status).toBe(PublishStatus.DRAFT);
      const row = await prisma.carousel.findUniqueOrThrow({ where: { id: carouselId } });
      expect(iso(hidden.updatedAt)).toBe(iso(row.updatedAt));
    });

    it('a carousel deleted meanwhile is a 404, not a 409', async () => {
      const version = await loadForm();
      await prisma.carousel.delete({ where: { id: carouselId } });

      const caught = await carousels.publish(carouselId, version).catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(404);
    });
  });

  // ─── PUT /admin/carousels/:id/items ───────────────────────────────────────────

  describe('hand-picked items', () => {
    it('the admin read carries the list version', async () => {
      const read = await carousels.getItems(carouselId);

      expect(read.items.map((item) => item.productId)).toEqual([productA]);
      expect(read.version).toMatch(/^[a-f0-9]{64}$/);
    });

    it('refuses B’s item list over A’s — 409 STALE_WRITE, A’s list stays', async () => {
      const version = await loadItems();

      await carousels.setItems(
        carouselId,
        { items: [{ productId: productB, sortOrder: 0 }] },
        version,
      );
      const caught = await carousels
        .setItems(
          carouselId,
          {
            items: [
              { productId: productA, sortOrder: 0 },
              { productId: productB, sortOrder: 1 },
            ],
          },
          version,
        )
        .catch((e: unknown) => e);

      expectStale(caught);
      expect(await storedItems()).toEqual([productB]);
    });

    it('a re-order of the same products is a change too', async () => {
      await prisma.carouselItem.create({ data: { carouselId, productId: productB, sortOrder: 1 } });
      const version = await loadItems();

      await carousels.setItems(
        carouselId,
        {
          items: [
            { productId: productB, sortOrder: 0 },
            { productId: productA, sortOrder: 1 },
          ],
        },
        version,
      );
      const caught = await carousels
        .setItems(carouselId, { items: [] }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      expect(await storedItems()).toEqual([productB, productA]);
    });

    it('answers the version the write produced — good for the next save', async () => {
      const saved = await carousels.setItems(
        carouselId,
        { items: [{ productId: productB, sortOrder: 0 }] },
        await loadItems(),
      );

      expect(saved.version).toBe(await loadItems());
      await expect(
        carousels.setItems(carouselId, { items: [] }, saved.version),
      ).resolves.toBeTruthy();
    });
  });

  // ─── the edit page saves both from one load ───────────────────────────────────

  it('saving the form and the items from ONE load never refuses itself, in either order', async () => {
    const formVersion = await loadForm();
    const itemsVersion = await loadItems();

    await carousels.update(carouselId, { title: `Both ${tag}` }, formVersion);
    await expect(
      carousels.setItems(
        carouselId,
        { items: [{ productId: productB, sortOrder: 0 }] },
        itemsVersion,
      ),
    ).resolves.toBeTruthy();

    // …and the other way round: the items write did not move the carousel's updatedAt.
    const formAfter = await loadForm();
    const itemsAfter = await loadItems();
    await carousels.setItems(carouselId, { items: [] }, itemsAfter);
    await expect(
      carousels.update(carouselId, { title: `Again ${tag}` }, formAfter),
    ).resolves.toBeTruthy();
  });
});
