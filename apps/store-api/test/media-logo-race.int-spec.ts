import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { MediaRepository } from '../src/media/media.repository';
import { MediaService } from '../src/media/media.service';
import { MediaUsageRepository } from '../src/media/media-usage.repository';
import { PrismaService } from '../src/prisma';
import { SeoSettingsRepository } from '../src/seo-settings/seo-settings.repository';
import { SeoSettingsService } from '../src/seo-settings/seo-settings.service';
import { StoreLogoService } from '../src/seo-settings/store-logo.service';

/**
 * TASK-2517 — «delete a media asset» racing «pick it as the store logo», the REAL
 * services and repositories against a REAL Postgres.
 *
 * Each side used to be check-then-write with nothing between: the delete asked "is it
 * used?" and then deleted, the pick asked "does it exist?" and then wrote `logoUrl`. Two
 * admins acting at once could both pass, leaving the storefront logo pointing at a file
 * that is gone. Whatever the interleaving, exactly one side may win: the delete answers
 * 409 MEDIA_IN_USE, or the pick answers 404 — and `logoUrl` never names a deleted asset.
 *
 * The interleavings are forced, not hoped for: a spy runs the other side in the middle
 * of one side's check-then-write and gives it time to finish. With no lock it does
 * finish, and the logo dangles; with the lock it waits.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('Media asset delete ↔ logo pick (integration, TASK-2517)', () => {
  let prisma: PrismaService;
  let media: MediaService;
  let logo: StoreLogoService;
  let seoRepository: SeoSettingsRepository;
  let usage: MediaUsageRepository;

  const SEO_ID = '00000000-0000-0000-0000-000000000002';
  const s = randomUUID().slice(0, 8);
  const assetIds: string[] = [];
  let logoBefore: string | null = null;

  const uploads = { removeByUrl: jest.fn().mockResolvedValue(undefined) };
  const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  /** How long the other side gets to finish while this side is paused mid-way. */
  const OTHER_SIDE_MS = 300;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [PrismaService, MediaUsageRepository, MediaRepository, SeoSettingsRepository],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    usage = moduleRef.get(MediaUsageRepository);
    seoRepository = moduleRef.get(SeoSettingsRepository);
    media = new MediaService(
      moduleRef.get(MediaRepository),
      usage,
      uploads as never,
      logger as never,
    );
    const settings = new SeoSettingsService(seoRepository, {
      revalidate: jest.fn().mockResolvedValue(undefined),
    } as never);
    logo = new StoreLogoService(
      settings,
      { save: jest.fn(), delete: jest.fn() } as never,
      null as never,
      { get: () => undefined } as never,
      media,
    );

    logoBefore = (await seoRepository.findSettings()).logoUrl;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await prisma.seoSettings.update({ where: { id: SEO_ID }, data: { logoUrl: logoBefore } });
    await prisma.mediaAsset.deleteMany({ where: { id: { in: assetIds } } });
    await prisma.$disconnect();
  });

  async function makeAsset(name: string) {
    const row = await prisma.mediaAsset.create({
      data: { url: `http://int.test/uploads/media/${s}-${name}.webp`, mime: 'image/webp' },
    });
    assetIds.push(row.id);
    return row;
  }

  /** The invariant: the logo names no asset that is gone. */
  async function expectNoDanglingLogo(): Promise<void> {
    const { logoUrl } = await prisma.seoSettings.findUniqueOrThrow({ where: { id: SEO_ID } });
    if (logoUrl === null) return;
    const asset = await prisma.mediaAsset.findFirst({ where: { url: logoUrl } });
    expect({ logoUrl, assetExists: asset !== null }).toEqual({ logoUrl, assetExists: true });
  }

  function statusOf(result: PromiseSettledResult<unknown>): number | 'ok' {
    if (result.status === 'fulfilled') return 'ok';
    return (result.reason as HttpException).getStatus?.() ?? -1;
  }

  it('the pick lands while the delete is between its usage check and its delete', async () => {
    const asset = await makeAsset('pick-mid-delete');
    let pick: Promise<unknown> | undefined;
    const realCheck = usage.findUsageForUrl.bind(usage);
    jest.spyOn(usage, 'findUsageForUrl').mockImplementationOnce(async (...args) => {
      const found = await realCheck(...args);
      pick = logo.setLogoFromLibrary(asset.id);
      pick.catch(() => undefined);
      await sleep(OTHER_SIDE_MS);
      return found;
    });

    const [deleted] = await Promise.allSettled([media.delete(asset.id)]);
    const [picked] = await Promise.allSettled([pick]);

    await expectNoDanglingLogo();
    // The delete held the asset: it went, and the pick found nothing to point at.
    expect([statusOf(deleted), statusOf(picked)]).toEqual(['ok', 404]);
  });

  it('the delete lands while the pick is between reading the asset and writing the logo', async () => {
    const asset = await makeAsset('delete-mid-pick');
    let deletion: Promise<unknown> | undefined;
    const realWrite = seoRepository.setLogoUrl.bind(seoRepository);
    jest.spyOn(seoRepository, 'setLogoUrl').mockImplementationOnce(async (...args) => {
      deletion = media.delete(asset.id);
      deletion.catch(() => undefined);
      await sleep(OTHER_SIDE_MS);
      return realWrite(...args);
    });

    const [picked] = await Promise.allSettled([logo.setLogoFromLibrary(asset.id)]);
    const [deleted] = await Promise.allSettled([deletion]);

    await expectNoDanglingLogo();
    // The pick held the asset: it is the logo now, so the delete is refused.
    expect([statusOf(picked), statusOf(deleted)]).toEqual(['ok', 409]);
    expect(
      ((deleted as PromiseRejectedResult).reason as HttpException).getResponse(),
    ).toMatchObject({ error: 'MEDIA_IN_USE' });
  });

  it('never leaves a dangling logo when both run at once, again and again', async () => {
    for (let round = 0; round < 10; round += 1) {
      const asset = await makeAsset(`both-${round}`);

      const results = await Promise.allSettled([
        media.delete(asset.id),
        logo.setLogoFromLibrary(asset.id),
      ]);

      await expectNoDanglingLogo();
      // Exactly one side wins.
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    }
  });

  it('refuses to delete the current logo with the stable code MEDIA_IN_USE', async () => {
    const asset = await makeAsset('in-use');
    await logo.setLogoFromLibrary(asset.id);

    const caught = await media.delete(asset.id).catch((e: unknown) => e);

    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({
      error: 'MEDIA_IN_USE',
      message: expect.stringMatching(/still used/),
    });
    expect(await prisma.mediaAsset.findUnique({ where: { id: asset.id } })).not.toBeNull();
  });
});
