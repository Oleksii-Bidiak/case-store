import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import {
  BadRequestException,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { StoreLogoService } from './store-logo.service';
import { SeoSettingsService } from './seo-settings.service';
import { SeoSettingsEntity } from './entities';
import { ImageProcessor, STORAGE_SERVICE } from '../storage';
import { MediaService } from '../media';

/** The transaction the asset lock hands the library pick (TASK-2517). */
const LOCK_TX = { tx: 'media-asset-lock' };

const SAFE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="#1e78d2"/></svg>`;
const HOSTILE_SVG = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`;

function makeFile(overrides: Partial<Express.Multer.File> = {}): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname: 'logo.svg',
    encoding: '7bit',
    mimetype: 'image/svg+xml',
    size: 512,
    buffer: Buffer.from(SAFE_SVG, 'utf8'),
    stream: undefined as never,
    destination: '',
    filename: '',
    path: '',
    ...overrides,
  };
}

function makeSettings(logoUrl: string | null): SeoSettingsEntity {
  return Object.assign(new SeoSettingsEntity(), {
    id: '00000000-0000-0000-0000-000000000002',
    logoUrl,
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  });
}

describe('StoreLogoService', () => {
  let service: StoreLogoService;
  let settings: {
    getSettings: jest.Mock;
    setLogoUrl: jest.Mock;
    revalidateStorefront: jest.Mock;
  };
  let storage: { save: jest.Mock; delete: jest.Mock };
  let imageProcessor: { process: jest.Mock; detectFormat: jest.Mock };
  let media: {
    recordStored: jest.Mock;
    isLibraryAsset: jest.Mock;
    lockedAsset: jest.Mock;
    withLockedAsset: jest.Mock;
  };

  beforeEach(async () => {
    settings = {
      getSettings: jest.fn().mockResolvedValue(makeSettings(null)),
      setLogoUrl: jest
        .fn()
        .mockImplementation((logoUrl: string | null) => Promise.resolve(makeSettings(logoUrl))),
      revalidateStorefront: jest.fn().mockResolvedValue(undefined),
    };
    storage = {
      save: jest.fn().mockResolvedValue('branding/abc.svg'),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    imageProcessor = {
      process: jest.fn().mockResolvedValue({
        webp: Buffer.from('optimized-webp'),
        blurDataUrl: 'data:image/webp;base64,BLUR',
        width: 400,
        height: 120,
        bytes: 14,
        sourceFormat: 'png',
      }),
      detectFormat: jest.fn().mockResolvedValue('png'),
    };
    media = {
      recordStored: jest.fn().mockResolvedValue({ id: 'asset-new' }),
      // Default: a previous logo is a legacy branding file with no library row.
      isLibraryAsset: jest.fn().mockResolvedValue(false),
      // TASK-2517: the asset as read under its lock (a rejection = it is gone → 404) …
      lockedAsset: jest.fn(),
      // … and the lock itself, handing the body that asset and the transaction.
      withLockedAsset: jest.fn(
        async (id: string, body: (asset: unknown, tx: unknown) => Promise<unknown>) =>
          body(await media.lockedAsset(id), LOCK_TX),
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StoreLogoService,
        { provide: SeoSettingsService, useValue: settings },
        { provide: STORAGE_SERVICE, useValue: storage },
        { provide: ImageProcessor, useValue: imageProcessor },
        { provide: MediaService, useValue: media },
        { provide: ConfigService, useValue: { get: () => 'http://localhost:3001' } },
      ],
    }).compile();

    service = module.get(StoreLogoService);
  });

  describe('uploadLogo — validation', () => {
    it('throws BadRequest when no file was sent', async () => {
      await expect(service.uploadLogo(undefined)).rejects.toThrow(BadRequestException);
      expect(storage.save).not.toHaveBeenCalled();
    });

    it('rejects a disallowed MIME type with 415', async () => {
      const bad = makeFile({ mimetype: 'application/pdf' });

      await expect(service.uploadLogo(bad)).rejects.toThrow(UnsupportedMediaTypeException);
      expect(storage.save).not.toHaveBeenCalled();
    });

    it('rejects a file over the 1 MB limit with 413', async () => {
      const big = makeFile({ size: 2 * 1024 * 1024 });

      await expect(service.uploadLogo(big)).rejects.toThrow(PayloadTooLargeException);
      expect(storage.save).not.toHaveBeenCalled();
    });
  });

  describe('uploadLogo — SVG', () => {
    it('stores the SANITIZED markup, not the bytes the client sent', async () => {
      const hostile = makeFile({
        buffer: Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><path d="M0 0h4v4H0z"/></svg>`,
          'utf8',
        ),
      });

      await service.uploadLogo(hostile);

      const [savedBuffer, savedExt, savedSubdir] = storage.save.mock.calls[0];
      const written = (savedBuffer as Buffer).toString('utf8');
      expect(written).not.toMatch(/script/i);
      expect(written).not.toMatch(/onload/i);
      expect(written).toContain('<path');
      expect(savedExt).toBe('svg');
      // Branding assets must not land in the products directory.
      expect(savedSubdir).toBe('branding');
    });

    it('rejects an SVG with nothing safe left after sanitization (400)', async () => {
      const hostile = makeFile({ buffer: Buffer.from(HOSTILE_SVG, 'utf8') });

      await expect(service.uploadLogo(hostile)).rejects.toThrow(BadRequestException);
      expect(storage.save).not.toHaveBeenCalled();
      expect(settings.setLogoUrl).not.toHaveBeenCalled();
    });

    it('persists the public logo URL on the settings singleton', async () => {
      const result = await service.uploadLogo(makeFile());

      expect(settings.setLogoUrl).toHaveBeenCalledWith(
        'http://localhost:3001/uploads/branding/abc.svg',
      );
      expect(result.logoUrl).toBe('http://localhost:3001/uploads/branding/abc.svg');
    });

    it('does not run the raster processor on an SVG', async () => {
      await service.uploadLogo(makeFile());

      expect(imageProcessor.process).not.toHaveBeenCalled();
    });
  });

  describe('uploadLogo — raster', () => {
    const pngFile = () =>
      makeFile({
        mimetype: 'image/png',
        originalname: 'logo.png',
        buffer: Buffer.from('png-bytes'),
      });

    it('re-encodes the image to WebP and stores that, never the original bytes', async () => {
      storage.save.mockResolvedValue('branding/abc.webp');

      await service.uploadLogo(pngFile());

      expect(imageProcessor.detectFormat).toHaveBeenCalledTimes(1);
      const [savedBuffer, savedExt, savedSubdir] = storage.save.mock.calls[0];
      expect(savedBuffer).toEqual(Buffer.from('optimized-webp'));
      expect(savedExt).toBe('webp');
      expect(savedSubdir).toBe('branding');
    });

    it('rejects a file whose real content is not the declared image format (415)', async () => {
      // A polyglot uploaded as image/png: the Content-Type is a claim, sharp is the check.
      imageProcessor.detectFormat.mockResolvedValue(null);

      await expect(service.uploadLogo(pngFile())).rejects.toThrow(UnsupportedMediaTypeException);
      expect(storage.save).not.toHaveBeenCalled();
    });

    it('rejects a raster format outside the allow-list even if sharp can decode it', async () => {
      imageProcessor.detectFormat.mockResolvedValue('gif');

      await expect(service.uploadLogo(pngFile())).rejects.toThrow(UnsupportedMediaTypeException);
      expect(storage.save).not.toHaveBeenCalled();
    });
  });

  describe('uploadLogo — media library asset (TASK-2041)', () => {
    it('records the stored SVG as a library asset with its uploader and original name', async () => {
      await service.uploadLogo(makeFile({ originalname: 'Лого магазину.svg' }), 'admin-1');

      expect(media.recordStored).toHaveBeenCalledTimes(1);
      const [stored, originalName, uploadedById] = media.recordStored.mock.calls[0];
      expect(stored).toMatchObject({
        url: 'http://localhost:3001/uploads/branding/abc.svg',
        mime: 'image/svg+xml',
        sourceMime: 'image/svg+xml',
        blurDataUrl: null,
        width: 0,
        height: 0,
      });
      expect(stored.bytes).toBe((storage.save.mock.calls[0][0] as Buffer).length);
      expect(originalName).toBe('Лого магазину.svg');
      expect(uploadedById).toBe('admin-1');
    });

    it('records a raster logo as the stored WebP, with the detected source type', async () => {
      storage.save.mockResolvedValue('branding/abc.webp');

      await service.uploadLogo(
        makeFile({ mimetype: 'image/png', originalname: 'logo.png', buffer: Buffer.from('png') }),
        'admin-1',
      );

      const [stored] = media.recordStored.mock.calls[0];
      expect(stored).toMatchObject({
        url: 'http://localhost:3001/uploads/branding/abc.webp',
        mime: 'image/webp',
        sourceMime: 'image/png',
        blurDataUrl: 'data:image/webp;base64,BLUR',
        width: 400,
        height: 120,
        bytes: Buffer.from('optimized-webp').length,
      });
    });

    it('records the asset before the settings point at it', async () => {
      await service.uploadLogo(makeFile(), 'admin-1');

      expect(media.recordStored.mock.invocationCallOrder[0]).toBeLessThan(
        settings.setLogoUrl.mock.invocationCallOrder[0],
      );
    });

    it('removes the just-written file and keeps the old logo when the asset cannot be recorded', async () => {
      media.recordStored.mockRejectedValue(new Error('db down'));

      await expect(service.uploadLogo(makeFile(), 'admin-1')).rejects.toThrow('db down');
      expect(settings.setLogoUrl).not.toHaveBeenCalled();
      expect(storage.delete).toHaveBeenCalledWith('branding/abc.svg');
    });
  });

  describe('uploadLogo — replacing an existing logo', () => {
    it('keeps the previous file when it is a library asset', async () => {
      const previous = 'http://localhost:3001/uploads/branding/old.svg';
      settings.getSettings.mockResolvedValue(makeSettings(previous));
      media.isLibraryAsset.mockResolvedValue(true);

      await service.uploadLogo(makeFile(), 'admin-1');

      expect(media.isLibraryAsset).toHaveBeenCalledWith(previous);
      expect(storage.delete).not.toHaveBeenCalled();
    });

    it('still removes a legacy branding file with no library row, after the new URL is committed', async () => {
      settings.getSettings.mockResolvedValue(
        makeSettings('http://localhost:3001/uploads/branding/old.svg'),
      );

      await service.uploadLogo(makeFile(), 'admin-1');

      expect(storage.delete).toHaveBeenCalledWith('branding/old.svg');
      const updateOrder = settings.setLogoUrl.mock.invocationCallOrder[0];
      const deleteOrder = storage.delete.mock.invocationCallOrder[0];
      expect(deleteOrder).toBeGreaterThan(updateOrder);
    });

    it('never removes a file outside branding/ that has no library row', async () => {
      settings.getSettings.mockResolvedValue(
        makeSettings('http://localhost:3001/uploads/content/cover.webp'),
      );

      await service.uploadLogo(makeFile(), 'admin-1');

      expect(storage.delete).not.toHaveBeenCalled();
    });

    it('does not attempt a delete when there was no previous logo', async () => {
      await service.uploadLogo(makeFile(), 'admin-1');

      expect(storage.delete).not.toHaveBeenCalled();
    });
  });

  describe('setLogoFromLibrary (TASK-2041)', () => {
    const LIBRARY_URL = 'http://localhost:3001/uploads/media/pick.webp';

    it('points logoUrl at the chosen asset', async () => {
      media.lockedAsset.mockResolvedValue({ id: 'a1', url: LIBRARY_URL, mime: 'image/webp' });

      const result = await service.setLogoFromLibrary('a1');

      expect(media.withLockedAsset).toHaveBeenCalledWith('a1', expect.any(Function));
      // Written inside the asset's lock, and the storefront purged only after it.
      expect(settings.setLogoUrl).toHaveBeenCalledWith(LIBRARY_URL, LOCK_TX);
      expect(settings.revalidateStorefront).toHaveBeenCalledTimes(1);
      expect(settings.revalidateStorefront.mock.invocationCallOrder[0]).toBeGreaterThan(
        media.withLockedAsset.mock.invocationCallOrder[0],
      );
      expect(result.logoUrl).toBe(LIBRARY_URL);
    });

    it.each(['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp'])(
      'accepts a %s asset',
      async (mime) => {
        media.lockedAsset.mockResolvedValue({ id: 'a1', url: LIBRARY_URL, mime });

        await expect(service.setLogoFromLibrary('a1')).resolves.toBeDefined();
      },
    );

    it('rejects a GIF asset with 400 and leaves the logo alone', async () => {
      media.lockedAsset.mockResolvedValue({ id: 'a1', url: LIBRARY_URL, mime: 'image/gif' });

      await expect(service.setLogoFromLibrary('a1')).rejects.toThrow(BadRequestException);
      expect(settings.setLogoUrl).not.toHaveBeenCalled();
    });

    it('propagates 404 for an unknown asset', async () => {
      media.lockedAsset.mockRejectedValue(new NotFoundException('Media asset not found'));

      await expect(service.setLogoFromLibrary('missing')).rejects.toThrow(NotFoundException);
      expect(settings.setLogoUrl).not.toHaveBeenCalled();
    });

    it('keeps the previous logo file when it is a library asset', async () => {
      settings.getSettings.mockResolvedValue(
        makeSettings('http://localhost:3001/uploads/branding/old.svg'),
      );
      media.isLibraryAsset.mockResolvedValue(true);
      media.lockedAsset.mockResolvedValue({ id: 'a1', url: LIBRARY_URL, mime: 'image/webp' });

      await service.setLogoFromLibrary('a1');

      expect(storage.delete).not.toHaveBeenCalled();
    });

    it('removes a legacy previous logo file with no library row', async () => {
      settings.getSettings.mockResolvedValue(
        makeSettings('http://localhost:3001/uploads/branding/old.svg'),
      );
      media.lockedAsset.mockResolvedValue({ id: 'a1', url: LIBRARY_URL, mime: 'image/webp' });

      await service.setLogoFromLibrary('a1');

      expect(storage.delete).toHaveBeenCalledWith('branding/old.svg');
    });

    it('does nothing to the file when the same asset is picked again', async () => {
      settings.getSettings.mockResolvedValue(makeSettings(LIBRARY_URL));
      media.lockedAsset.mockResolvedValue({ id: 'a1', url: LIBRARY_URL, mime: 'image/webp' });

      await service.setLogoFromLibrary('a1');

      expect(storage.delete).not.toHaveBeenCalled();
    });
  });

  describe('deleteLogo', () => {
    it('clears logoUrl and removes a legacy stored file', async () => {
      settings.getSettings.mockResolvedValue(
        makeSettings('http://localhost:3001/uploads/branding/old.svg'),
      );

      const result = await service.deleteLogo();

      expect(settings.setLogoUrl).toHaveBeenCalledWith(null);
      expect(storage.delete).toHaveBeenCalledWith('branding/old.svg');
      expect(result.logoUrl).toBeNull();
    });

    it('clears logoUrl but keeps the file when it is a library asset', async () => {
      settings.getSettings.mockResolvedValue(
        makeSettings('http://localhost:3001/uploads/branding/old.svg'),
      );
      media.isLibraryAsset.mockResolvedValue(true);

      const result = await service.deleteLogo();

      expect(settings.setLogoUrl).toHaveBeenCalledWith(null);
      expect(storage.delete).not.toHaveBeenCalled();
      expect(result.logoUrl).toBeNull();
    });

    it('is a no-op on disk when no logo is set', async () => {
      const result = await service.deleteLogo();

      expect(settings.setLogoUrl).toHaveBeenCalledWith(null);
      expect(storage.delete).not.toHaveBeenCalled();
      expect(result.logoUrl).toBeNull();
    });
  });
});
