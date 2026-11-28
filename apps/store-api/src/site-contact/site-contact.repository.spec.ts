import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../prisma';
import { SiteContactRepository, SINGLETON_ID } from './site-contact.repository';

const mockRow = {
  id: SINGLETON_ID,
  email: 'support@casestore.ua',
  phone: '+380 44 000 0000',
  workingHours: 'Пн–Нд: 9:00 – 20:00',
  viberLink: null,
  telegramLink: null,
  instagramLink: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

/** What the contact form sends besides its version (TASK-2537). */
const INPUT = { email: 'help@casestore.ua', workingHours: 'Пн–Пт: 9:00 – 18:00' };

const prismaMock = {
  siteContactSettings: {
    findUnique: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    findFirst: jest.fn(),
    createMany: jest.fn(),
    updateMany: jest.fn(),
    update: jest.fn(),
  },
  // The guarded save runs in one transaction; the mock hands the same delegates in.
  $transaction: jest.fn((fn: (tx: unknown) => unknown): unknown => fn(prismaMock)),
};

describe('SiteContactRepository', () => {
  let repository: SiteContactRepository;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [SiteContactRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();

    repository = module.get<SiteContactRepository>(SiteContactRepository);
    jest.clearAllMocks();
  });

  // TASK-2537: the read creates the singleton, so its `updatedAt` is a real version.
  describe('findSettings', () => {
    it('returns an existing row without writing', async () => {
      prismaMock.siteContactSettings.findUnique.mockResolvedValue(mockRow);

      await expect(repository.findSettings()).resolves.toEqual(mockRow);
      expect(prismaMock.siteContactSettings.findUnique).toHaveBeenCalledWith({
        where: { id: SINGLETON_ID },
      });
      expect(prismaMock.siteContactSettings.createMany).not.toHaveBeenCalled();
    });

    it('creates the bare row (column defaults) when it has not been seeded', async () => {
      prismaMock.siteContactSettings.findUnique.mockResolvedValue(null);
      prismaMock.siteContactSettings.findUniqueOrThrow.mockResolvedValue(mockRow);

      await expect(repository.findSettings()).resolves.toEqual(mockRow);
      expect(prismaMock.siteContactSettings.createMany).toHaveBeenCalledWith({
        data: [{ id: SINGLETON_ID }],
        skipDuplicates: true,
      });
    });
  });

  describe('updateSettings', () => {
    const LOADED = new Date('2026-01-01T00:00:00.000Z');

    it('writes only the provided fields, guarded by the loaded updatedAt', async () => {
      prismaMock.siteContactSettings.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.siteContactSettings.findUniqueOrThrow.mockResolvedValue(mockRow);
      const input = INPUT;

      await expect(repository.updateSettings(input, LOADED)).resolves.toEqual(mockRow);

      // A missing row is created first, so the guard answers 409 rather than 404.
      expect(prismaMock.siteContactSettings.createMany).toHaveBeenCalledWith({
        data: [{ id: SINGLETON_ID }],
        skipDuplicates: true,
      });
      expect(prismaMock.siteContactSettings.updateMany).toHaveBeenCalledWith({
        where: { id: SINGLETON_ID, updatedAt: LOADED },
        data: input,
      });
    });

    it('refuses with 409 STALE_WRITE when the row moved on since it was loaded', async () => {
      prismaMock.siteContactSettings.updateMany.mockResolvedValue({ count: 0 });
      prismaMock.siteContactSettings.findFirst.mockResolvedValue({ updatedAt: new Date() });

      await expect(repository.updateSettings(INPUT, LOADED)).rejects.toMatchObject({
        status: 409,
        response: { error: 'STALE_WRITE' },
      });
    });
  });
});
