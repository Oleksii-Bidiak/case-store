import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { CarouselSource, PublishStatus } from '@prisma/client';
import { CarouselRepository } from './carousels.repository';
import { CarouselService, RESOLVE_CONCURRENCY } from './carousels.service';
import { CarouselEntity, CarouselItemEntity, PublicCarouselEntity } from './entities';
import { ProductService } from '../product/product.service';
import { ProductListQueryDto } from '../product/dto';
import { CategoryRepository } from '../category';
import { RevalidationNotifier } from '../publishing';
import { ReorderNotFoundError, ReorderStaleError } from '../common/reorder';
import { collectionVersion } from '../common/concurrency';

/** TASK-2537: every admin edit echoes the `updatedAt` its form loaded. */
const LOADED_AT = '2026-01-01T00:00:00.000Z';
const ITEMS_VERSION = 'a'.repeat(64);

const baseCarousel = {
  id: 'carousel-uuid-1',
  title: 'Хіти продажів',
  source: CarouselSource.BESTSELLING,
  categoryId: null as string | null,
  itemLimit: 12,
  sortOrder: 0,
  status: PublishStatus.PUBLISHED,
  publishedAt: new Date('2026-07-01T00:00:00.000Z'),
  scheduledAt: null,
  createdAt: new Date('2026-07-01T00:00:00.000Z'),
  updatedAt: new Date('2026-07-01T00:00:00.000Z'),
};

const draftCarousel = {
  ...baseCarousel,
  id: 'carousel-uuid-2',
  title: 'Чернетка',
  status: PublishStatus.DRAFT,
  publishedAt: null,
};

const productCard = { id: 'product-1', name: 'Case', slug: 'case' };

const carouselRepositoryMock = {
  findAllPublished: jest.fn(),
  findAllAdmin: jest.fn(),
  findById: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  publish: jest.fn(),
  unpublish: jest.fn(),
  delete: jest.fn(),
  findItemIds: jest.fn(),
  findItemsWithProducts: jest.fn(),
  replaceItems: jest.fn(),
  reorder: jest.fn(),
  findByIds: jest.fn(),
};

const productServiceMock = {
  findAll: jest.fn(),
  getCardsByIds: jest.fn(),
};

const categoryRepositoryMock = {
  findById: jest.fn(),
};

const revalidationMock = { revalidate: jest.fn() };

const carouselsTarget = { tags: ['carousels', 'home-blocks'], paths: ['/'] };

