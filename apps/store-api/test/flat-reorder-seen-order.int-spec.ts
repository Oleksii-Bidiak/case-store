import { HttpException } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { BannerPlacement, CarouselSource, PageKind } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PinoLogger } from 'nestjs-pino';
import { AttributeDefinitionRepository } from '../src/attribute-definition/attribute-definition.repository';
import { AttributeDefinitionService } from '../src/attribute-definition/attribute-definition.service';
import { BannerRepository } from '../src/banners/banners.repository';
import { BannerService } from '../src/banners/banners.service';
import { BlogRepository } from '../src/blog/blog.repository';
import { BlogService } from '../src/blog/blog.service';
import { CarouselRepository } from '../src/carousels/carousels.repository';
import { CarouselService } from '../src/carousels/carousels.service';
import { CategoryRepository } from '../src/category/category.repository';
import { PickupPointRepository } from '../src/delivery/pickup-point.repository';
import { PickupPointService } from '../src/delivery/pickup-point.service';
import { DeviceRepository } from '../src/device/device.repository';
import { DeviceService } from '../src/device/device.service';
import { FaqRepository } from '../src/faq/faq.repository';
import { FaqService } from '../src/faq/faq.service';
import { PageRepository } from '../src/pages/pages.repository';
import { PageService } from '../src/pages/pages.service';
import { PrismaService } from '../src/prisma';
import { SlugRedirectRepository } from '../src/slug-redirect';

