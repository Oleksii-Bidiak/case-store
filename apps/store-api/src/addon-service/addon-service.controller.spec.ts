import { Test, TestingModule } from '@nestjs/testing';
import { AddonDeltaType } from '@prisma/client';
import { AddonServiceController } from './addon-service.controller';
import { AdminAddonServiceController } from './admin-addon-service.controller';
import { AddonServiceService } from './addon-service.service';
import { PermissionGuard } from '../auth/permissions';
import { REQUIRE_PERMISSION_KEY } from '../auth/permissions/require-permission.decorator';

/**
 * Controller-level unit tests (TASK-174): every route delegates to the service
 * and wraps the result in the `{ data }` envelope; no business logic leaks into
 * the controller layer. The admin controller is additionally pinned to the
 * `PermissionGuard` — the public one must carry no guard at all.
 */
describe('AddonService controllers (TASK-174)', () => {
  let publicController: AddonServiceController;
  let adminController: AdminAddonServiceController;

  const addonServiceService = {
    resolveForProduct: jest.fn(),
    resolveForProductForAdmin: jest.fn(),
    findAllAdmin: jest.fn(),
    findAllActive: jest.fn(),
    findPublicActive: jest.fn(),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    setActive: jest.fn(),
    findCategoryTemplate: jest.fn(),
    setCategoryTemplate: jest.fn(),
    resolveTemplateForCategory: jest.fn(),
    findProductDeltas: jest.fn(),
    setProductDelta: jest.fn(),
    clearProductDelta: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AddonServiceController, AdminAddonServiceController],
      providers: [{ provide: AddonServiceService, useValue: addonServiceService }],
    })
      .overrideGuard(PermissionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    publicController = module.get(AddonServiceController);
    adminController = module.get(AdminAddonServiceController);
  });

  describe('public', () => {
    it('GET /addon-services/resolved-for-product/:productId returns the resolved list', async () => {
      const addons = [{ addonServiceId: 'svc-a', name: 'Warranty', price: '499.00' }];
      addonServiceService.resolveForProduct.mockResolvedValue(addons);

      expect(await publicController.resolveForProduct('p1')).toEqual({ data: addons });
      expect(addonServiceService.resolveForProduct).toHaveBeenCalledWith('p1');
    });

    it('GET /addon-services/active returns the offered services in { data } (TASK-561)', async () => {
      const services = [{ id: 'svc-a', name: 'Warranty', description: null, price: '499.00' }];
      addonServiceService.findPublicActive.mockResolvedValue(services);

      expect(await publicController.findActive()).toEqual({ data: services });
      expect(addonServiceService.findPublicActive).toHaveBeenCalled();
      // Not the admin picker's read — that one carries isActive and timestamps.
      expect(addonServiceService.findAllActive).not.toHaveBeenCalled();
    });

    it('carries no guard — the resolved list is public', () => {
      expect(Reflect.getMetadata('__guards__', AddonServiceController)).toBeUndefined();
    });
  });

  describe('admin', () => {
    it('is gated by PermissionGuard at the controller level (every route)', () => {
      const guards = Reflect.getMetadata('__guards__', AdminAddonServiceController) as unknown[];
      expect(guards).toContain(PermissionGuard);
    });

    it('delegates catalog CRUD and wraps single results in { data }', async () => {
      addonServiceService.create.mockResolvedValue({ id: 'svc-a' });
      addonServiceService.update.mockResolvedValue({ id: 'svc-a' });
      addonServiceService.setActive.mockResolvedValue({ id: 'svc-a', isActive: false });
      addonServiceService.findById.mockResolvedValue({ id: 'svc-a' });

      expect(await adminController.create({ name: 'W', price: 1 })).toEqual({
        data: { id: 'svc-a' },
      });
      expect(
        await adminController.update('svc-a', {
          name: 'W2',
          expectedUpdatedAt: '2026-01-01T00:00:00.000Z',
        }),
      ).toEqual({
        data: { id: 'svc-a' },
      });
      // TASK-2537: the token travels apart from the fields it guards.
      expect(addonServiceService.update).toHaveBeenCalledWith(
        'svc-a',
        { name: 'W2' },
        '2026-01-01T00:00:00.000Z',
      );
      expect(
        await adminController.setStatus('svc-a', {
          isActive: false,
          expectedUpdatedAt: '2026-01-01T00:00:00.000Z',
        }),
      ).toEqual({
        data: { id: 'svc-a', isActive: false },
      });
      expect(await adminController.findById('svc-a')).toEqual({ data: { id: 'svc-a' } });
      // TASK-2673: the list row's version reaches the service.
      expect(addonServiceService.setActive).toHaveBeenCalledWith(
        'svc-a',
        false,
        '2026-01-01T00:00:00.000Z',
      );
    });

    it('builds the paginated { data, meta } envelope from the service page (TASK-806)', async () => {
      const services = [{ id: 'svc-a' }];
      const meta = { total: 1, page: 1, limit: 20, totalPages: 1 };
      addonServiceService.findAllAdmin.mockResolvedValue({ items: services, meta });

      expect(await adminController.findAllAdmin({ page: 1, limit: 20 })).toEqual({
        data: services,
        meta,
      });
    });

    it('wraps the active picker list in { data } (TASK-806)', async () => {
      const services = [{ id: 'svc-a' }];
      addonServiceService.findAllActive.mockResolvedValue(services);

      expect(await adminController.findAllActive()).toEqual({ data: services });
    });

    it('delegates the category-template read/replace routes', async () => {
      // TASK-2537: the own template travels with its version, both ways.
      const loaded = { addonServiceIds: ['svc-a'], templateVersion: 'a'.repeat(64) };
      const saved = { addonServiceIds: [], templateVersion: 'b'.repeat(64) };
      addonServiceService.findCategoryTemplate.mockResolvedValue(loaded);
      addonServiceService.setCategoryTemplate.mockResolvedValue(saved);
      addonServiceService.resolveTemplateForCategory.mockResolvedValue({ source: 'none' });

      expect(await adminController.getCategoryTemplate('cat-1')).toEqual({ data: loaded });
      expect(
        await adminController.setCategoryTemplate('cat-1', {
          addonServiceIds: [],
          expectedVersion: loaded.templateVersion,
        }),
      ).toEqual({ data: saved });
      expect(await adminController.resolveCategoryTemplate('cat-1')).toEqual({
        data: { source: 'none' },
      });
      expect(addonServiceService.setCategoryTemplate).toHaveBeenCalledWith('cat-1', {
        addonServiceIds: [],
        expectedVersion: loaded.templateVersion,
      });
    });

    it('resolves any non-deleted product for the panel/card under products:read (TASK-781)', async () => {
      const addons = [{ addonServiceId: 'svc-a', name: 'Warranty', price: '499.00' }];
      addonServiceService.resolveForProductForAdmin.mockResolvedValue(addons);

      expect(await adminController.adminResolveForProduct('p1')).toEqual({ data: addons });
      expect(addonServiceService.resolveForProductForAdmin).toHaveBeenCalledWith('p1');
      expect(addonServiceService.resolveForProduct).not.toHaveBeenCalled();
      expect(
        Reflect.getMetadata(
          REQUIRE_PERMISSION_KEY,
          AdminAddonServiceController.prototype.adminResolveForProduct,
        ),
      ).toBe('products:read');
    });

    it('delegates the product-delta upsert and clear routes', async () => {
      addonServiceService.setProductDelta.mockResolvedValue({ id: 'd1' });

      expect(
        await adminController.setProductDelta('p1', 'svc-a', {
          type: AddonDeltaType.OVERRIDE,
          price: 1299,
        }),
      ).toEqual({ data: { id: 'd1' } });
      expect(addonServiceService.setProductDelta).toHaveBeenCalledWith('p1', 'svc-a', {
        type: AddonDeltaType.OVERRIDE,
        price: 1299,
      });

      expect(await adminController.clearProductDelta('p1', 'svc-a')).toEqual({ data: null });
      expect(addonServiceService.clearProductDelta).toHaveBeenCalledWith('p1', 'svc-a');
    });
  });
});
