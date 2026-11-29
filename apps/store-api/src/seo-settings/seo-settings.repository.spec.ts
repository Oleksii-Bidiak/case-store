import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../prisma';
import { SeoSettingsRepository, SINGLETON_ID } from './seo-settings.repository';

const mockRow = {
  id: SINGLETON_ID,
  siteName: 'CaseStore',
  defaultMetaTitle: null,
  defaultMetaDescription: 'Магазин аксесуарів',
  titleTemplate: null,
  defaultOgImage: null,
  googleSiteVerification: null,
  bingSiteVerification: null,
  noindexSite: false,
  llmsTxtSummary: null,
  additionalSameAsLinks: [],
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

/** What the SEO form sends besides its version (TASK-2537). */
const INPUT = {
  siteName: 'CaseStore',
  defaultMetaDescription: 'Магазин аксесуарів',
  additionalSameAsLinks: ['https://facebook.com/store'],
};

const prismaMock = {
  seoSettings: {
    findUnique: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    findFirst: jest.fn(),
    createMany: jest.fn(),
    updateMany: jest.fn(),
    update: jest.fn(),
  },
  // The guarded save runs in one transaction; the mock hands the same delegates in.
  $transaction: jest.fn((fn: (tx: unknown) => unknown): unknown => fn(prismaMock)),
  product: { count: jest.fn() },
  category: { count: jest.fn() },
  page: { count: jest.fn() },
  $queryRaw: jest.fn(),
};

describe('SeoSettingsRepository', () => {
  let repository: SeoSettingsRepository;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [SeoSettingsRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();

    repository = module.get<SeoSettingsRepository>(SeoSettingsRepository);
    jest.clearAllMocks();
  });

  // TASK-2537: the read creates the singleton, so its `updatedAt` is a real version.
  describe('findSettings', () => {
    it('returns an existing row without writing', async () => {
      prismaMock.seoSettings.findUnique.mockResolvedValue(mockRow);

      await expect(repository.findSettings()).resolves.toEqual(mockRow);
      expect(prismaMock.seoSettings.findUnique).toHaveBeenCalledWith({
        where: { id: SINGLETON_ID },
      });
      expect(prismaMock.seoSettings.createMany).not.toHaveBeenCalled();
    });

    it('creates the bare row (column defaults) when it has not been seeded', async () => {
      prismaMock.seoSettings.findUnique.mockResolvedValue(null);
      prismaMock.seoSettings.findUniqueOrThrow.mockResolvedValue(mockRow);

      await expect(repository.findSettings()).resolves.toEqual(mockRow);
      expect(prismaMock.seoSettings.createMany).toHaveBeenCalledWith({
        data: [{ id: SINGLETON_ID }],
        skipDuplicates: true,
      });
    });
  });

  describe('updateSettings', () => {
    const LOADED = new Date('2026-01-01T00:00:00.000Z');

    it('writes only the provided fields, guarded by the loaded updatedAt', async () => {
      prismaMock.seoSettings.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.seoSettings.findUniqueOrThrow.mockResolvedValue(mockRow);
      const input = INPUT;

      await expect(repository.updateSettings(input, LOADED)).resolves.toEqual(mockRow);

      // A missing row is created first, so the guard answers 409 rather than 404.
      expect(prismaMock.seoSettings.createMany).toHaveBeenCalledWith({
        data: [{ id: SINGLETON_ID }],
        skipDuplicates: true,
      });
      expect(prismaMock.seoSettings.updateMany).toHaveBeenCalledWith({
        where: { id: SINGLETON_ID, updatedAt: LOADED },
        data: input,
      });
    });

    it('refuses with 409 STALE_WRITE when the row moved on since it was loaded', async () => {
      prismaMock.seoSettings.updateMany.mockResolvedValue({ count: 0 });
      prismaMock.seoSettings.findFirst.mockResolvedValue({ updatedAt: new Date() });

      await expect(repository.updateSettings(INPUT, LOADED)).rejects.toMatchObject({
        status: 409,
        response: { error: 'STALE_WRITE' },
      });
    });
  });

  // The logo routes: a separate action with no token, but the version DOES move.
  describe('setLogoUrl', () => {
    it('ensures the row, then writes logoUrl with a plain update', async () => {
      prismaMock.seoSettings.update.mockResolvedValue(mockRow);

      await repository.setLogoUrl('https://cdn.example/logo.svg');

      expect(prismaMock.seoSettings.createMany).toHaveBeenCalledWith({
        data: [{ id: SINGLETON_ID }],
        skipDuplicates: true,
      });
      expect(prismaMock.seoSettings.update).toHaveBeenCalledWith({
        where: { id: SINGLETON_ID },
        data: { logoUrl: 'https://cdn.example/logo.svg' },
      });
    });
  });

  describe('getContentSeoCounts (TASK-269 + TASK-285)', () => {
    it('runs the counts in parallel and maps them to the counts shape', async () => {
      // Distinct return values per call so a mis-wired mapping is caught.
      prismaMock.product.count
        .mockResolvedValueOnce(12) // productsMissingMetaTitle
        .mockResolvedValueOnce(40); // productsTotal
      prismaMock.category.count
        .mockResolvedValueOnce(3) // categoriesMissingMetaTitle
        .mockResolvedValueOnce(8); // categoriesTotal
      prismaMock.page.count
        .mockResolvedValueOnce(1) // pagesMissingMetaTitle
        .mockResolvedValueOnce(5) // pagesTotal
        .mockResolvedValueOnce(2); // pagesMissingMetaDescription (TASK-285)
      prismaMock.$queryRaw.mockResolvedValue([{ count: 4n }]); // pagesThinContent

      const result = await repository.getContentSeoCounts();

      expect(result).toEqual({
        productsMissingMetaTitle: 12,
        productsTotal: 40,
        categoriesMissingMetaTitle: 3,
        categoriesTotal: 8,
        pagesMissingMetaTitle: 1,
        pagesTotal: 5,
        pagesMissingMetaDescription: 2,
        pagesThinContent: 4,
      });
    });

    it('casts the raw thin-content bigint to a number and tolerates an empty result', async () => {
      prismaMock.product.count.mockResolvedValue(0);
      prismaMock.category.count.mockResolvedValue(0);
      prismaMock.page.count.mockResolvedValue(0);
      prismaMock.$queryRaw.mockResolvedValue([]);

      const result = await repository.getContentSeoCounts();

      expect(result.pagesThinContent).toBe(0);
      expect(typeof result.pagesThinContent).toBe('number');
    });

    it('uses the canonical live-visibility where clauses (Design Decision 2)', async () => {
      prismaMock.product.count.mockResolvedValue(0);
      prismaMock.category.count.mockResolvedValue(0);
      prismaMock.page.count.mockResolvedValue(0);
      prismaMock.$queryRaw.mockResolvedValue([{ count: 0n }]);

      await repository.getContentSeoCounts();

      // Products: isActive + not soft-deleted; numerator adds metaTitle: null.
      expect(prismaMock.product.count).toHaveBeenNthCalledWith(1, {
        where: { metaTitle: null, isActive: true, deletedAt: null },
      });
      expect(prismaMock.product.count).toHaveBeenNthCalledWith(2, {
        where: { isActive: true, deletedAt: null },
      });
      // Categories: isActive + not deleted (the TASK-651 tombstone).
      expect(prismaMock.category.count).toHaveBeenNthCalledWith(1, {
        where: { metaTitle: null, isActive: true, deletedAt: null },
      });
      expect(prismaMock.category.count).toHaveBeenNthCalledWith(2, {
        where: { isActive: true, deletedAt: null },
      });
      // Pages: status = PUBLISHED, NEVER the isActive mirror (plan 104).
      expect(prismaMock.page.count).toHaveBeenNthCalledWith(1, {
        where: { metaTitle: null, status: 'PUBLISHED' },
      });
      expect(prismaMock.page.count).toHaveBeenNthCalledWith(2, {
        where: { status: 'PUBLISHED' },
      });
      // TASK-285: description gap mirrors the metaTitle null-only convention.
      expect(prismaMock.page.count).toHaveBeenNthCalledWith(3, {
        where: { metaDescription: null, status: 'PUBLISHED' },
      });
    });
  });
});
