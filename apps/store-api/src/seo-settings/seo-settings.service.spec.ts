import { Test, TestingModule } from '@nestjs/testing';
import { SeoSettingsRepository, SINGLETON_ID } from './seo-settings.repository';
import { SeoSettingsService } from './seo-settings.service';
import { SeoSettingsEntity, SeoHealthEntity } from './entities';
import { RevalidationNotifier } from '../publishing';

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
  additionalSameAsLinks: [] as string[],
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const repositoryMock = {
  findSettings: jest.fn(),
  updateSettings: jest.fn(),
  setLogoUrl: jest.fn(),
  getContentSeoCounts: jest.fn(),
};

/** The version the admin form loaded the settings with (TASK-2537). */
const VERSION = '2026-01-01T00:00:00.000Z';

const revalidationMock = {
  revalidate: jest.fn(),
};

describe('SeoSettingsService', () => {
  let service: SeoSettingsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SeoSettingsService,
        { provide: SeoSettingsRepository, useValue: repositoryMock },
        { provide: RevalidationNotifier, useValue: revalidationMock },
      ],
    }).compile();

    service = module.get<SeoSettingsService>(SeoSettingsService);
    jest.clearAllMocks();
  });

  describe('getSettings', () => {
    // TASK-2537: an unseeded singleton is created bare by the repository's read.
    it('maps the bare row of an unseeded database (zero-config defaults)', async () => {
      repositoryMock.findSettings.mockResolvedValue({
        ...mockRow,
        siteName: null,
        defaultMetaDescription: null,
      });

      const result = await service.getSettings();

      expect(result).toBeInstanceOf(SeoSettingsEntity);
      // TASK-433: an unseeded row must report a NULL store name, not an empty
      // string — null is what tells the storefront to use its SITE_NAME
      // constant, while '' would render a nameless title template.
      expect(result.siteName).toBeNull();
      expect(result.defaultMetaTitle).toBeNull();
      expect(result.defaultMetaDescription).toBeNull();
      expect(result.titleTemplate).toBeNull();
      expect(result.googleSiteVerification).toBeNull();
      expect(result.bingSiteVerification).toBeNull();
      expect(result.noindexSite).toBe(false);
      expect(result.additionalSameAsLinks).toEqual([]);
    });

    it('maps the search-console verification tokens through fromPrisma (TASK-280)', async () => {
      repositoryMock.findSettings.mockResolvedValue({
        ...mockRow,
        googleSiteVerification: 'google-token-123',
        bingSiteVerification: 'bing-token-456',
      });

      const result = await service.getSettings();

      expect(result.googleSiteVerification).toBe('google-token-123');
      expect(result.bingSiteVerification).toBe('bing-token-456');
    });

    it('returns a mapped entity when the row exists', async () => {
      repositoryMock.findSettings.mockResolvedValue(mockRow);

      const result = await service.getSettings();

      expect(result).toBeInstanceOf(SeoSettingsEntity);
      expect(result.siteName).toBe('CaseStore');
      expect(result.defaultMetaDescription).toBe('Магазин аксесуарів');
      expect(result.noindexSite).toBe(false);
    });
  });

  describe('updateSettings', () => {
    it('upserts via the repository, maps the result, and revalidates the seo-settings tag', async () => {
      const dto = { defaultMetaTitle: 'Новий заголовок', noindexSite: true };
      repositoryMock.updateSettings.mockResolvedValue({ ...mockRow, ...dto });
      revalidationMock.revalidate.mockResolvedValue(undefined);

      const result = await service.updateSettings({ ...dto, expectedUpdatedAt: VERSION });

      expect(repositoryMock.updateSettings).toHaveBeenCalledWith(dto, new Date(VERSION));
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['seo-settings'] });
      expect(result).toBeInstanceOf(SeoSettingsEntity);
      expect(result.defaultMetaTitle).toBe('Новий заголовок');
      expect(result.noindexSite).toBe(true);
    });

    it('passes the store name through to the repository and back (TASK-433)', async () => {
      const dto = { siteName: 'Аксесуарня' };
      repositoryMock.updateSettings.mockResolvedValue({ ...mockRow, ...dto });
      revalidationMock.revalidate.mockResolvedValue(undefined);

      const result = await service.updateSettings({ ...dto, expectedUpdatedAt: VERSION });

      expect(repositoryMock.updateSettings).toHaveBeenCalledWith(dto, new Date(VERSION));
      expect(result.siteName).toBe('Аксесуарня');
      // Renaming the shop changes every server-rendered title / og:site_name /
      // JSON-LD, all of which are ISR-cached behind this one tag — without the
      // purge the old name stays on the live site until a rebuild.
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['seo-settings'] });
    });

    it('passes the search-console verification fields through unchanged (TASK-280)', async () => {
      const dto = {
        googleSiteVerification: 'google-token-123',
        bingSiteVerification: 'bing-token-456',
      };
      repositoryMock.updateSettings.mockResolvedValue({ ...mockRow, ...dto });
      revalidationMock.revalidate.mockResolvedValue(undefined);

      const result = await service.updateSettings({ ...dto, expectedUpdatedAt: VERSION });

      expect(repositoryMock.updateSettings).toHaveBeenCalledWith(dto, new Date(VERSION));
      expect(result.googleSiteVerification).toBe('google-token-123');
      expect(result.bingSiteVerification).toBe('bing-token-456');
    });
  });

  // The logo routes' write: no token, but the version moves and comes back (TASK-2537).
  describe('setLogoUrl', () => {
    it('writes the logo, revalidates, and returns the entity with the new updatedAt', async () => {
      const moved = new Date('2026-01-02T00:00:00.000Z');
      repositoryMock.setLogoUrl.mockResolvedValue({
        ...mockRow,
        logoUrl: 'https://cdn.example/logo.svg',
        updatedAt: moved,
      });

      const result = await service.setLogoUrl('https://cdn.example/logo.svg');

      expect(repositoryMock.setLogoUrl).toHaveBeenCalledWith(
        'https://cdn.example/logo.svg',
        undefined,
      );
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['seo-settings'] });
      expect(result.updatedAt).toEqual(moved);
    });

    // TASK-2517: the library pick writes under the asset's lock; purging before COMMIT
    // would let the storefront re-read the old logo, so the caller purges afterwards.
    it('inside a caller’s transaction, writes through it and leaves the purge to the caller', async () => {
      const tx = { tx: 'asset-lock' };
      repositoryMock.setLogoUrl.mockResolvedValue({ ...mockRow, logoUrl: null });

      await service.setLogoUrl(null, tx as never);

      expect(repositoryMock.setLogoUrl).toHaveBeenCalledWith(null, tx);
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });
  });

  describe('getHealth (TASK-269 + TASK-285)', () => {
    it('maps the repository counts through SeoHealthEntity.fromCounts', async () => {
      const counts = {
        productsMissingMetaTitle: 12,
        productsTotal: 40,
        categoriesMissingMetaTitle: 3,
        categoriesTotal: 8,
        pagesMissingMetaTitle: 1,
        pagesTotal: 5,
        pagesMissingMetaDescription: 2,
        pagesThinContent: 4,
      };
      repositoryMock.getContentSeoCounts.mockResolvedValue(counts);

      const result = await service.getHealth();

      expect(repositoryMock.getContentSeoCounts).toHaveBeenCalledTimes(1);
      expect(result).toBeInstanceOf(SeoHealthEntity);
      expect(result).toEqual(counts);
      // TASK-285: the two new gap counters pass through fromCounts intact.
      expect(result.pagesMissingMetaDescription).toBe(2);
      expect(result.pagesThinContent).toBe(4);
    });
  });
});
