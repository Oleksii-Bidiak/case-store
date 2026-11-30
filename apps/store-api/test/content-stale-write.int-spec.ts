import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { BannerPlacement, PageKind, PublishStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PinoLogger } from 'nestjs-pino';
import { BannerRepository } from '../src/banners/banners.repository';
import { BannerService } from '../src/banners/banners.service';
import { PickupPointRepository } from '../src/delivery/pickup-point.repository';
import { PickupPointService } from '../src/delivery/pickup-point.service';
import { FaqRepository } from '../src/faq/faq.repository';
import { FaqService } from '../src/faq/faq.service';
import { PageRepository } from '../src/pages/pages.repository';
import { PageService } from '../src/pages/pages.service';
import { PrismaService } from '../src/prisma';
import { RevalidationNotifier } from '../src/publishing';
import { SlugRedirectRepository } from '../src/slug-redirect';

/**
 * Content editors from two admin tabs (TASK-2537) — the REAL services and repositories
 * against a REAL Postgres: info/legal pages, banners, FAQ items and pickup points. For
 * each edit form: both operators load, A saves, B saves what B loaded → 409 STALE_WRITE
 * and A's data stays.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('content admin edits — a stale save never overwrites a newer one (integration)', () => {
  let prisma: PrismaService;
  let pages: PageService;
  let banners: BannerService;
  let faq: FaqService;
  let pickupPoints: PickupPointService;

  const tag = randomUUID().slice(0, 8);
  let pageId: string;
  let bannerId: string;
  let faqId: string;
  let pickupPointId: string;

  /** Any method, any argument: resolves to nothing. Revalidation, logger. */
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
        PickupPointRepository,
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    const revalidation = inert() as RevalidationNotifier;
    pages = new PageService(moduleRef.get(PageRepository), revalidation);
    banners = new BannerService(
      moduleRef.get(BannerRepository),
      revalidation,
      inert() as PinoLogger,
    );
    faq = new FaqService(moduleRef.get(FaqRepository), revalidation);
    pickupPoints = new PickupPointService(moduleRef.get(PickupPointRepository));
  });

  beforeEach(async () => {
    await clean();
    pageId = (
      await prisma.page.create({
        data: {
          slug: `terms-${tag}`,
          kind: PageKind.INFO,
          title: 'Умови',
          content: '<p>v1</p>',
          status: PublishStatus.PUBLISHED,
          publishedAt: new Date(),
          isActive: true,
        },
      })
    ).id;
    bannerId = (
      await prisma.banner.create({
        data: { placement: BannerPlacement.HERO_SLIDE, title: `Hero ${tag}`, sortOrder: 900 },
      })
    ).id;
    faqId = (
      await prisma.faqItem.create({
        data: { question: `Delivery ${tag}?`, answer: 'Nova Poshta', sortOrder: 900 },
      })
    ).id;
    pickupPointId = (
      await prisma.pickupPoint.create({
        data: { name: `Shop ${tag}`, city: 'Київ', address: 'Хрещатик, 1', sortOrder: 900 },
      })
    ).id;
  });

  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  async function clean(): Promise<void> {
    await prisma.slugRedirect.deleteMany({ where: { oldSlug: { endsWith: `-${tag}` } } });
    await prisma.page.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
    await prisma.banner.deleteMany({ where: { title: { endsWith: tag } } });
    await prisma.faqItem.deleteMany({ where: { question: { contains: tag } } });
    await prisma.pickupPoint.deleteMany({ where: { name: { endsWith: tag } } });
  }

  const iso = (value: Date | string): string => new Date(value).toISOString();

  function expectStale(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  // ─── PUT /admin/pages/:id ─────────────────────────────────────────────────────

  describe('page', () => {
    const load = async () => iso((await pages.findByIdAdmin(pageId)).updatedAt);

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s title stays', async () => {
      const version = await load();

      await pages.update(pageId, { title: 'From A' }, version);
      const caught = await pages
        .update(pageId, { content: '<p>From B</p>' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.page.findUniqueOrThrow({ where: { id: pageId } });
      expect(row.title).toBe('From A');
      expect(row.content).toBe('<p>v1</p>');
    });

    it('a stale rename of a live page records no redirect and keeps the slug', async () => {
      const version = await load();

      await pages.update(pageId, { title: 'From A' }, version);
      const caught = await pages
        .update(pageId, { slug: `moved-${tag}` }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.page.findUniqueOrThrow({ where: { id: pageId } });
      expect(row.slug).toBe(`terms-${tag}`);
      expect(await prisma.slugRedirect.count({ where: { oldSlug: `terms-${tag}` } })).toBe(0);
    });

    it('lets a save from the current version through; the echo carries the version it produced', async () => {
      const version = await load();

      const saved = await pages.update(pageId, { slug: `renamed-${tag}` }, version);

      expect(saved.slug).toBe(`renamed-${tag}`);
      expect(iso(saved.updatedAt)).not.toBe(version);
      const row = await prisma.page.findUniqueOrThrow({ where: { id: pageId } });
      expect(iso(saved.updatedAt)).toBe(iso(row.updatedAt));
    });
  });

  // ─── PATCH /admin/pages/:id/publish | /unpublish (TASK-2673) ──────────────────

  describe('page publish / unpublish from the list row', () => {
    const load = async () => iso((await pages.findByIdAdmin(pageId)).updatedAt);
    const toDraft = () =>
      prisma.page.update({
        where: { id: pageId },
        data: { status: PublishStatus.DRAFT, publishedAt: null, isActive: false },
      });

    it('refuses B’s publish over A’s unpublish — 409 STALE_WRITE, the page stays a draft', async () => {
      const version = await load();

      await pages.unpublish(pageId, version);
      const caught = await pages.publish(pageId, version).catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.page.findUniqueOrThrow({ where: { id: pageId } });
      expect(row.status).toBe(PublishStatus.DRAFT);
      expect(row.isActive).toBe(false);
    });

    it('refuses B’s unpublish over A’s publish — 409 STALE_WRITE, the page stays live', async () => {
      await toDraft();
      const version = await load();

      await pages.publish(pageId, version);
      const caught = await pages.unpublish(pageId, version).catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.page.findUniqueOrThrow({ where: { id: pageId } });
      expect(row.status).toBe(PublishStatus.PUBLISHED);
      expect(row.isActive).toBe(true);
    });

    it('lets a row action from the current version through and moves the version on', async () => {
      const version = await load();

      const hidden = await pages.unpublish(pageId, version);
      expect(hidden.status).toBe(PublishStatus.DRAFT);
      expect(iso(hidden.updatedAt)).not.toBe(version);

      const shown = await pages.publish(pageId, iso(hidden.updatedAt));
      expect(shown.status).toBe(PublishStatus.PUBLISHED);
      const row = await prisma.page.findUniqueOrThrow({ where: { id: pageId } });
      expect(iso(shown.updatedAt)).toBe(iso(row.updatedAt));
    });

    it('a page deleted meanwhile is a 404, not a 409', async () => {
      const version = await load();
      await prisma.page.delete({ where: { id: pageId } });

      const caught = await pages.publish(pageId, version).catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(404);
    });
  });

  // ─── PUT /admin/banners/:id ───────────────────────────────────────────────────

  describe('banner', () => {
    const load = async () => iso((await banners.findByIdAdmin(bannerId)).updatedAt);

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s title stays', async () => {
      const version = await load();

      await banners.update(bannerId, { title: `From A ${tag}` }, version);
      const caught = await banners
        .update(bannerId, { subtitle: 'From B' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.banner.findUniqueOrThrow({ where: { id: bannerId } });
      expect(row.title).toBe(`From A ${tag}`);
      expect(row.subtitle).toBeNull();
    });

    it('a stale placement move is refused too — the banner stays where A left it', async () => {
      const version = await load();

      await banners.update(bannerId, { title: `From A ${tag}` }, version);
      const caught = await banners
        .update(bannerId, { placement: BannerPlacement.PROMO_BANNER }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.banner.findUniqueOrThrow({ where: { id: bannerId } });
      expect(row.placement).toBe(BannerPlacement.HERO_SLIDE);
      expect(row.sortOrder).toBe(900);
    });

    it('lets a save (and a move) from the current version through and moves the version on', async () => {
      const version = await load();

      const saved = await banners.update(
        bannerId,
        { title: `Moved ${tag}`, placement: BannerPlacement.PROMO_BANNER },
        version,
      );

      expect(saved.placement).toBe(BannerPlacement.PROMO_BANNER);
      expect(iso(saved.updatedAt)).not.toBe(version);
      const row = await prisma.banner.findUniqueOrThrow({ where: { id: bannerId } });
      expect(iso(saved.updatedAt)).toBe(iso(row.updatedAt));
    });
  });

  // ─── PATCH /admin/banners/:id/publish | /unpublish (TASK-2673) ────────────────

  describe('banner publish / unpublish from the list row', () => {
    const load = async () => iso((await banners.findByIdAdmin(bannerId)).updatedAt);
    const toLive = () =>
      prisma.banner.update({
        where: { id: bannerId },
        data: { status: PublishStatus.PUBLISHED, publishedAt: new Date() },
      });

    it('refuses B’s unpublish over A’s publish — 409 STALE_WRITE, the banner stays live', async () => {
      const version = await load();

      await banners.publish(bannerId, version);
      const caught = await banners.unpublish(bannerId, version).catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.banner.findUniqueOrThrow({ where: { id: bannerId } });
      expect(row.status).toBe(PublishStatus.PUBLISHED);
    });

    it('refuses B’s publish over A’s unpublish — 409 STALE_WRITE, the banner stays a draft', async () => {
      await toLive();
      const version = await load();

      await banners.unpublish(bannerId, version);
      const caught = await banners.publish(bannerId, version).catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.banner.findUniqueOrThrow({ where: { id: bannerId } });
      expect(row.status).toBe(PublishStatus.DRAFT);
      expect(row.publishedAt).toBeNull();
    });

    it('lets a row action from the current version through and moves the version on', async () => {
      const version = await load();

      const shown = await banners.publish(bannerId, version);
      expect(shown.status).toBe(PublishStatus.PUBLISHED);
      expect(iso(shown.updatedAt)).not.toBe(version);

      const hidden = await banners.unpublish(bannerId, iso(shown.updatedAt));
      expect(hidden.status).toBe(PublishStatus.DRAFT);
      const row = await prisma.banner.findUniqueOrThrow({ where: { id: bannerId } });
      expect(iso(hidden.updatedAt)).toBe(iso(row.updatedAt));
    });

    it('a banner deleted meanwhile is a 404, not a 409', async () => {
      const version = await load();
      await prisma.banner.delete({ where: { id: bannerId } });

      const caught = await banners.unpublish(bannerId, version).catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(404);
    });
  });

  // ─── PUT /admin/faq/:id ───────────────────────────────────────────────────────

  describe('FAQ item', () => {
    const load = async () => iso((await faq.findById(faqId)).updatedAt);

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s answer stays', async () => {
      const version = await load();

      await faq.update(faqId, { answer: 'Meest' }, version);
      const caught = await faq
        .update(faqId, { question: `Shipping ${tag}?` }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.faqItem.findUniqueOrThrow({ where: { id: faqId } });
      expect(row.answer).toBe('Meest');
      expect(row.question).toBe(`Delivery ${tag}?`);
    });

    it('the list’s show/hide toggle is the same PUT and is guarded the same way', async () => {
      const version = await load();

      await faq.update(faqId, { answer: 'Meest' }, version);
      const caught = await faq.update(faqId, { isActive: false }, version).catch((e) => e);

      expectStale(caught);
      expect((await prisma.faqItem.findUniqueOrThrow({ where: { id: faqId } })).isActive).toBe(
        true,
      );
    });

    it('lets a save from the current version through and moves the version on', async () => {
      const version = await load();

      const saved = await faq.update(faqId, { answer: 'Ukrposhta' }, version);

      expect(saved.answer).toBe('Ukrposhta');
      expect(iso(saved.updatedAt)).not.toBe(version);
    });
  });

  // ─── PUT /admin/pickup-points/:id ─────────────────────────────────────────────

  describe('pickup point', () => {
    const load = async () => {
      const point = (await pickupPoints.listAdmin()).find((p) => p.id === pickupPointId);
      if (!point) throw new Error('pickup point not listed');
      return iso(point.updatedAt);
    };

    it('the admin list carries updatedAt', async () => {
      const point = (await pickupPoints.listAdmin()).find((p) => p.id === pickupPointId);
      expect(point?.updatedAt).toBeInstanceOf(Date);
    });

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s address stays', async () => {
      const version = await load();

      await pickupPoints.update(pickupPointId, { address: 'Хрещатик, 2' }, version);
      const caught = await pickupPoints
        .update(pickupPointId, { phone: '+380441234567' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.pickupPoint.findUniqueOrThrow({ where: { id: pickupPointId } });
      expect(row.address).toBe('Хрещатик, 2');
      expect(row.phone).toBeNull();
    });

    it('lets a save from the current version through; the echo carries the version it produced', async () => {
      const version = await load();

      const saved = await pickupPoints.update(pickupPointId, { isActive: false }, version);

      expect(saved.isActive).toBe(false);
      expect(iso(saved.updatedAt)).not.toBe(version);
      const row = await prisma.pickupPoint.findUniqueOrThrow({ where: { id: pickupPointId } });
      expect(iso(saved.updatedAt)).toBe(iso(row.updatedAt));
    });
  });
});
