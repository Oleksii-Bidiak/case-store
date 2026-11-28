import { Test, TestingModule } from '@nestjs/testing';
import { SiteContactRepository, SINGLETON_ID } from './site-contact.repository';
import { SiteContactService } from './site-contact.service';
import { SiteContactSettingsEntity } from './entities';
import { RevalidationNotifier } from '../publishing';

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

const repositoryMock = {
  findSettings: jest.fn(),
  updateSettings: jest.fn(),
};

/** The version the admin form loaded the settings with (TASK-2537). */
const VERSION = '2026-01-01T00:00:00.000Z';

const revalidationMock = {
  revalidate: jest.fn(),
};

describe('SiteContactService', () => {
  let service: SiteContactService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SiteContactService,
        { provide: SiteContactRepository, useValue: repositoryMock },
        { provide: RevalidationNotifier, useValue: revalidationMock },
      ],
    }).compile();

    service = module.get<SiteContactService>(SiteContactService);
    jest.clearAllMocks();
  });

  describe('getSettings', () => {
    // TASK-2537: an unseeded singleton is created bare by the repository's read.
    it('maps the bare row of an unseeded database (all contacts null)', async () => {
      repositoryMock.findSettings.mockResolvedValue({
        ...mockRow,
        email: null,
        phone: null,
        workingHours: null,
      });

      const result = await service.getSettings();

      expect(result).toBeInstanceOf(SiteContactSettingsEntity);
      expect(result.email).toBeNull();
      expect(result.phone).toBeNull();
      expect(result.workingHours).toBeNull();
      expect(result.viberLink).toBeNull();
    });

    it('returns a mapped entity when the row exists', async () => {
      repositoryMock.findSettings.mockResolvedValue(mockRow);

      const result = await service.getSettings();

      expect(result).toBeInstanceOf(SiteContactSettingsEntity);
      expect(result.email).toBe('support@casestore.ua');
      expect(result.phone).toBe('+380 44 000 0000');
      expect(result.workingHours).toBe('Пн–Нд: 9:00 – 20:00');
    });
  });

  describe('updateSettings', () => {
    it('upserts via the repository, maps the result, and revalidates the site-contact tag', async () => {
      const dto = { email: 'hello@test.ua', phone: '+380 67 000 0000' };
      repositoryMock.updateSettings.mockResolvedValue({ ...mockRow, ...dto });
      revalidationMock.revalidate.mockResolvedValue(undefined);

      const result = await service.updateSettings({ ...dto, expectedUpdatedAt: VERSION });

      expect(repositoryMock.updateSettings).toHaveBeenCalledWith(dto, new Date(VERSION));
      expect(revalidationMock.revalidate).toHaveBeenCalledTimes(1);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith({ tags: ['site-contact'] });
      expect(result).toBeInstanceOf(SiteContactSettingsEntity);
      expect(result.email).toBe('hello@test.ua');
      expect(result.phone).toBe('+380 67 000 0000');
    });
  });
});
