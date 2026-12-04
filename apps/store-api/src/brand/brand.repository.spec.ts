import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../prisma';
import { BrandRepository } from './brand.repository';
import { PUBLIC_PRODUCT_WHERE } from '../product/product-visibility';

/** TASK-2537: every admin edit save echoes the `updatedAt` its form loaded. */
const LOADED_AT = '2026-01-01T00:00:00.000Z';

const mockBrand = {
  id: 'brand-uuid-1',
  name: 'Spigen',
  slug: 'spigen',
  logo: 'http://localhost:3001/uploads/content/spigen.webp',
  isActive: true,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

const prismaMock = {
  brand: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  // TASK-2537: the guarded edit runs its version check and re-read in one transaction.
  $transaction: jest.fn(),
};

describe('BrandRepository', () => {
  let repository: BrandRepository;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [BrandRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();

    repository = module.get<BrandRepository>(BrandRepository);
  });

  describe('findById / findBySlug', () => {
    it('finds a brand by id', async () => {
      prismaMock.brand.findUnique.mockResolvedValue(mockBrand);

      const result = await repository.findById('brand-uuid-1');

      expect(result).toEqual(mockBrand);
      expect(prismaMock.brand.findUnique).toHaveBeenCalledWith({ where: { id: 'brand-uuid-1' } });
    });

    it('finds a brand by slug', async () => {
      prismaMock.brand.findUnique.mockResolvedValue(mockBrand);

      const result = await repository.findBySlug('spigen');

      expect(result).toEqual(mockBrand);
      expect(prismaMock.brand.findUnique).toHaveBeenCalledWith({ where: { slug: 'spigen' } });
    });

    it('returns null when not found', async () => {
      prismaMock.brand.findUnique.mockResolvedValue(null);

      expect(await repository.findById('ghost')).toBeNull();
    });
  });

  describe('findAllActive', () => {
    it('returns only active brands ordered by name', async () => {
      prismaMock.brand.findMany.mockResolvedValue([mockBrand]);

      const result = await repository.findAllActive();

      expect(result).toEqual([mockBrand]);
      expect(prismaMock.brand.findMany).toHaveBeenCalledWith({
        where: { isActive: true },
        orderBy: { name: 'asc' },
      });
    });

    // TASK-414. The dropdown must never offer a brand that filters the grid to
    // nothing, so the relation filter mirrors ALL FOUR of the PUBLIC listing's
    // visibility rules — active AND not soft-deleted AND in the subtree AND in
    // an active category. The last one is the one that is easy to talk yourself
    // out of: the subtree of a parent includes DEACTIVATED children, so a brand
    // stocked only there was offered and then filtered the grid to nothing.
    it('narrows to brands with a purchasable product in the given categories', async () => {
      prismaMock.brand.findMany.mockResolvedValue([mockBrand]);

      await repository.findAllActive(['cat-1', 'cat-1-child']);

      expect(prismaMock.brand.findMany).toHaveBeenCalledWith({
        where: {
          isActive: true,
          products: {
            some: { ...PUBLIC_PRODUCT_WHERE, categoryId: { in: ['cat-1', 'cat-1-child'] } },
          },
        },
        orderBy: { name: 'asc' },
      });
    });

    it('applies no product filter at all when no categories are given', async () => {
      prismaMock.brand.findMany.mockResolvedValue([mockBrand]);

      await repository.findAllActive(undefined);

      const where = prismaMock.brand.findMany.mock.calls.at(-1)![0].where;
      expect(where).not.toHaveProperty('products');
    });
  });

  describe('findAllAdmin', () => {
    const countInclude = {
      _count: { select: { products: { where: { deletedAt: null } } } },
    };

    it('paginates with no filters (skip/take derived from page/limit)', async () => {
      prismaMock.brand.findMany.mockResolvedValue([
        { ...mockBrand, _count: { products: 7 } },
      ] as never);
      prismaMock.brand.count.mockResolvedValue(1);

      const result = await repository.findAllAdmin({ page: 1, limit: 20 });

      // TASK-840: the count rides along as its own field, never leaks `_count`.
      expect(result).toEqual({ brands: [{ brand: mockBrand, productCount: 7 }], total: 1 });
      expect(prismaMock.brand.findMany).toHaveBeenCalledWith({
        where: {},
        skip: 0,
        take: 20,
        orderBy: { name: 'asc' },
        include: countInclude,
      });
    });

    it('counts live products only — soft-deleted ones are excluded, hidden ones are not', async () => {
      prismaMock.brand.findMany.mockResolvedValue([]);
      prismaMock.brand.count.mockResolvedValue(0);

      await repository.findAllAdmin({ page: 1, limit: 20 });

      const args = prismaMock.brand.findMany.mock.calls[0][0] as {
        include: { _count: { select: { products: { where: Record<string, unknown> } } } };
      };
      expect(args.include._count.select.products.where).toEqual({ deletedAt: null });
      expect(args.include._count.select.products.where).not.toHaveProperty('isActive');
    });

    it('applies the isActive filter and name search, and offsets by page', async () => {
      prismaMock.brand.findMany.mockResolvedValue([]);
      prismaMock.brand.count.mockResolvedValue(0);

      await repository.findAllAdmin({ page: 2, limit: 10, isActive: false, search: 'spig' });

      expect(prismaMock.brand.findMany).toHaveBeenCalledWith({
        where: { isActive: false, name: { contains: 'spig', mode: 'insensitive' } },
        skip: 10,
        take: 10,
        orderBy: { name: 'asc' },
        include: countInclude,
      });
    });
  });

  describe('create', () => {
    it('creates a brand with defaults for logo/isActive', async () => {
      prismaMock.brand.create.mockResolvedValue(mockBrand);

      const result = await repository.create({ name: 'Spigen', slug: 'spigen' });

      expect(result).toEqual(mockBrand);
      expect(prismaMock.brand.create).toHaveBeenCalledWith({
        data: { name: 'Spigen', slug: 'spigen', logo: null, isActive: true },
      });
    });
  });

  describe('update', () => {
    it('writes only the provided fields', async () => {
      const tx = {
        brand: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findFirst: jest.fn(),
          findUniqueOrThrow: jest.fn().mockResolvedValue({ ...mockBrand, name: 'Spigen UA' }),
        },
      };
      prismaMock.$transaction.mockImplementation((cb: (t: typeof tx) => Promise<unknown>) =>
        cb(tx),
      );

      const result = await repository.update('brand-uuid-1', { name: 'Spigen UA' }, LOADED_AT);

      expect(result.name).toBe('Spigen UA');
      // TASK-2537: the version the form loaded is part of the UPDATE's own WHERE.
      expect(tx.brand.updateMany).toHaveBeenCalledWith({
        where: { id: 'brand-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: { name: 'Spigen UA' },
      });
    });

    it('refuses a stale form with STALE_WRITE', async () => {
      const tx = {
        brand: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          findFirst: jest.fn().mockResolvedValue({ updatedAt: new Date() }),
          findUniqueOrThrow: jest.fn(),
        },
      };
      prismaMock.$transaction.mockImplementation((cb: (t: typeof tx) => Promise<unknown>) =>
        cb(tx),
      );

      await expect(
        repository.update('brand-uuid-1', { name: 'Spigen UA' }, LOADED_AT),
      ).rejects.toMatchObject({ response: { error: 'STALE_WRITE' } });
      expect(tx.brand.findUniqueOrThrow).not.toHaveBeenCalled();
    });
  });

  describe('setActive', () => {
    it('toggles the active flag — guarded by the list row’s version (TASK-2673)', async () => {
      const tx = {
        brand: {
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          findFirst: jest.fn(),
          findUniqueOrThrow: jest.fn().mockResolvedValue({ ...mockBrand, isActive: false }),
        },
      };
      prismaMock.$transaction.mockImplementation((cb: (t: typeof tx) => Promise<unknown>) =>
        cb(tx),
      );

      const result = await repository.setActive('brand-uuid-1', false, LOADED_AT);

      expect(result.isActive).toBe(false);
      expect(tx.brand.updateMany).toHaveBeenCalledWith({
        where: { id: 'brand-uuid-1', updatedAt: new Date(LOADED_AT) },
        data: { isActive: false },
      });
    });

    it('refuses a stale row action with STALE_WRITE', async () => {
      const tx = {
        brand: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          findFirst: jest.fn().mockResolvedValue({ updatedAt: new Date() }),
          findUniqueOrThrow: jest.fn(),
        },
      };
      prismaMock.$transaction.mockImplementation((cb: (t: typeof tx) => Promise<unknown>) =>
        cb(tx),
      );

      await expect(repository.setActive('brand-uuid-1', true, LOADED_AT)).rejects.toMatchObject({
        response: { error: 'STALE_WRITE' },
      });
      expect(tx.brand.findUniqueOrThrow).not.toHaveBeenCalled();
    });
  });
});
