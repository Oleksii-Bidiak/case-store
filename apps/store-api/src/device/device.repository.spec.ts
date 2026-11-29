import { Test, TestingModule } from '@nestjs/testing';
import { DeviceRepository, escapeLikePattern } from './device.repository';
import { PrismaService } from '../prisma';
import { ReorderDuplicateIdError, buildSortOrderUpdate } from '../common/reorder';
import { SlugRedirectEntity } from '@prisma/client';
import { SlugRedirectRepository } from '../slug-redirect';

describe('DeviceRepository', () => {
  let repo: DeviceRepository;

  /**
   * ONE deviceBrand delegate shared by the singleton and the transaction client (TASK-295):
   * `createBrand` and `reorderBrands` write through `tx.deviceBrand`, the plain reads
   * through `this.prisma.deviceBrand`, and the assertions do not care which.
   */
  const deviceBrandDelegate = {
    findMany: jest.fn(),
    count: jest.fn(),
    findUnique: jest.fn(),
    aggregate: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  };

  /** Model writes made INSIDE the rename transaction (TASK-699). */
  const txDeviceModel = {
    update: jest.fn(),
    updateMany: jest.fn(),
    findFirst: jest.fn(),
    findUniqueOrThrow: jest.fn(),
  };

  const txMock = {
    deviceBrand: deviceBrandDelegate,
    deviceModel: txDeviceModel,
    // `pg_advisory_xact_lock` — taken by `createBrand` and by `reorderBrands`.
    $executeRaw: jest.fn(),
  };

  const prismaMock = {
    deviceBrand: deviceBrandDelegate,
    deviceModel: {
      findMany: jest.fn(),
      count: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn((cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)),
    $queryRaw: jest.fn(),
  };

  const slugRedirectRepositoryMock = { recordRename: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DeviceRepository,
        { provide: PrismaService, useValue: prismaMock },
        { provide: SlugRedirectRepository, useValue: slugRedirectRepositoryMock },
      ],
    }).compile();
    repo = module.get(DeviceRepository);
  });

  // ─── models: update + slug rename (TASK-699) ──────────────────────────────

  describe('updateModel', () => {
    const LOADED_AT = '2026-01-01T00:00:00.000Z';
    const guardedWhere = { id: 'model-1', updatedAt: new Date(LOADED_AT) };
    const withBrand = { include: { brand: { select: { name: true } } } };

    it('guards the status toggle by the list row’s version too — no ledger row (TASK-2673)', async () => {
      txDeviceModel.updateMany.mockResolvedValue({ count: 1 });
      txDeviceModel.findUniqueOrThrow.mockResolvedValue({ id: 'model-1', isActive: false });

      await repo.updateModel('model-1', { isActive: false }, undefined, LOADED_AT);

      expect(txDeviceModel.updateMany).toHaveBeenCalledWith({
        where: guardedWhere,
        data: { isActive: false },
      });
      expect(prismaMock.deviceModel.update).not.toHaveBeenCalled();
      expect(slugRedirectRepositoryMock.recordRename).not.toHaveBeenCalled();
    });

    it('guards a form save by the loaded updatedAt and echoes the row it wrote (TASK-2537)', async () => {
      const saved = { id: 'model-1', name: 'iPhone 15 Pro (2023)', brand: { name: 'Apple' } };
      txDeviceModel.updateMany.mockResolvedValue({ count: 1 });
      txDeviceModel.findUniqueOrThrow.mockResolvedValue(saved);

      const result = await repo.updateModel(
        'model-1',
        { name: 'iPhone 15 Pro (2023)' },
        undefined,
        LOADED_AT,
      );

      expect(result).toBe(saved);
      expect(txDeviceModel.updateMany).toHaveBeenCalledWith({
        where: guardedWhere,
        data: { name: 'iPhone 15 Pro (2023)' },
      });
      expect(txDeviceModel.findUniqueOrThrow).toHaveBeenCalledWith({
        where: { id: 'model-1' },
        ...withBrand,
      });
      expect(slugRedirectRepositoryMock.recordRename).not.toHaveBeenCalled();
    });

    it('refuses a stale form with STALE_WRITE and records no redirect', async () => {
      txDeviceModel.updateMany.mockResolvedValue({ count: 0 });
      txDeviceModel.findFirst.mockResolvedValue({ updatedAt: new Date() });

      await expect(
        repo.updateModel(
          'model-1',
          { slug: 'iphone-15-pro-new' },
          { oldSlug: 'iphone-15-pro', newSlug: 'iphone-15-pro-new' },
          LOADED_AT,
        ),
      ).rejects.toMatchObject({ response: { error: 'STALE_WRITE' } });
      expect(slugRedirectRepositoryMock.recordRename).not.toHaveBeenCalled();
    });

    it('commits the model update and the DEVICE_MODEL ledger row in ONE transaction', async () => {
      const renamed = { id: 'model-1', slug: 'iphone-15-pro-new', brand: { name: 'Apple' } };
      txDeviceModel.updateMany.mockResolvedValue({ count: 1 });
      txDeviceModel.findUniqueOrThrow.mockResolvedValue(renamed);

      const result = await repo.updateModel(
        'model-1',
        { slug: 'iphone-15-pro-new' },
        { oldSlug: 'iphone-15-pro', newSlug: 'iphone-15-pro-new' },
        LOADED_AT,
      );

      expect(result).toBe(renamed);
      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      expect(txDeviceModel.updateMany).toHaveBeenCalledWith({
        where: guardedWhere,
        data: { slug: 'iphone-15-pro-new' },
      });
      expect(prismaMock.deviceModel.update).not.toHaveBeenCalled();
      expect(slugRedirectRepositoryMock.recordRename).toHaveBeenCalledWith(
        txMock,
        SlugRedirectEntity.DEVICE_MODEL,
        'iphone-15-pro',
        'iphone-15-pro-new',
      );
    });

    it('never records the redirect when the model update itself fails', async () => {
      txDeviceModel.updateMany.mockRejectedValue(new Error('P2002'));

      await expect(
        repo.updateModel(
          'model-1',
          { slug: 'taken' },
          { oldSlug: 'iphone-15-pro', newSlug: 'taken' },
          LOADED_AT,
        ),
      ).rejects.toThrow('P2002');
      expect(slugRedirectRepositoryMock.recordRename).not.toHaveBeenCalled();
    });
  });

  // ─── brands: create + reorder (TASK-295) ──────────────────────────────────

  describe('createBrand', () => {
    // Trap A: with the hand-typed `sortOrder` field gone from the admin form, the old
    // `?? 0` default would stack every new brand ON TOP OF the first one.
    it('APPENDS a new brand to the end of the list (max + 1), under the bucket lock', async () => {
      deviceBrandDelegate.aggregate.mockResolvedValue({ _max: { sortOrder: 1 } });
      deviceBrandDelegate.create.mockResolvedValue({ id: 'brand-1' });

      await repo.createBrand({ name: 'Xiaomi', slug: 'xiaomi' });

      expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
      expect(deviceBrandDelegate.create).toHaveBeenCalledWith({
        data: { name: 'Xiaomi', slug: 'xiaomi', sortOrder: 2, isActive: true },
      });
    });

    it('starts an EMPTY list at slot 0', async () => {
      deviceBrandDelegate.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
      deviceBrandDelegate.create.mockResolvedValue({ id: 'brand-1' });

      await repo.createBrand({ name: 'Apple', slug: 'apple' });

      expect(deviceBrandDelegate.create).toHaveBeenCalledWith({
        data: { name: 'Apple', slug: 'apple', sortOrder: 0, isActive: true },
      });
    });

    it('honours an EXPLICIT sortOrder without reading the list max', async () => {
      deviceBrandDelegate.create.mockResolvedValue({ id: 'brand-1' });

      await repo.createBrand({ name: 'Apple', slug: 'apple', sortOrder: 9 });

      expect(deviceBrandDelegate.aggregate).not.toHaveBeenCalled();
      expect(deviceBrandDelegate.create).toHaveBeenCalledWith({
        data: { name: 'Apple', slug: 'apple', sortOrder: 9, isActive: true },
      });
    });
  });

  describe('reorderBrands', () => {
    const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    it('locks the list, writes index → sortOrder and returns the refreshed admin list', async () => {
      // 1st findMany = the in-tx snapshot; 2nd = the refreshed list WITH model counts.
      deviceBrandDelegate.findMany
        .mockResolvedValueOnce([{ id: a }, { id: b }])
        .mockResolvedValueOnce([
          { id: b, name: 'Samsung', _count: { models: 4 } },
          { id: a, name: 'Apple', _count: { models: 7 } },
        ]);

      const result = await repo.reorderBrands([b, a], [a, b]);

      expect(result).toEqual({
        brands: [
          { brand: { id: b, name: 'Samsung' }, modelCount: 4 },
          { brand: { id: a, name: 'Apple' }, modelCount: 7 },
        ],
        total: 2,
      });
      // The lock, then ONE raw sort-order write that leaves `updatedAt` alone (TASK-2667).
      expect(txMock.$executeRaw).toHaveBeenCalledTimes(2);
      expect(txMock.$executeRaw).toHaveBeenLastCalledWith(
        buildSortOrderUpdate('deviceBrand', [
          { id: b, sortOrder: 0 },
          { id: a, sortOrder: 1 },
        ]),
      );
    });

    it('rejects a duplicate id (DUPLICATE_ID) and writes nothing', async () => {
      deviceBrandDelegate.findMany.mockResolvedValueOnce([{ id: a }, { id: b }]);

      await expect(repo.reorderBrands([a, a], [a, b])).rejects.toBeInstanceOf(
        ReorderDuplicateIdError,
      );

      expect(deviceBrandDelegate.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('findModels', () => {
    it('builds a brand + active + search where clause and paginates', async () => {
      prismaMock.deviceModel.findMany.mockResolvedValue([]);
      prismaMock.deviceModel.count.mockResolvedValue(0);

      await repo.findModels({
        page: 2,
        limit: 10,
        deviceBrandId: 'brand-1',
        search: 'pro',
        isActive: true,
      });

      expect(prismaMock.deviceModel.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            isActive: true,
            deviceBrandId: 'brand-1',
            name: { contains: 'pro', mode: 'insensitive' },
          },
          skip: 10,
          take: 10,
        }),
      );
    });

    it('omits the isActive filter when not specified (admin, all statuses)', async () => {
      prismaMock.deviceModel.findMany.mockResolvedValue([]);
      prismaMock.deviceModel.count.mockResolvedValue(0);

      await repo.findModels({});

      const arg = prismaMock.deviceModel.findMany.mock.calls[0][0];
      expect(arg.where).not.toHaveProperty('isActive');
    });
  });

  // TASK-702: the public picker/filter list reads a narrow column set, so the SEO
  // copy of the compat landing (metaTitle/metaDescription/description) is never
  // even fetched. TASK-1952 / TASK-2070: it carries the brand and the number of
  // compatible visible products, computed in ONE statement — never per model.
  describe('findPublicModels', () => {
    /** The single raw statement the call issued, as Prisma.Sql exposes it. */
    const issuedQuery = () => {
      expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
      return prismaMock.$queryRaw.mock.calls[0][0] as { sql: string; values: unknown[] };
    };

    const row = {
      id: 'model-1',
      deviceBrandId: 'brand-1',
      name: 'iPhone 15 Pro',
      slug: 'iphone-15-pro',
      series: 'iPhone 15',
      releaseYear: 2023,
      brandName: 'Apple',
      brandSlug: 'apple',
      productCount: BigInt(7),
    };

    it('reads models, brand and visible-product counts in one statement', async () => {
      prismaMock.$queryRaw.mockResolvedValue([row]);

      const result = await repo.findPublicModels({ limit: 50 });

      const { sql, values } = issuedQuery();
      expect(sql).toMatch(/JOIN device_brands db ON db\.id = dm\.device_brand_id/);
      expect(sql).toMatch(/GROUP BY pdc\.device_model_id/);
      // The visibility rule is the shared SQL twin of PUBLIC_PRODUCT_WHERE.
      expect(sql).toContain(
        'p.is_active = true AND p.deleted_at IS NULL AND c.is_active = true AND ' +
          'c.deleted_at IS NULL AND c.ancestors_active = true',
      );
      expect(sql).not.toMatch(/meta_title|meta_description|dm\.description/);
      expect(values).toEqual([50]);
      expect(prismaMock.deviceModel.findMany).not.toHaveBeenCalled();
      // bigint from the driver → plain number for JSON.
      expect(result).toEqual([{ ...row, productCount: 7 }]);
    });

    it('never lists an inactive model, whatever the caller passes', async () => {
      prismaMock.$queryRaw.mockResolvedValue([]);

      await repo.findPublicModels({});

      const { sql, values } = issuedQuery();
      expect(sql).toMatch(/WHERE dm\.is_active = true\s+ORDER BY/);
      expect(values).toEqual([50]);
    });

    it('binds the brand and an escaped case-insensitive name search as parameters', async () => {
      prismaMock.$queryRaw.mockResolvedValue([]);

      await repo.findPublicModels({ limit: 20, deviceBrandId: 'brand-1', search: '50%_pro' });

      const { sql, values } = issuedQuery();
      expect(sql).toMatch(
        /WHERE dm\.is_active = true AND dm\.device_brand_id = \? AND dm\.name ILIKE \?/,
      );
      expect(values).toEqual(['brand-1', '%50\\%\\_pro%', 20]);
    });

    it.each([
      [undefined, 'ORDER BY dm.release_year DESC, dm.name ASC, dm.id ASC'],
      ['name' as const, 'ORDER BY dm.name ASC, dm.id ASC'],
      ['popular' as const, 'ORDER BY "productCount" DESC, dm.name ASC, dm.id ASC'],
    ])('orders sort=%s by a constant clause', async (sort, orderBy) => {
      prismaMock.$queryRaw.mockResolvedValue([]);

      await repo.findPublicModels({ sort });

      expect(issuedQuery().sql).toContain(orderBy);
    });
  });

  describe('escapeLikePattern', () => {
    it('escapes LIKE wildcards and the escape character', () => {
      expect(escapeLikePattern('a%b_c\\d')).toBe('a\\%b\\_c\\\\d');
      expect(escapeLikePattern('iPhone 15')).toBe('iPhone 15');
    });
  });

  describe('findModelsBySeries (TASK-1955)', () => {
    it('short-circuits to [] without series (no query)', async () => {
      await expect(repo.findModelsBySeries([])).resolves.toEqual([]);
      expect(prismaMock.deviceModel.findMany).not.toHaveBeenCalled();
    });

    it('matches the series exactly, active AND inactive, with the brand', async () => {
      prismaMock.deviceModel.findMany.mockResolvedValue([]);

      await repo.findModelsBySeries(['iPhone 15', 'Galaxy S24']);

      const arg = prismaMock.deviceModel.findMany.mock.calls[0][0] as {
        where: Record<string, unknown>;
        include: unknown;
      };
      expect(arg.where).toEqual({ series: { in: ['iPhone 15', 'Galaxy S24'] } });
      expect(arg.include).toEqual({ brand: { select: { name: true } } });
    });
  });

  describe('findModelsByIds', () => {
    it('short-circuits to [] for an empty id set (no query)', async () => {
      const result = await repo.findModelsByIds([]);

      expect(result).toEqual([]);
      expect(prismaMock.deviceModel.findMany).not.toHaveBeenCalled();
    });

    it('queries the given ids with the brand relation', async () => {
      prismaMock.deviceModel.findMany.mockResolvedValue([]);

      await repo.findModelsByIds(['a', 'b']);

      expect(prismaMock.deviceModel.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: { in: ['a', 'b'] } } }),
      );
    });
  });

  describe('findBrandsWithCount', () => {
    const brandRow = {
      id: 'b1',
      name: 'Apple',
      slug: 'apple',
      isActive: true,
      sortOrder: 0,
      _count: { models: 5 },
    };

    it('maps the _count relation into a flat modelCount', async () => {
      prismaMock.deviceBrand.findMany.mockResolvedValue([brandRow]);

      const result = await repo.findBrandsWithCount();

      expect(result.brands[0]).toEqual({
        brand: { id: 'b1', name: 'Apple', slug: 'apple', isActive: true, sortOrder: 0 },
        modelCount: 5,
      });
      expect(result.total).toBe(1);
    });

    it('matches the name case-insensitively when searching', async () => {
      prismaMock.deviceBrand.findMany.mockResolvedValue([]);

      await repo.findBrandsWithCount({ search: 'ApPl' });

      expect(prismaMock.deviceBrand.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { name: { contains: 'ApPl', mode: 'insensitive' } } }),
      );
    });

    // TASK-357: absence of page/limit is the "return everything" signal the reorder UI
    // depends on — no skip/take, and no second round-trip to count rows we already hold.
    it('skips both pagination and the count query when page and limit are absent', async () => {
      prismaMock.deviceBrand.findMany.mockResolvedValue([brandRow]);

      await repo.findBrandsWithCount();

      expect(prismaMock.deviceBrand.count).not.toHaveBeenCalled();
    });

    it('paginates and counts once either page or limit is present', async () => {
      prismaMock.deviceBrand.findMany.mockResolvedValue([brandRow]);
      prismaMock.deviceBrand.count.mockResolvedValue(18);

      const result = await repo.findBrandsWithCount({ page: 2, limit: 5 });

      expect(result.total).toBe(18);
      expect(prismaMock.deviceBrand.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 5, take: 5 }),
      );
    });
  });

  describe('findModelsBySlugs (TASK-2077)', () => {
    it('resolves every slug in ONE query', async () => {
      prismaMock.deviceModel.findMany.mockResolvedValue([{ id: 'm1', slug: 'iphone-15' }]);

      const models = await repo.findModelsBySlugs(['iphone-15', 'nope']);

      expect(prismaMock.deviceModel.findMany).toHaveBeenCalledTimes(1);
      expect(prismaMock.deviceModel.findMany).toHaveBeenCalledWith({
        where: { slug: { in: ['iphone-15', 'nope'] } },
      });
      expect(models).toEqual([{ id: 'm1', slug: 'iphone-15' }]);
    });

    it('costs no query for an empty list', async () => {
      prismaMock.deviceModel.findMany.mockClear();

      await expect(repo.findModelsBySlugs([])).resolves.toEqual([]);
      expect(prismaMock.deviceModel.findMany).not.toHaveBeenCalled();
    });
  });
});
