import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { PinoLogger } from 'nestjs-pino';
import { ImageUploadService } from '../src/uploads';
import { MediaRepository } from '../src/media/media.repository';
import { MediaService } from '../src/media/media.service';
import { MediaUsageRepository } from '../src/media/media-usage.repository';
import { PrismaService } from '../src/prisma';
import { MeiliClient } from '../src/search/meili.client';
import { SearchSynonymsRepository } from '../src/search-synonyms/search-synonyms.repository';
import { SearchSynonymsService } from '../src/search-synonyms/search-synonyms.service';

/**
 * Two admin editors that used to overwrite silently (TASK-2537) — the REAL services and
 * repositories against a REAL Postgres:
 *  - a media asset's alt text and tags (`PATCH /admin/media/:id`). The client edits them
 *    as autosave fields, so every autosave carries the `updatedAt` the panel holds and
 *    takes the new one from the answer;
 *  - the whole search-synonym list (`PUT /admin/search/synonyms`), guarded by a
 *    fingerprint of the stored list — an empty table (the built-in dictionary) has a
 *    version too.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('media metadata and search synonyms — a stale save never overwrites a newer one (integration)', () => {
  let prisma: PrismaService;
  let media: MediaService;
  let synonyms: SearchSynonymsService;

  const tag = randomUUID().slice(0, 8);
  let assetId: string;
  let savedGroups: { terms: string[]; sortOrder: number }[] = [];

  /** Any method, any argument: resolves to nothing. Uploads, engine, logger. */
  const inert = (): never =>
    new Proxy({}, { get: () => () => Promise.resolve(undefined) }) as never;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [PrismaService, MediaUsageRepository, MediaRepository, SearchSynonymsRepository],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    const logger = { setContext: () => undefined, info: () => undefined, warn: () => undefined };
    media = new MediaService(
      moduleRef.get(MediaRepository),
      moduleRef.get(MediaUsageRepository),
      inert() as ImageUploadService,
      logger as unknown as PinoLogger,
    );
    synonyms = new SearchSynonymsService(
      moduleRef.get(SearchSynonymsRepository),
      { isConfigured: () => false } as unknown as MeiliClient,
      logger as unknown as PinoLogger,
    );

    // The synonym list is one global table: keep what the test database had and put it
    // back afterwards.
    savedGroups = await prisma.searchSynonymGroup.findMany({
      select: { terms: true, sortOrder: true },
    });
  });

  beforeEach(async () => {
    await prisma.mediaAsset.deleteMany({ where: { url: { contains: tag } } });
    assetId = (
      await prisma.mediaAsset.create({
        data: { url: `/uploads/library/${tag}.webp`, mime: 'image/webp', alt: 'v1' },
      })
    ).id;
    await prisma.searchSynonymGroup.deleteMany({});
  });

  afterAll(async () => {
    await prisma.mediaAsset.deleteMany({ where: { url: { contains: tag } } });
    await prisma.searchSynonymGroup.deleteMany({});
    if (savedGroups.length > 0) await prisma.searchSynonymGroup.createMany({ data: savedGroups });
    await prisma.$disconnect();
  });

  const iso = (value: Date | string): string => new Date(value).toISOString();

  function expectStale(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  // ─── PATCH /admin/media/:id ───────────────────────────────────────────────────

  describe('media asset alt + tags', () => {
    const load = async () => iso((await media.findById(assetId)).updatedAt);

    it('refuses B’s autosave over A’s — 409 STALE_WRITE, A’s alt stays', async () => {
      const version = await load();

      await media.update(assetId, { alt: 'From A' }, version);
      const caught = await media
        .update(assetId, { tags: ['банер'] }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: assetId } });
      expect(row.alt).toBe('From A');
      expect(row.tags).toEqual([]);
    });

    it('chained autosaves of ONE panel pass: each takes the version the last one answered', async () => {
      const first = await media.update(assetId, { alt: 'One' }, await load());
      const second = await media.update(assetId, { tags: ['iphone'] }, iso(first.updatedAt));

      expect(second.alt).toBe('One');
      expect(second.tags).toEqual(['iphone']);
      const row = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: assetId } });
      expect(iso(second.updatedAt)).toBe(iso(row.updatedAt));
    });
  });

  // ─── PUT /admin/search/synonyms ───────────────────────────────────────────────

  describe('search synonym list', () => {
    const load = async () => (await synonyms.getSettings()).version;

    it('the never-saved list (built-in dictionary) has a version too', async () => {
      const read = await synonyms.getSettings();

      expect(read.isDefault).toBe(true);
      expect(read.version).toMatch(/^[a-f0-9]{64}$/);
    });

    it('refuses B’s list over A’s — 409 STALE_WRITE, A’s list stays', async () => {
      const version = await load();

      await synonyms.replace([['чохол', 'case']], version);
      const caught = await synonyms.replace([['скло', 'glass']], version).catch((e: unknown) => e);

      expectStale(caught);
      const rows = await prisma.searchSynonymGroup.findMany();
      expect(rows.map((row) => row.terms)).toEqual([['чохол', 'case']]);
    });

    it('a re-order of the same groups is a change too', async () => {
      const first = await synonyms.replace(
        [
          ['чохол', 'case'],
          ['скло', 'glass'],
        ],
        await load(),
      );
      await synonyms.replace(
        [
          ['скло', 'glass'],
          ['чохол', 'case'],
        ],
        first.version,
      );

      const caught = await synonyms.replace([], first.version).catch((e: unknown) => e);
      expectStale(caught);
    });

    it('answers the version the save produced — the next save from the screen passes', async () => {
      const saved = await synonyms.replace([['чохол', 'case']], await load());

      expect(saved.version).toBe(await load());
      await expect(synonyms.replace([], saved.version)).resolves.toBeTruthy();
    });
  });
});
