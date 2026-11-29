import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DeliveryRepository } from '../src/delivery/delivery.repository';
import { DeliveryService } from '../src/delivery/delivery.service';
import { PreviewTokenRepository } from '../src/preview-token/preview-token.repository';
import { PrismaService } from '../src/prisma';
import { SeoSettingsRepository } from '../src/seo-settings/seo-settings.repository';
import { SeoSettingsService } from '../src/seo-settings/seo-settings.service';
import { SiteContactRepository } from '../src/site-contact/site-contact.repository';
import { SiteContactService } from '../src/site-contact/site-contact.service';

/**
 * The three settings singletons from two admin tabs (TASK-2537) — the REAL services and
 * repositories against a REAL Postgres: `PUT admin/delivery-settings`, `PUT
 * admin/seo-settings`, `PUT admin/site-contact`.
 *
 * Both operators open the same screen; A saves, then B saves the form it loaded before
 * A's save. B's write must be refused with 409 STALE_WRITE instead of silently putting
 * A's values back.
 *
 * A singleton may not exist yet (a fresh database that was never seeded), and a missing
 * row has no `updatedAt` to echo back. The read therefore creates it first, so the token
 * a form holds is always a real version — the "fresh database" cases below.
 *
 * The singleton rows are shared with every other spec on this database, so each one is
 * snapshotted before the suite and put back after it.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('Settings singletons — a stale save never overwrites a newer one (integration)', () => {
  let prisma: PrismaService;
  let seo: SeoSettingsService;
  let contact: SiteContactService;
  let delivery: DeliveryService;
  let previewTokens: PreviewTokenRepository;

  const SEO_ID = '00000000-0000-0000-0000-000000000002';
  const CONTACT_ID = '00000000-0000-0000-0000-000000000001';
  const DELIVERY_ID = '00000000-0000-0000-0000-000000000003';

  let snapshot: {
    seo: Awaited<ReturnType<PrismaService['seoSettings']['findUnique']>>;
    contact: Awaited<ReturnType<PrismaService['siteContactSettings']['findUnique']>>;
    delivery: Awaited<ReturnType<PrismaService['deliverySetting']['findUnique']>>;
  };

  const revalidation = { revalidate: jest.fn().mockResolvedValue(undefined) };
  const cache = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    del: jest.fn().mockResolvedValue(undefined),
    delByPrefix: jest.fn().mockResolvedValue(undefined),
  };
  const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [
        PrismaService,
        SeoSettingsRepository,
        SiteContactRepository,
        DeliveryRepository,
        PreviewTokenRepository,
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    previewTokens = moduleRef.get(PreviewTokenRepository);
    seo = new SeoSettingsService(moduleRef.get(SeoSettingsRepository), revalidation as never);
    contact = new SiteContactService(moduleRef.get(SiteContactRepository), revalidation as never);
    delivery = new DeliveryService(
      null as never,
      moduleRef.get(DeliveryRepository),
      null as never,
      cache as never,
      { get: () => undefined } as never,
      logger as never,
    );

    snapshot = {
      seo: await prisma.seoSettings.findUnique({ where: { id: SEO_ID } }),
      contact: await prisma.siteContactSettings.findUnique({ where: { id: CONTACT_ID } }),
      delivery: await prisma.deliverySetting.findUnique({ where: { id: DELIVERY_ID } }),
    };
  });

  afterAll(async () => {
    await prisma.seoSettings.deleteMany({ where: { id: SEO_ID } });
    await prisma.siteContactSettings.deleteMany({ where: { id: CONTACT_ID } });
    await prisma.deliverySetting.deleteMany({ where: { id: DELIVERY_ID } });
    if (snapshot.seo) await prisma.seoSettings.create({ data: snapshot.seo });
    if (snapshot.contact) await prisma.siteContactSettings.create({ data: snapshot.contact });
    if (snapshot.delivery) await prisma.deliverySetting.create({ data: snapshot.delivery });
    await prisma.$disconnect();
  });

  /** A distinct millisecond, so a moved `updated_at` cannot coincide with the loaded one. */
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

  function expectStale(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  /**
   * One singleton under test: how to wipe it (a fresh database), read it the way the
   * admin form does, save a form, and which field the two operators fight over.
   */
  interface Singleton {
    name: string;
    wipe: () => Promise<unknown>;
    read: () => Promise<{ updatedAt: Date | null }>;
    save: (body: Record<string, unknown>) => Promise<{ updatedAt: Date | null }>;
    field: string;
    a: unknown;
    b: unknown;
    stored: () => Promise<unknown>;
  }

  const singletons: Singleton[] = [
    {
      name: 'SEO settings',
      wipe: () => prisma.seoSettings.deleteMany({ where: { id: SEO_ID } }),
      read: () => seo.getSettings(),
      // Built outside the call so the not-yet-declared field passes the compiler: the red
      // run must fail on behaviour, not on a type error.
      save: (body) => seo.updateSettings(body as never),
      field: 'defaultMetaTitle',
      a: 'Title from A',
      b: 'Title from B',
      stored: async () =>
        (await prisma.seoSettings.findUniqueOrThrow({ where: { id: SEO_ID } })).defaultMetaTitle,
    },
    {
      name: 'site contact',
      wipe: () => prisma.siteContactSettings.deleteMany({ where: { id: CONTACT_ID } }),
      read: () => contact.getSettings(),
      save: (body) => contact.updateSettings(body as never),
      field: 'workingHours',
      a: 'Пн–Пт 9–18',
      b: 'Пн–Сб 10–20',
      stored: async () =>
        (await prisma.siteContactSettings.findUniqueOrThrow({ where: { id: CONTACT_ID } }))
          .workingHours,
    },
    {
      name: 'delivery settings',
      wipe: () => prisma.deliverySetting.deleteMany({ where: { id: DELIVERY_ID } }),
      read: () => delivery.getSettings(),
      save: (body) => delivery.updateSettings(body as never),
      field: 'courierCityName',
      a: 'Київ',
      b: 'Львів',
      stored: async () =>
        (await prisma.deliverySetting.findUniqueOrThrow({ where: { id: DELIVERY_ID } }))
          .courierCityName,
    },
  ];

  describe.each(singletons)('$name', (s) => {
    const versionOf = async () => {
      const read = await s.read();
      expect(read.updatedAt).toBeInstanceOf(Date);
      return (read.updatedAt as Date).toISOString();
    };

    it('reads a real version on a fresh database, and the row now exists', async () => {
      await s.wipe();

      const version = await versionOf();

      expect(new Date(version).getTime()).toBeGreaterThan(0);
      await expect(s.stored()).resolves.toBeNull();
    });

    it('a fresh database’s first save, from that version, goes through', async () => {
      await s.wipe();
      const version = await versionOf();
      await tick();

      const saved = await s.save({ [s.field]: s.a, expectedUpdatedAt: version });

      expect(saved.updatedAt?.toISOString()).not.toBe(version);
      await expect(s.stored()).resolves.toBe(s.a);
    });

    it('refuses B’s save over A’s newer one — 409 STALE_WRITE, A’s value stays', async () => {
      const version = await versionOf();
      await tick();

      await s.save({ [s.field]: s.a, expectedUpdatedAt: version });
      const caught = await s
        .save({ [s.field]: s.b, expectedUpdatedAt: version })
        .catch((e: unknown) => e);

      expectStale(caught);
      await expect(s.stored()).resolves.toBe(s.a);
    });

    it('a save against a version the row never had is refused, not applied', async () => {
      await versionOf();

      const caught = await s
        .save({ [s.field]: s.b, expectedUpdatedAt: '2000-01-01T00:00:00.000Z' })
        .catch((e: unknown) => e);

      expectStale(caught);
    });
  });

  // The logo routes (upload / pick from library / remove) are separate admin actions on
  // the same row. They DO move the version — the logo is a setting like any other — and
  // answer with the new one, so the open SEO form can carry on from it.
  it('a logo change moves the SEO version, and its answer carries the new one', async () => {
    const version = (await seo.getSettings()).updatedAt.toISOString();
    await tick();
    const logo = seo as unknown as {
      setLogoUrl(url: string | null): Promise<{ updatedAt: Date; logoUrl: string | null }>;
    };

    const afterLogo = await logo.setLogoUrl('http://localhost:3001/uploads/branding/int.svg');

    expect(afterLogo.logoUrl).toBe('http://localhost:3001/uploads/branding/int.svg');
    expect(afterLogo.updatedAt.toISOString()).not.toBe(version);
    const stale = { defaultMetaTitle: 'Stale', expectedUpdatedAt: version };
    expectStale(await seo.updateSettings(stale as never).catch((e: unknown) => e));
    const rebased = {
      defaultMetaTitle: 'Rebased',
      expectedUpdatedAt: afterLogo.updatedAt.toISOString(),
    };
    await expect(seo.updateSettings(rebased as never)).resolves.toMatchObject({
      defaultMetaTitle: 'Rebased',
      logoUrl: 'http://localhost:3001/uploads/branding/int.svg',
    });
  });

  // Revoking every preview link bumps a generation counter on the SEO row. That is a
  // security action, not an edit of the SEO form, and must not make the form stale.
  it('revoking preview links does not make the open SEO form stale', async () => {
    const version = (await seo.getSettings()).updatedAt.toISOString();
    await tick();

    const before = await previewTokens.getVersion();
    await previewTokens.bumpVersion();
    expect(await previewTokens.getVersion()).toBe(before + 1);

    const body = { defaultMetaTitle: 'After revoke', expectedUpdatedAt: version };
    await expect(seo.updateSettings(body as never)).resolves.toMatchObject({
      defaultMetaTitle: 'After revoke',
    });
  });
});