describe('CarouselService', () => {
  let service: CarouselService;

  beforeEach(async () => {
    jest.clearAllMocks();
    revalidationMock.revalidate.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CarouselService,
        { provide: CarouselRepository, useValue: carouselRepositoryMock },
        { provide: ProductService, useValue: productServiceMock },
        { provide: CategoryRepository, useValue: categoryRepositoryMock },
        { provide: RevalidationNotifier, useValue: revalidationMock },
      ],
    }).compile();

    service = module.get<CarouselService>(CarouselService);
  });

  describe('resolveProducts via findAllPublished — rule sources', () => {
    it('BESTSELLING delegates to ProductService.findAll with the bestselling params', async () => {
      carouselRepositoryMock.findAllPublished.mockResolvedValue([baseCarousel]);
      productServiceMock.findAll.mockResolvedValue({ items: [productCard], meta: {} });

      const result = await service.findAllPublished();

      expect(productServiceMock.findAll).toHaveBeenCalledTimes(1);
      const query = productServiceMock.findAll.mock.calls[0][0] as ProductListQueryDto;
      expect(query).toBeInstanceOf(ProductListQueryDto);
      expect(query).toMatchObject({
        isActive: true,
        sortBy: 'bestselling',
        sortOrder: 'desc',
        page: 1,
        limit: 12,
      });
      expect(query.onSale).toBeUndefined();
      expect(query.categoryId).toBeUndefined();
      expect(result[0]).toBeInstanceOf(PublicCarouselEntity);
      expect(result[0].products).toEqual([productCard]);
    });

    it('NEWEST delegates with createdAt desc ordering', async () => {
      carouselRepositoryMock.findAllPublished.mockResolvedValue([
        { ...baseCarousel, source: CarouselSource.NEWEST, itemLimit: 8 },
      ]);
      productServiceMock.findAll.mockResolvedValue({ items: [], meta: {} });

      await service.findAllPublished();

      const query = productServiceMock.findAll.mock.calls[0][0] as ProductListQueryDto;
      expect(query).toMatchObject({
        isActive: true,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        page: 1,
        limit: 8,
      });
      expect(query.onSale).toBeUndefined();
    });

    it('ON_SALE delegates with the server-side onSale filter', async () => {
      carouselRepositoryMock.findAllPublished.mockResolvedValue([
        { ...baseCarousel, source: CarouselSource.ON_SALE },
      ]);
      productServiceMock.findAll.mockResolvedValue({ items: [], meta: {} });

      await service.findAllPublished();

      const query = productServiceMock.findAll.mock.calls[0][0] as ProductListQueryDto;
      expect(query).toMatchObject({
        isActive: true,
        onSale: true,
        sortBy: 'createdAt',
        sortOrder: 'desc',
        page: 1,
        limit: 12,
      });
    });

    it('CATEGORY delegates with the stored categoryId (subtree rollup lives in findAll)', async () => {
      carouselRepositoryMock.findAllPublished.mockResolvedValue([
        { ...baseCarousel, source: CarouselSource.CATEGORY, categoryId: 'category-1' },
      ]);
      productServiceMock.findAll.mockResolvedValue({ items: [], meta: {} });

      await service.findAllPublished();

      const query = productServiceMock.findAll.mock.calls[0][0] as ProductListQueryDto;
      expect(query).toMatchObject({
        isActive: true,
        categoryId: 'category-1',
        sortBy: 'createdAt',
        sortOrder: 'desc',
        page: 1,
        limit: 12,
      });
    });

    it('CATEGORY with a null categoryId resolves to [] without calling findAll', async () => {
      carouselRepositoryMock.findAllPublished.mockResolvedValue([
        { ...baseCarousel, source: CarouselSource.CATEGORY, categoryId: null },
      ]);

      const result = await service.findAllPublished();

      expect(productServiceMock.findAll).not.toHaveBeenCalled();
      expect(result[0].products).toEqual([]);
    });
  });

  describe('resolveProducts via findAllPublished — MANUAL source', () => {
    it('orders item ids by sortOrder before calling getCardsByIds', async () => {
      carouselRepositoryMock.findAllPublished.mockResolvedValue([
        { ...baseCarousel, source: CarouselSource.MANUAL },
      ]);
      carouselRepositoryMock.findItemIds.mockResolvedValue([
        { productId: 'product-2', sortOrder: 0 },
        { productId: 'product-1', sortOrder: 1 },
      ]);
      productServiceMock.getCardsByIds.mockResolvedValue([productCard]);

      const result = await service.findAllPublished();

      expect(carouselRepositoryMock.findItemIds).toHaveBeenCalledWith('carousel-uuid-1');
      expect(productServiceMock.getCardsByIds).toHaveBeenCalledWith(['product-2', 'product-1']);
      expect(productServiceMock.findAll).not.toHaveBeenCalled();
      expect(result[0].products).toEqual([productCard]);
    });

    it('an empty item set resolves to [] without calling getCardsByIds', async () => {
      carouselRepositoryMock.findAllPublished.mockResolvedValue([
        { ...baseCarousel, source: CarouselSource.MANUAL },
      ]);
      carouselRepositoryMock.findItemIds.mockResolvedValue([]);

      const result = await service.findAllPublished();

      expect(productServiceMock.getCardsByIds).not.toHaveBeenCalled();
      expect(result[0].products).toEqual([]);
    });
  });

  describe('findAllPublished — empty-carousel behavior', () => {
    it('includes a carousel whose resolved product list is empty', async () => {
      carouselRepositoryMock.findAllPublished.mockResolvedValue([
        baseCarousel,
        { ...baseCarousel, id: 'carousel-uuid-3', source: CarouselSource.MANUAL },
      ]);
      productServiceMock.findAll.mockResolvedValue({ items: [productCard], meta: {} });
      carouselRepositoryMock.findItemIds.mockResolvedValue([]);

      const result = await service.findAllPublished();

      expect(result).toHaveLength(2);
      expect(result[1].id).toBe('carousel-uuid-3');
      expect(result[1].products).toEqual([]);
    });
  });

  describe('resolvePublic (TASK-661)', () => {
    it('resolves rows in the given order, whatever their status', async () => {
      productServiceMock.findAll.mockResolvedValue({ items: [productCard], meta: {} });

      const result = await service.resolvePublic([draftCarousel, baseCarousel]);

      expect(result.map((carousel) => carousel.id)).toEqual(['carousel-uuid-2', 'carousel-uuid-1']);
      expect(result[0]).toBeInstanceOf(PublicCarouselEntity);
      expect(result[0].status).toBe(PublishStatus.DRAFT);
      expect(result[1].products).toEqual([productCard]);
    });

    it('resolves a carousel that appears twice only once', async () => {
      productServiceMock.findAll.mockResolvedValue({ items: [productCard], meta: {} });

      const result = await service.resolvePublic([baseCarousel, baseCarousel]);

      expect(result).toHaveLength(2);
      expect(productServiceMock.findAll).toHaveBeenCalledTimes(1);
    });

    // TASK-1894: distinct carousels resolve in parallel, bounded, in input order.
    it('resolves at most RESOLVE_CONCURRENCY carousels at once and keeps the input order', async () => {
      const ids = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'];
      const rows = ids.map((id) => ({ ...baseCarousel, id, source: CarouselSource.MANUAL }));
      let inFlight = 0;
      let peak = 0;
      carouselRepositoryMock.findItemIds.mockImplementation(async (id: string) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        // Later carousels finish first.
        await new Promise((resolve) => setTimeout(resolve, (ids.length - ids.indexOf(id)) * 2));
        inFlight -= 1;
        return [{ productId: `p-${id}`, sortOrder: 0 }];
      });
      productServiceMock.getCardsByIds.mockImplementation(async ([productId]: string[]) => [
        { id: productId },
      ]);

      const result = await service.resolvePublic([...rows, rows[0]]);

      expect(peak).toBe(RESOLVE_CONCURRENCY);
      expect(carouselRepositoryMock.findItemIds).toHaveBeenCalledTimes(ids.length);
      expect(result.map((carousel) => carousel.id)).toEqual([...ids, 'c0']);
      expect(result.map((carousel) => carousel.products[0]?.id)).toEqual([
        ...ids.map((id) => `p-${id}`),
        'p-c0',
      ]);
    });

    it('resolves products identically to the public list (one code path)', async () => {
      productServiceMock.findAll.mockResolvedValue({ items: [productCard], meta: {} });

      await service.resolvePublic([baseCarousel]);

      const query = productServiceMock.findAll.mock.calls[0][0] as ProductListQueryDto;
      expect(query).toMatchObject({
        isActive: true,
        sortBy: 'bestselling',
        sortOrder: 'desc',
        page: 1,
        limit: 12,
      });
    });
  });

  describe('findAllAdmin / findByIdAdmin', () => {
    it('forwards the status filter and maps to entities', async () => {
      carouselRepositoryMock.findAllAdmin.mockResolvedValue({
        carousels: [baseCarousel, draftCarousel],
        total: 2,
      });

      const result = await service.findAllAdmin({ status: undefined });

      expect(result.items).toHaveLength(2);
      expect(result.items[0]).toBeInstanceOf(CarouselEntity);
      expect(carouselRepositoryMock.findAllAdmin).toHaveBeenCalledWith({
        status: undefined,
        page: undefined,
        limit: undefined,
        search: undefined,
      });
    });

    // TASK-357: an unpaginated read still reports a truthful count.
    it('reports the whole list as one page when page/limit are omitted', async () => {
      carouselRepositoryMock.findAllAdmin.mockResolvedValue({
        carousels: [baseCarousel, draftCarousel],
        total: 2,
      });

      const result = await service.findAllAdmin({});

      expect(result.meta).toEqual({ total: 2, page: 1, limit: 2, totalPages: 1 });
    });

    it('forwards pagination and search, and reports the page the caller asked for', async () => {
      carouselRepositoryMock.findAllAdmin.mockResolvedValue({
        carousels: [baseCarousel],
        total: 7,
      });

      const result = await service.findAllAdmin({ page: 2, limit: 3, search: 'хіт' });

      expect(carouselRepositoryMock.findAllAdmin).toHaveBeenCalledWith(
        expect.objectContaining({ page: 2, limit: 3, search: 'хіт' }),
      );
      expect(result.meta).toEqual({ total: 7, page: 2, limit: 3, totalPages: 3 });
    });

    it('findByIdAdmin throws NotFoundException when not found', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.findByIdAdmin('missing')).rejects.toThrow(NotFoundException);
    });
  });

  describe('create', () => {
    it('defaults to DRAFT (no publish, no revalidation) when status omitted', async () => {
      carouselRepositoryMock.create.mockResolvedValue(draftCarousel);

      await service.create({ title: 'Чернетка', source: CarouselSource.BESTSELLING });

      const passed = carouselRepositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        publishedAt: Date | null;
        categoryId: string | null;
      };
      expect(passed.status).toBe(PublishStatus.DRAFT);
      expect(passed.publishedAt).toBeNull();
      expect(passed.categoryId).toBeNull();
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('stamps publishedAt and revalidates the homepage when created PUBLISHED', async () => {
      carouselRepositoryMock.create.mockResolvedValue(baseCarousel);

      await service.create({
        title: 'Хіти продажів',
        source: CarouselSource.BESTSELLING,
        status: PublishStatus.PUBLISHED,
      });

      const passed = carouselRepositoryMock.create.mock.calls[0][0] as {
        status: PublishStatus;
        publishedAt: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.PUBLISHED);
      expect(passed.publishedAt).toBeInstanceOf(Date);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith(carouselsTarget);
    });

    it('verifies the category exists when source = CATEGORY and stores its id', async () => {
      categoryRepositoryMock.findById.mockResolvedValue({ id: 'category-1' });
      carouselRepositoryMock.create.mockResolvedValue({
        ...draftCarousel,
        source: CarouselSource.CATEGORY,
        categoryId: 'category-1',
      });

      await service.create({
        title: 'Аксесуари',
        source: CarouselSource.CATEGORY,
        categoryId: 'category-1',
      });

      expect(categoryRepositoryMock.findById).toHaveBeenCalledWith('category-1');
      const passed = carouselRepositoryMock.create.mock.calls[0][0] as {
        categoryId: string | null;
      };
      expect(passed.categoryId).toBe('category-1');
    });

    it('rejects an unresolvable categoryId when source = CATEGORY before writing', async () => {
      categoryRepositoryMock.findById.mockResolvedValue(null);

      await expect(
        service.create({
          title: 'Аксесуари',
          source: CarouselSource.CATEGORY,
          categoryId: 'missing-category',
        }),
      ).rejects.toThrow(NotFoundException);
      expect(carouselRepositoryMock.create).not.toHaveBeenCalled();
    });

    it('ignores a supplied categoryId for a non-CATEGORY source (stores null)', async () => {
      carouselRepositoryMock.create.mockResolvedValue(draftCarousel);

      await service.create({
        title: 'Хіти',
        source: CarouselSource.BESTSELLING,
        categoryId: 'category-1',
      });

      expect(categoryRepositoryMock.findById).not.toHaveBeenCalled();
      const passed = carouselRepositoryMock.create.mock.calls[0][0] as {
        categoryId: string | null;
      };
      expect(passed.categoryId).toBeNull();
    });
  });

  describe('update', () => {
    it('throws NotFoundException when the carousel is missing', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.update('missing', { title: 'x' }, LOADED_AT)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('does not touch publish fields when status is omitted', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(baseCarousel);
      carouselRepositoryMock.update.mockResolvedValue(baseCarousel);

      await service.update('carousel-uuid-1', { title: 'Renamed' }, LOADED_AT);

      const passed = carouselRepositoryMock.update.mock.calls[0][1] as {
        status?: PublishStatus;
        publishedAt?: Date | null;
      };
      expect(passed.status).toBeUndefined();
      expect(passed.publishedAt).toBeUndefined();
    });

    it('revalidates when editing an already-PUBLISHED carousel in place', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(baseCarousel);
      carouselRepositoryMock.update.mockResolvedValue(baseCarousel);

      await service.update('carousel-uuid-1', { title: 'Renamed' }, LOADED_AT);

      expect(revalidationMock.revalidate).toHaveBeenCalledWith(carouselsTarget);
    });

    it('does not revalidate when editing a DRAFT that stays draft', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(draftCarousel);
      carouselRepositoryMock.update.mockResolvedValue(draftCarousel);

      await service.update('carousel-uuid-2', { title: 'Renamed' }, LOADED_AT);

      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('preserves the original publishedAt when re-saving an already-PUBLISHED carousel', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(baseCarousel);
      carouselRepositoryMock.update.mockResolvedValue(baseCarousel);

      await service.update('carousel-uuid-1', { status: PublishStatus.PUBLISHED }, LOADED_AT);

      const passed = carouselRepositoryMock.update.mock.calls[0][1] as {
        status?: PublishStatus;
        publishedAt?: Date | null;
      };
      expect(passed.status).toBe(PublishStatus.PUBLISHED);
      expect(passed.publishedAt).toEqual(baseCarousel.publishedAt);
    });

    it('requires a resolvable category when switching source to CATEGORY', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(draftCarousel);
      categoryRepositoryMock.findById.mockResolvedValue(null);

      await expect(
        service.update(
          'carousel-uuid-2',
          {
            source: CarouselSource.CATEGORY,
            categoryId: 'missing-category',
          },
          LOADED_AT,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(carouselRepositoryMock.update).not.toHaveBeenCalled();
    });

    it('throws when switching to CATEGORY with no categoryId anywhere', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(draftCarousel);

      await expect(
        service.update('carousel-uuid-2', { source: CarouselSource.CATEGORY }, LOADED_AT),
      ).rejects.toThrow(NotFoundException);
    });

    it('falls back to the existing categoryId when switching to CATEGORY without one', async () => {
      carouselRepositoryMock.findById.mockResolvedValue({
        ...draftCarousel,
        categoryId: 'category-1',
      });
      categoryRepositoryMock.findById.mockResolvedValue({ id: 'category-1' });
      carouselRepositoryMock.update.mockResolvedValue(draftCarousel);

      await service.update('carousel-uuid-2', { source: CarouselSource.CATEGORY }, LOADED_AT);

      expect(categoryRepositoryMock.findById).toHaveBeenCalledWith('category-1');
      const passed = carouselRepositoryMock.update.mock.calls[0][1] as {
        categoryId?: string | null;
      };
      expect(passed.categoryId).toBe('category-1');
    });

    it('clears the stored categoryId when switching away from CATEGORY', async () => {
      carouselRepositoryMock.findById.mockResolvedValue({
        ...draftCarousel,
        source: CarouselSource.CATEGORY,
        categoryId: 'category-1',
      });
      carouselRepositoryMock.update.mockResolvedValue(draftCarousel);

      await service.update('carousel-uuid-2', { source: CarouselSource.MANUAL }, LOADED_AT);

      const passed = carouselRepositoryMock.update.mock.calls[0][1] as {
        categoryId?: string | null;
      };
      expect(passed.categoryId).toBeNull();
    });
  });

  describe('publish / unpublish', () => {
    it('publish throws NotFoundException when missing', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(null);
      await expect(service.publish('missing', LOADED_AT)).rejects.toThrow(NotFoundException);
    });

    it('publish sets the carousel PUBLISHED and revalidates the homepage', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(draftCarousel);
      carouselRepositoryMock.publish.mockResolvedValue({
        ...draftCarousel,
        status: PublishStatus.PUBLISHED,
      });

      const result = await service.publish('carousel-uuid-2', LOADED_AT);

      expect(carouselRepositoryMock.publish).toHaveBeenCalledWith('carousel-uuid-2', LOADED_AT);
      expect(result.status).toBe(PublishStatus.PUBLISHED);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith(carouselsTarget);
    });

    it('unpublish sets the carousel DRAFT and revalidates the homepage', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(baseCarousel);
      carouselRepositoryMock.unpublish.mockResolvedValue({
        ...baseCarousel,
        status: PublishStatus.DRAFT,
      });

      const result = await service.unpublish('carousel-uuid-1', LOADED_AT);

      expect(carouselRepositoryMock.unpublish).toHaveBeenCalledWith('carousel-uuid-1', LOADED_AT);
      expect(result.status).toBe(PublishStatus.DRAFT);
      expect(revalidationMock.revalidate).toHaveBeenCalledWith(carouselsTarget);
    });
  });

  describe('delete', () => {
    it('throws NotFoundException when missing', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(null);
      await expect(service.delete('missing')).rejects.toThrow(NotFoundException);
    });

    it('hard-deletes and revalidates when the carousel was PUBLISHED', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(baseCarousel);
      carouselRepositoryMock.delete.mockResolvedValue(baseCarousel);

      await service.delete('carousel-uuid-1');

      expect(carouselRepositoryMock.delete).toHaveBeenCalledWith('carousel-uuid-1');
      expect(revalidationMock.revalidate).toHaveBeenCalledWith(carouselsTarget);
    });

    it('hard-deletes without revalidating when the carousel was a DRAFT', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(draftCarousel);
      carouselRepositoryMock.delete.mockResolvedValue(draftCarousel);

      await service.delete('carousel-uuid-2');

      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });
  });

  describe('getItems', () => {
    const itemRow = {
      id: 'item-1',
      productId: 'product-1',
      sortOrder: 0,
      product: {
        id: 'product-1',
        name: 'Case',
        price: { toString: () => '29.99' },
        isActive: false,
        images: [{ url: '/images/case.jpg' }],
      },
    };

    it('throws NotFoundException when the carousel is missing', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(null);
      await expect(service.getItems('missing')).rejects.toThrow(NotFoundException);
    });

    it('maps repository rows to entities, keeping inactive products (admin fidelity)', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(baseCarousel);
      carouselRepositoryMock.findItemsWithProducts.mockResolvedValue([itemRow]);

      const { items: result, version } = await service.getItems('carousel-uuid-1');

      // TASK-2537: the list version the next item save echoes back.
      expect(version).toBe(collectionVersion(['product-1=0']));
      expect(result).toHaveLength(1);
      expect(result[0]).toBeInstanceOf(CarouselItemEntity);
      expect(result[0].product).toMatchObject({
        id: 'product-1',
        name: 'Case',
        imageUrl: '/images/case.jpg',
        price: '29.99',
        isActive: false,
      });
    });
  });

  describe('setItems', () => {
    beforeEach(() => {
      carouselRepositoryMock.findItemsWithProducts.mockResolvedValue([]);
      carouselRepositoryMock.replaceItems.mockResolvedValue([]);
    });

    it('throws NotFoundException when the carousel is missing', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.setItems('missing', { items: [] }, ITEMS_VERSION)).rejects.toThrow(
        NotFoundException,
      );
      expect(carouselRepositoryMock.replaceItems).not.toHaveBeenCalled();
    });

    it('full-replaces the item set (add / remove / reorder in one write)', async () => {
      carouselRepositoryMock.findById.mockResolvedValue({
        ...baseCarousel,
        source: CarouselSource.MANUAL,
      });

      await service.setItems(
        'carousel-uuid-1',
        {
          items: [
            { productId: 'product-2', sortOrder: 0 },
            { productId: 'product-1', sortOrder: 1 },
          ],
        },
        ITEMS_VERSION,
      );

      expect(carouselRepositoryMock.replaceItems).toHaveBeenCalledWith(
        'carousel-uuid-1',
        [
          { productId: 'product-2', sortOrder: 0 },
          { productId: 'product-1', sortOrder: 1 },
        ],
        ITEMS_VERSION,
      );
    });

    it('answers the list the write stored, with its new version (TASK-2537)', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(draftCarousel);
      carouselRepositoryMock.replaceItems.mockResolvedValue([]);

      const saved = await service.setItems('carousel-uuid-2', { items: [] }, ITEMS_VERSION);

      expect(saved).toEqual({ items: [], version: collectionVersion([]) });
    });

    it('clears to empty via an empty items array', async () => {
      carouselRepositoryMock.findById.mockResolvedValue({
        ...baseCarousel,
        source: CarouselSource.MANUAL,
      });

      await service.setItems('carousel-uuid-1', { items: [] }, ITEMS_VERSION);

      expect(carouselRepositoryMock.replaceItems).toHaveBeenCalledWith(
        'carousel-uuid-1',
        [],
        ITEMS_VERSION,
      );
    });

    it('accepts a write on a non-MANUAL carousel (inert until switched)', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(draftCarousel);

      await service.setItems(
        'carousel-uuid-2',
        { items: [{ productId: 'product-1', sortOrder: 0 }] },
        ITEMS_VERSION,
      );

      expect(carouselRepositoryMock.replaceItems).toHaveBeenCalledWith(
        'carousel-uuid-2',
        [{ productId: 'product-1', sortOrder: 0 }],
        ITEMS_VERSION,
      );
    });

    it('revalidates only when the target carousel is currently PUBLISHED', async () => {
      carouselRepositoryMock.findById.mockResolvedValue({
        ...baseCarousel,
        source: CarouselSource.MANUAL,
      });

      await service.setItems('carousel-uuid-1', { items: [] }, ITEMS_VERSION);

      expect(revalidationMock.revalidate).toHaveBeenCalledWith(carouselsTarget);
    });

    it('does not revalidate when the target carousel is a DRAFT', async () => {
      carouselRepositoryMock.findById.mockResolvedValue(draftCarousel);

      await service.setItems('carousel-uuid-2', { items: [] }, ITEMS_VERSION);

      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });
  });

  // ─── reorder (TASK-428; one global list since TASK-660) ────────────────────

  describe('reorder', () => {
    const payload = {
      orderedIds: ['carousel-uuid-2', 'carousel-uuid-1'],
      expectedIds: ['carousel-uuid-1', 'carousel-uuid-2'],
    };

    it('returns the refreshed list with meta', async () => {
      carouselRepositoryMock.reorder.mockResolvedValue({
        carousels: [draftCarousel, baseCarousel],
        total: 2,
      });

      const result = await service.reorder(payload);

      expect(carouselRepositoryMock.reorder).toHaveBeenCalledWith(
        payload.orderedIds,
        payload.expectedIds,
      );
      expect(result.items[0]).toBeInstanceOf(CarouselEntity);
      // The unpaginated shape: one page holding everything (the panel writes this
      // response straight into the list query's cache).
      expect(result.meta).toEqual({ total: 2, page: 1, limit: 2, totalPages: 1 });
    });

    // TASK-660: the homepage order belongs to the homepage blocks, and nothing on the
    // storefront reads `/api/carousels` — a reorder changes nothing a shopper sees.
    it('never revalidates the storefront, even when published carousels moved', async () => {
      carouselRepositoryMock.reorder.mockResolvedValue({
        carousels: [baseCarousel, draftCarousel],
        total: 2,
      });

      await service.reorder(payload);

      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('maps REORDER_STALE onto 409 with the stable code on the wire', async () => {
      carouselRepositoryMock.reorder.mockRejectedValue(new ReorderStaleError());

      await expect(service.reorder(payload)).rejects.toMatchObject({
        status: 409,
        response: { error: 'REORDER_STALE' },
      });
      expect(revalidationMock.revalidate).not.toHaveBeenCalled();
    });

    it('maps REORDER_NOT_FOUND onto 404 with the stable code on the wire', async () => {
      carouselRepositoryMock.reorder.mockRejectedValue(new ReorderNotFoundError());

      await expect(service.reorder(payload)).rejects.toMatchObject({
        status: 404,
        response: { error: 'REORDER_NOT_FOUND' },
      });
    });
  });
});
