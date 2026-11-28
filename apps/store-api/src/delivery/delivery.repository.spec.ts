import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../prisma';
import { DeliveryRepository, SINGLETON_ID } from './delivery.repository';

const mockRow = {
  id: SINGLETON_ID,
  senderCityRef: 'db5c88e0-391c-11dd-90d9-001a92567626',
  senderCityName: 'м. Київ, Київська обл.',
  senderWarehouseRef: null,
  defaultWeightKg: 0.5,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const deliverySetting = {
  findUnique: jest.fn(),
  findUniqueOrThrow: jest.fn(),
  findFirst: jest.fn(),
  createMany: jest.fn(),
  updateMany: jest.fn(),
};
const prismaMock = {
  deliverySetting,
  // The guarded save runs in one transaction; the mock hands the same delegates in.
  $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn({ deliverySetting })),
};

describe('DeliveryRepository', () => {
  let repository: DeliveryRepository;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [DeliveryRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();

    repository = module.get<DeliveryRepository>(DeliveryRepository);
    jest.clearAllMocks();
  });

  it('uses a singleton id distinct from the site-contact and SEO singletons', () => {
    expect(SINGLETON_ID).toBe('00000000-0000-0000-0000-000000000003');
  });

  describe('findSettings', () => {
    it('returns null when the row has never been written', async () => {
      deliverySetting.findUnique.mockResolvedValue(null);

      await expect(repository.findSettings()).resolves.toBeNull();
      expect(deliverySetting.findUnique).toHaveBeenCalledWith({
        where: { id: SINGLETON_ID },
      });
    });

    it('returns the row when it exists', async () => {
      deliverySetting.findUnique.mockResolvedValue(mockRow);

      await expect(repository.findSettings()).resolves.toEqual(mockRow);
    });
  });

  // TASK-2537: the admin read creates the singleton, so its `updatedAt` is a real version.
  describe('findOrCreateSettings', () => {
    it('returns an existing row without writing', async () => {
      deliverySetting.findUnique.mockResolvedValue(mockRow);

      await expect(repository.findOrCreateSettings()).resolves.toEqual(mockRow);
      expect(deliverySetting.createMany).not.toHaveBeenCalled();
    });

    it('creates the bare row (schema defaults) when it has never been written', async () => {
      deliverySetting.findUnique.mockResolvedValue(null);
      deliverySetting.findUniqueOrThrow.mockResolvedValue(mockRow);

      await expect(repository.findOrCreateSettings()).resolves.toEqual(mockRow);
      expect(deliverySetting.createMany).toHaveBeenCalledWith({
        data: [{ id: SINGLETON_ID }],
        skipDuplicates: true,
      });
    });
  });

  describe('updateSettings', () => {
    const LOADED = new Date('2026-01-01T00:00:00.000Z');

    it('writes only the provided fields, guarded by the loaded updatedAt', async () => {
      deliverySetting.updateMany.mockResolvedValue({ count: 1 });
      deliverySetting.findUniqueOrThrow.mockResolvedValue(mockRow);
      const input = { senderCityRef: 'lviv-ref', senderCityName: 'м. Львів' };

      await expect(repository.updateSettings(input, LOADED)).resolves.toEqual(mockRow);

      expect(deliverySetting.createMany).toHaveBeenCalledWith({
        data: [{ id: SINGLETON_ID }],
        skipDuplicates: true,
      });
      expect(deliverySetting.updateMany).toHaveBeenCalledWith({
        where: { id: SINGLETON_ID, updatedAt: LOADED },
        data: input,
      });
    });

    it('writes the delivery-method flags and courier terms, including a null threshold (TASK-643)', async () => {
      deliverySetting.updateMany.mockResolvedValue({ count: 1 });
      const input = {
        pickupEnabled: true,
        otherEnabled: false,
        courierCityName: 'Київ',
        courierPrice: 120.5,
        courierFreeFrom: null,
      };

      await repository.updateSettings(input, LOADED);

      expect(deliverySetting.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: input }),
      );
    });

    it('refuses with 409 STALE_WRITE when the row moved on since it was loaded', async () => {
      deliverySetting.updateMany.mockResolvedValue({ count: 0 });
      deliverySetting.findFirst.mockResolvedValue({ updatedAt: new Date() });

      await expect(
        repository.updateSettings({ defaultWeightKg: 1.5 }, LOADED),
      ).rejects.toMatchObject({ status: 409, response: { error: 'STALE_WRITE' } });
    });
  });
});
