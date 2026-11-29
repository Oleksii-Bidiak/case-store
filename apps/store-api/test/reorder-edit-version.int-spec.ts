import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import {
  BannerPlacement,
  CarouselSource,
  HomeBlockType,
  PageKind,
  PublishStatus,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { PinoLogger } from 'nestjs-pino';
import { AttributeDefinitionRepository } from '../src/attribute-definition/attribute-definition.repository';
import { BannerRepository } from '../src/banners/banners.repository';
import { BannerService } from '../src/banners/banners.service';
import { BlogRepository } from '../src/blog/blog.repository';
import { CarouselRepository } from '../src/carousels/carousels.repository';
import { CategoryRepository } from '../src/category/category.repository';
import { CategoryService } from '../src/category/category.service';
import { DeviceRepository } from '../src/device/device.repository';
import { DeviceService } from '../src/device/device.service';
import { PickupPointRepository } from '../src/delivery/pickup-point.repository';
import { FaqRepository } from '../src/faq/faq.repository';
import { FaqService } from '../src/faq/faq.service';
import { HomeBlockRepository } from '../src/home-block/home-block.repository';
import { PageRepository } from '../src/pages/pages.repository';
import { PageService } from '../src/pages/pages.service';
import { PrismaService } from '../src/prisma';
import { RevalidationNotifier } from '../src/publishing';
import { SlugRedirectRepository } from '../src/slug-redirect';

/**
 * A reorder is not an edit (TASK-2667) — the REAL services and repositories against a REAL
 * Postgres.
 *
 * Every admin edit form carries the row's `updatedAt` as its version token (TASK-2537). A
 * drag in the list rewrites the siblings' `sortOrder`, and none of the forms shows or sends
 * `sortOrder` — so a reorder must not move that token, or operator A, who opened a row's
 * form, is refused with «змінив інший співробітник» after operator B merely dragged the list.
 * For each list: A loads the form, B reorders (the row really moves), A saves what A loaded
 * → the save goes through.
 *
 * A category dragged under ANOTHER parent is the exception: `parentId` IS on the category
 * form, so that move is a real change and the moved row's old token is refused.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('a reorder never moves an edit form’s version token (integration)', () => {
  let prisma: PrismaService;
  let pages: PageService;
  let pageRepository: PageRepository;
  let banners: BannerService;
  let bannerRepository: BannerRepository;
  let faq: FaqService;
  let faqRepository: FaqRepository;
  let devices: DeviceService;
  let deviceRepository: DeviceRepository;
  let categories: CategoryService;
  let homeBlocks: HomeBlockRepository;
  let attributes: AttributeDefinitionRepository;
  let blog: BlogRepository;
  let carousels: CarouselRepository;
  let pickupPoints: PickupPointRepository;

  const tag = randomUUID().slice(0, 8);

  /** Any method, any argument: resolves to nothing. Revalidation, logger, cache, indexer. */
  const inert = (): never =>
    new Proxy({}, { get: () => () => Promise.resolve(undefined) }) as never;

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
        CategoryRepository,
        HomeBlockRepository,
        AttributeDefinitionRepository,
        BlogRepository,
        CarouselRepository,
        PickupPointRepository,
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    const revalidation = inert() as RevalidationNotifier;
    pageRepository = moduleRef.get(PageRepository);
    pages = new PageService(pageRepository, revalidation);
    bannerRepository = moduleRef.get(BannerRepository);
    banners = new BannerService(bannerRepository, revalidation, inert() as PinoLogger);
    faqRepository = moduleRef.get(FaqRepository);
    faq = new FaqService(faqRepository, revalidation);
    deviceRepository = moduleRef.get(DeviceRepository);
    devices = new DeviceService(deviceRepository, inert() as PinoLogger, revalidation);
    categories = new CategoryService(
      moduleRef.get(CategoryRepository),
      inert(),
      inert(),
      inert(),
      inert(),
      inert(),
    );
    homeBlocks = moduleRef.get(HomeBlockRepository);
    attributes = moduleRef.get(AttributeDefinitionRepository);
    blog = moduleRef.get(BlogRepository);
    carousels = moduleRef.get(CarouselRepository);
    pickupPoints = moduleRef.get(PickupPointRepository);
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
    await prisma.homeBlock.deleteMany({ where: { title: { endsWith: tag } } });
    await prisma.blogCategory.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
    await prisma.carousel.deleteMany({ where: { title: { endsWith: tag } } });
    await prisma.pickupPoint.deleteMany({ where: { name: { endsWith: tag } } });
    await prisma.category.deleteMany({
      where: { slug: { endsWith: `-${tag}` }, parentId: { not: null } },
    });
    await prisma.category.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
  }

  const iso = (value: Date | string): string => new Date(value).toISOString();

  /**
   * B's drag: the list as the admin panel loaded it, with `first` and `second` swapped —
   * both rows really change slot. Returns the payload the panel sends.
   */
  function swap(loaded: readonly string[], first: string, second: string) {
    const orderedIds = loaded.map((id) => (id === first ? second : id === second ? first : id));
    return { orderedIds, expectedIds: [...loaded] };
  }

  /** A's save must go through: no 409, and A's change is stored. */
  async function expectSaved<T>(save: Promise<T>): Promise<T> {
    const result = await save.catch((e: unknown) => e);
    if (result instanceof HttpException) {
      throw new Error(
        `save refused: ${result.getStatus()} ${JSON.stringify(result.getResponse())}`,
      );
    }
    return result as T;
  }

  // ─── Flat lists ───────────────────────────────────────────────────────────────

  it('page: a save from before B’s reorder goes through', async () => {
    const a = await prisma.page.create({
      data: { slug: `a-${tag}`, kind: PageKind.INFO, title: 'A', content: '<p>a</p>' },
    });
    const b = await prisma.page.create({
      data: { slug: `b-${tag}`, kind: PageKind.INFO, title: 'B', content: '<p>b</p>' },
    });
    const version = iso((await pages.findByIdAdmin(a.id)).updatedAt);

    const loaded = (await pageRepository.findAllAdmin({})).pages.map((p) => p.id);
    await pages.reorder(swap(loaded, a.id, b.id));
    // The drag really moved A — to B's old slot.
    expect((await prisma.page.findUniqueOrThrow({ where: { id: a.id } })).sortOrder).toBe(
      loaded.indexOf(b.id),
    );

    const saved = await expectSaved(pages.update(a.id, { title: 'From A' }, version));
    expect(saved.title).toBe('From A');
    // A real content edit still moves the version on.
    expect(iso(saved.updatedAt)).not.toBe(version);
  });

  it('banner: a save from before B’s reorder of the placement goes through', async () => {
    const a = await prisma.banner.create({
      data: { placement: BannerPlacement.HERO_SLIDE, title: `A ${tag}`, sortOrder: 900 },
    });
    const b = await prisma.banner.create({
      data: { placement: BannerPlacement.HERO_SLIDE, title: `B ${tag}`, sortOrder: 901 },
    });
    const version = iso((await banners.findByIdAdmin(a.id)).updatedAt);

    const loaded = (await bannerRepository.findAllAdmin({})).banners
      .filter((banner) => banner.placement === BannerPlacement.HERO_SLIDE)
      .map((banner) => banner.id);
    await banners.reorderPlacement({
      placement: BannerPlacement.HERO_SLIDE,
      ...swap(loaded, a.id, b.id),
    });
    // Written through the placement scope — A really took B's slot.
    expect((await prisma.banner.findUniqueOrThrow({ where: { id: a.id } })).sortOrder).toBe(
      loaded.indexOf(b.id),
    );

    const saved = await expectSaved(banners.update(a.id, { title: `From A ${tag}` }, version));
    expect(saved.title).toBe(`From A ${tag}`);
  });

  it('FAQ item: a save from before B’s reorder goes through', async () => {
    const a = await prisma.faqItem.create({
      data: { question: `A ${tag}?`, answer: 'a', sortOrder: 900 },
    });
    const b = await prisma.faqItem.create({
      data: { question: `B ${tag}?`, answer: 'b', sortOrder: 901 },
    });
    const version = iso((await faq.findById(a.id)).updatedAt);

    const loaded = (await faqRepository.findAllAdmin({})).items.map((item) => item.id);
    await faq.reorder(swap(loaded, a.id, b.id));

    const saved = await expectSaved(faq.update(a.id, { answer: 'From A' }, version));
    expect(saved.answer).toBe('From A');
  });

  it('device brand: a save from before B’s reorder goes through', async () => {
    const a = await prisma.deviceBrand.create({
      data: { name: `A ${tag}`, slug: `a-${tag}`, sortOrder: 900 },
    });
    const b = await prisma.deviceBrand.create({
      data: { name: `B ${tag}`, slug: `b-${tag}`, sortOrder: 901 },
    });
    const version = iso(a.updatedAt);

    const loaded = (await deviceRepository.findBrandsWithCount({})).brands.map((r) => r.brand.id);
    await devices.reorderBrands(swap(loaded, a.id, b.id));

    const saved = await expectSaved(devices.updateBrand(a.id, { name: `From A ${tag}` }, version));
    expect(saved.name).toBe(`From A ${tag}`);
  });

  it('category attribute: a save from before B’s reorder goes through', async () => {
    const category = await prisma.category.create({
      data: { name: `Attrs ${tag}`, slug: `attrs-${tag}` },
    });
    const a = await prisma.attributeDefinition.create({
      data: { categoryId: category.id, key: 'material', label: 'Матеріал', sortOrder: 0 },
    });
    const b = await prisma.attributeDefinition.create({
      data: { categoryId: category.id, key: 'colour', label: 'Колір', sortOrder: 1 },
    });
    const version = iso(a.updatedAt);

    const { orderedIds, expectedIds } = swap([a.id, b.id], a.id, b.id);
    await attributes.reorder(category.id, orderedIds, expectedIds);

    const saved = await expectSaved(attributes.update(a.id, { label: 'Склад' }, version));
    expect(saved.label).toBe('Склад');
  });

  it('blog category: a save from before B’s reorder goes through', async () => {
    const a = await prisma.blogCategory.create({
      data: { name: `A ${tag}`, slug: `a-${tag}`, sortOrder: 900 },
    });
    const b = await prisma.blogCategory.create({
      data: { name: `B ${tag}`, slug: `b-${tag}`, sortOrder: 901 },
    });
    const version = iso(a.updatedAt);

    const loaded = (await blog.findAllCategories()).map((category) => category.id);
    const { orderedIds, expectedIds } = swap(loaded, a.id, b.id);
    await blog.reorderCategories(orderedIds, expectedIds);
    expect((await prisma.blogCategory.findUniqueOrThrow({ where: { id: a.id } })).sortOrder).toBe(
      loaded.indexOf(b.id),
    );

    const saved = await expectSaved(blog.updateCategory(a.id, { name: `From A ${tag}` }, version));
    expect(saved.name).toBe(`From A ${tag}`);
  });

  it('carousel: a save from before B’s reorder goes through', async () => {
    const a = await prisma.carousel.create({
      data: { title: `A ${tag}`, source: CarouselSource.MANUAL, sortOrder: 900 },
    });
    const b = await prisma.carousel.create({
      data: { title: `B ${tag}`, source: CarouselSource.MANUAL, sortOrder: 901 },
    });
    const version = iso(a.updatedAt);

    const loaded = (await carousels.findAllAdmin()).carousels.map((carousel) => carousel.id);
    const { orderedIds, expectedIds } = swap(loaded, a.id, b.id);
    await carousels.reorder(orderedIds, expectedIds);
    expect((await prisma.carousel.findUniqueOrThrow({ where: { id: a.id } })).sortOrder).toBe(
      loaded.indexOf(b.id),
    );

    const saved = await expectSaved(carousels.update(a.id, { title: `From A ${tag}` }, version));
    expect(saved.title).toBe(`From A ${tag}`);
  });

  it('pickup point: a save from before B’s reorder goes through', async () => {
    const point = (name: string, sortOrder: number) =>
      prisma.pickupPoint.create({
        data: { name: `${name} ${tag}`, city: 'Київ', address: 'вул. Хрещатик, 1', sortOrder },
      });
    const a = await point('A', 900);
    const b = await point('B', 901);
    const version = iso(a.updatedAt);

    const loaded = (await pickupPoints.listAll()).map((row) => row.id);
    const { orderedIds, expectedIds } = swap(loaded, a.id, b.id);
    await pickupPoints.reorderAll(orderedIds, expectedIds);
    expect((await prisma.pickupPoint.findUniqueOrThrow({ where: { id: a.id } })).sortOrder).toBe(
      loaded.indexOf(b.id),
    );

    const saved = await expectSaved(
      pickupPoints.update(a.id, { address: 'вул. Хрещатик, 2' }, version),
    );
    expect(saved.address).toBe('вул. Хрещатик, 2');
  });

  // ─── Home blocks: reorder, and the insert that shifts the page ───────────────

  it('home block: a save from before B’s reorder goes through', async () => {
    const a = await homeBlocks.create(tabsBlock(`A ${tag}`));
    const b = await homeBlocks.create(tabsBlock(`B ${tag}`));
    const version = iso(a.updatedAt);

    const loaded = (await homeBlocks.findAll()).map((block) => block.id);
    const { orderedIds, expectedIds } = swap(loaded, a.id, b.id);
    await homeBlocks.reorder(orderedIds, expectedIds);

    const saved = await expectSaved(homeBlocks.update(a.id, { title: `From A ${tag}` }, version));
    expect(saved.title).toBe(`From A ${tag}`);
  });

  it('home block: a block inserted above does not refuse the save of the one it pushed down', async () => {
    const a = await homeBlocks.create({ ...tabsBlock(`A ${tag}`), position: 0 });
    const version = iso(a.updatedAt);

    await homeBlocks.create({ ...tabsBlock(`New ${tag}`), position: 0 });
    expect((await prisma.homeBlock.findUniqueOrThrow({ where: { id: a.id } })).sortOrder).toBe(1);

    const saved = await expectSaved(homeBlocks.update(a.id, { title: `From A ${tag}` }, version));
    expect(saved.title).toBe(`From A ${tag}`);
  });

  function tabsBlock(title: string) {
    return {
      type: HomeBlockType.TABS,
      title,
      carouselId: null,
      tabCarouselIds: [],
      status: PublishStatus.DRAFT,
      publishedAt: null,
      scheduledAt: null,
    };
  }

  // ─── Category tree ────────────────────────────────────────────────────────────

  describe('category tree', () => {
    let parentId: string;
    let otherParentId: string;
    let x: string;
    let s1: string;
    let s2: string;

    beforeEach(async () => {
      parentId = (await prisma.category.create({ data: { name: `P ${tag}`, slug: `p-${tag}` } }))
        .id;
      otherParentId = (
        await prisma.category.create({ data: { name: `Q ${tag}`, slug: `q-${tag}` } })
      ).id;
      const child = async (name: string, sortOrder: number) =>
        (
          await prisma.category.create({
            data: {
              name: `${name} ${tag}`,
              slug: `${name.toLowerCase()}-${tag}`,
              parentId,
              sortOrder,
            },
          })
        ).id;
      x = await child('X', 0);
      s1 = await child('S1', 1);
      s2 = await child('S2', 2);
    });

    const load = async (id: string) => iso((await categories.findById(id)).updatedAt);

    it('a save from before B’s reorder of the siblings goes through', async () => {
      const version = await load(s1);

      await categories.reorderTree({ groups: [{ parentId, orderedIds: [s1, x, s2] }] });

      const saved = await expectSaved(categories.update(s1, { description: 'From A' }, version));
      expect(saved.description).toBe('From A');
    });

    it('a sibling closed up behind a category moved away in its form keeps its token', async () => {
      const version = await load(s2);

      await categories.update(x, { parentId: otherParentId }, await load(x));
      expect((await prisma.category.findUniqueOrThrow({ where: { id: s2 } })).sortOrder).toBe(1);

      const saved = await expectSaved(categories.update(s2, { description: 'From A' }, version));
      expect(saved.description).toBe('From A');
    });

    it('a category DRAGGED under another parent is a real change: its old token is refused', async () => {
      const movedVersion = await load(x);
      const siblingVersion = await load(s1);

      await categories.reorderTree({
        groups: [
          { parentId, orderedIds: [s1, s2] },
          { parentId: otherParentId, orderedIds: [x] },
        ],
      });

      const caught = await categories
        .update(x, { description: 'From A' }, movedVersion)
        .catch((e: unknown) => e);
      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(409);

      // …while the sibling that only closed up keeps its token.
      await expectSaved(categories.update(s1, { description: 'From A' }, siblingVersion));
    });
  });
});