/**
 * Two admin tabs reordering the same list (TASK-2606) — the REAL services and repositories
 * against a REAL Postgres, for each of the 8 lists on `reorderBucket`.
 *
 * Every reorder now carries `expectedIds`, the order the tab LOADED. So:
 *   - the tab's own drag from the order it loaded is saved;
 *   - a second tab that only PERMUTED the same rows is refused (409 REORDER_STALE) and the
 *     first tab's order stays — it used to overwrite it silently;
 *   - a row deleted in another tab is a 409 the panel reloads from, not a 404.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('flat reorders refuse a list that changed since it was loaded (integration)', () => {
  let prisma: PrismaService;
  const tag = randomUUID().slice(0, 8);

  /** Any method, any argument: resolves to nothing. Revalidation, logger, cache, indexer. */
  const inert = (): never =>
    new Proxy({}, { get: () => () => Promise.resolve(undefined) }) as never;

  interface ListCase {
    name: string;
    /** Three fresh rows of this list (in one bucket); their ids. */
    seed: () => Promise<string[]>;
    /** The bucket's ids in the order the admin list hands them out. */
    loaded: () => Promise<string[]>;
    reorder: (payload: { orderedIds: string[]; expectedIds: string[] }) => Promise<unknown>;
    remove: (id: string) => Promise<unknown>;
  }

  const cases: ListCase[] = [];
  /** The attribute definitions' owning category (a bucket of its own). */
  let attributeCategoryId = '';

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [
        PrismaService,
        SlugRedirectRepository,
        PageRepository,
        BannerRepository,
        FaqRepository,
        DeviceRepository,
        BlogRepository,
        CarouselRepository,
        PickupPointRepository,
        AttributeDefinitionRepository,
        CategoryRepository,
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    const revalidation = inert();
    const pages = new PageService(moduleRef.get(PageRepository), revalidation);
    const banners = new BannerService(
      moduleRef.get(BannerRepository),
      revalidation,
      inert() as PinoLogger,
    );
    const faq = new FaqService(moduleRef.get(FaqRepository), revalidation);
    const devices = new DeviceService(
      moduleRef.get(DeviceRepository),
      inert() as PinoLogger,
      revalidation,
    );
    const blog = new BlogService(
      moduleRef.get(BlogRepository),
      revalidation,
      inert(),
      inert() as PinoLogger,
    );
    const carousels = new CarouselService(
      moduleRef.get(CarouselRepository),
      inert(),
      inert(),
      revalidation,
    );
    const pickupPoints = new PickupPointService(moduleRef.get(PickupPointRepository));
    const attributes = new AttributeDefinitionService(
      moduleRef.get(AttributeDefinitionRepository),
      moduleRef.get(CategoryRepository),
      inert(),
      inert(),
      { get: () => undefined } as unknown as ConfigService,
    );

    const three = <T>(make: (n: number) => Promise<{ id: string } & T>) =>
      Promise.all([0, 1, 2].map(async (n) => (await make(n)).id));

    cases.push(
      {
        name: 'pages',
        seed: () =>
          three((n) =>
            prisma.page.create({
              data: { slug: `p${n}-${tag}`, kind: PageKind.INFO, title: `P${n}`, content: '' },
            }),
          ),
        loaded: async () => (await pages.findAllAdmin({})).items.map((row) => row.id),
        reorder: (payload) => pages.reorder(payload),
        remove: (id) => prisma.page.delete({ where: { id } }),
      },
      {
        name: 'banners (one placement)',
        seed: () =>
          three((n) =>
            prisma.banner.create({
              data: { placement: BannerPlacement.PROMO_TILE, title: `B${n} ${tag}`, sortOrder: n },
            }),
          ),
        loaded: async () =>
          (await banners.findAllAdmin({})).items
            .filter((row) => row.placement === BannerPlacement.PROMO_TILE)
            .map((row) => row.id),
        reorder: (payload) =>
          banners.reorderPlacement({ placement: BannerPlacement.PROMO_TILE, ...payload }),
        remove: (id) => prisma.banner.delete({ where: { id } }),
      },
      {
        name: 'FAQ',
        seed: () =>
          three((n) =>
            prisma.faqItem.create({
              data: { question: `Q${n} ${tag}?`, answer: 'a', sortOrder: n },
            }),
          ),
        loaded: async () => (await faq.findAllAdmin({})).items.map((row) => row.id),
        reorder: (payload) => faq.reorder(payload),
        remove: (id) => prisma.faqItem.delete({ where: { id } }),
      },
      {
        name: 'device brands',
        seed: () =>
          three((n) =>
            prisma.deviceBrand.create({
              data: { name: `D${n} ${tag}`, slug: `d${n}-${tag}`, sortOrder: n },
            }),
          ),
        loaded: async () => (await devices.getBrandsWithCount({})).items.map((row) => row.id),
        reorder: (payload) => devices.reorderBrands(payload),
        remove: (id) => prisma.deviceBrand.delete({ where: { id } }),
      },
      {
        name: 'blog categories',
        seed: () =>
          three((n) =>
            prisma.blogCategory.create({
              data: { name: `C${n} ${tag}`, slug: `c${n}-${tag}`, sortOrder: n },
            }),
          ),
        loaded: async () => (await blog.findAllCategoriesAdmin({})).items.map((row) => row.id),
        reorder: (payload) => blog.reorderCategories(payload),
        remove: (id) => prisma.blogCategory.delete({ where: { id } }),
      },
      {
        name: 'carousels',
        seed: () =>
          three((n) =>
            prisma.carousel.create({
              data: { title: `K${n} ${tag}`, source: CarouselSource.NEWEST, sortOrder: n },
            }),
          ),
        loaded: async () => (await carousels.findAllAdmin({})).items.map((row) => row.id),
        reorder: (payload) => carousels.reorder(payload),
        remove: (id) => prisma.carousel.delete({ where: { id } }),
      },
      {
        name: 'pickup points',
        seed: () =>
          three((n) =>
            prisma.pickupPoint.create({
              data: { name: `S${n} ${tag}`, city: 'Київ', address: `Хрещатик, ${n}`, sortOrder: n },
            }),
          ),
        loaded: async () => (await pickupPoints.listAdmin()).map((row) => row.id),
        reorder: (payload) => pickupPoints.reorder(payload),
        remove: (id) => prisma.pickupPoint.delete({ where: { id } }),
      },
      {
        name: 'category attributes',
        seed: async () => {
          attributeCategoryId = (
            await prisma.category.create({ data: { name: `A ${tag}`, slug: `attrs-${tag}` } })
          ).id;
          return three((n) =>
            prisma.attributeDefinition.create({
              data: { categoryId: attributeCategoryId, key: `k${n}`, label: `L${n}`, sortOrder: n },
            }),
          );
        },
        loaded: async () =>
          (await attributes.findByCategory(attributeCategoryId)).map((row) => row.id),
        reorder: (payload) => attributes.reorder(attributeCategoryId, payload),
        remove: (id) => prisma.attributeDefinition.delete({ where: { id } }),
      },
    );
  });

  beforeEach(clean);

  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean(): Promise<void> {
    await prisma.slugRedirect.deleteMany({ where: { oldSlug: { endsWith: `-${tag}` } } });
    await prisma.page.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
    await prisma.banner.deleteMany({ where: { title: { endsWith: tag } } });
    await prisma.faqItem.deleteMany({ where: { question: { contains: tag } } });
    await prisma.deviceBrand.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
    await prisma.blogCategory.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
    await prisma.carousel.deleteMany({ where: { title: { endsWith: tag } } });
    await prisma.pickupPoint.deleteMany({ where: { name: { endsWith: tag } } });
    await prisma.category.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
  }

  /** `loaded` with `first` and `second` swapped. */
  const swap = (loaded: readonly string[], first: string, second: string) =>
    loaded.map((id) => (id === first ? second : id === second ? first : id));

  async function expectReorderStale(attempt: Promise<unknown>): Promise<void> {
    const caught = await attempt.catch((e: unknown) => e);
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'REORDER_STALE' });
  }

  const each = (title: string, body: (list: ListCase) => Promise<void>) =>
    it.each([0, 1, 2, 3, 4, 5, 6, 7])(`%#: ${title}`, async (index) => body(cases[index]));

  each('a drag from the order the tab loaded is saved', async (list) => {
    const [a, b] = await list.seed();
    const loaded = await list.loaded();

    await list.reorder({ orderedIds: swap(loaded, a, b), expectedIds: loaded });

    expect(await list.loaded()).toEqual(swap(loaded, a, b));
  });

  each(
    'a second tab that only permuted the same rows is refused, the first order stays',
    async (list) => {
      const [a, b, c] = await list.seed();
      const loaded = await list.loaded(); // both tabs loaded this
      await list.reorder({ orderedIds: swap(loaded, a, b), expectedIds: loaded }); // tab 1

      await expectReorderStale(
        list.reorder({ orderedIds: swap(loaded, b, c), expectedIds: loaded }), // tab 2
      );
      expect(await list.loaded()).toEqual(swap(loaded, a, b));
    },
  );

  each('a row deleted in another tab is 409 REORDER_STALE, not 404', async (list) => {
    const [a, b, c] = await list.seed();
    const loaded = await list.loaded();
    await list.remove(c);

    await expectReorderStale(list.reorder({ orderedIds: swap(loaded, a, b), expectedIds: loaded }));
  });

  it('covers all 8 lists', () => {
    expect(cases.map((list) => list.name)).toHaveLength(8);
  });
});
