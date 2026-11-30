import { Test, TestingModule } from '@nestjs/testing';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { BrandService } from './brand.service';
import { BrandController } from './brand.controller';
import { AdminBrandController } from './admin-brand.controller';
import { PermissionGuard } from '../auth/permissions';

const serviceMock = {
  findAllActive: jest.fn(),
  findAllAdmin: jest.fn(),
  findById: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  setActive: jest.fn(),
};

describe('BrandController (public)', () => {
  let controller: BrandController;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [BrandController],
      providers: [{ provide: BrandService, useValue: serviceMock }],
    })
      .overrideGuard(PermissionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<BrandController>(BrandController);
  });

  it('wraps the service brand list in a { data } envelope (TASK-806)', async () => {
    const brands = [{ id: 'b1', name: 'Spigen' }];
    serviceMock.findAllActive.mockResolvedValue(brands);

    const result = await controller.findAll({});

    expect(result).toEqual({ data: brands });
    expect(serviceMock.findAllActive).toHaveBeenCalledWith(undefined);
  });

  it('passes ?categoryId= through to the service (TASK-414)', async () => {
    serviceMock.findAllActive.mockResolvedValue([]);

    await controller.findAll({ categoryId: 'cat-1' });

    expect(serviceMock.findAllActive).toHaveBeenCalledWith('cat-1');
  });

  it('is NOT admin-guarded (public endpoint)', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, BrandController) ?? [];
    expect(guards).not.toContain(PermissionGuard);
  });
});

describe('AdminBrandController', () => {
  let controller: AdminBrandController;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminBrandController],
      providers: [{ provide: BrandService, useValue: serviceMock }],
    })
      .overrideGuard(PermissionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<AdminBrandController>(AdminBrandController);
  });

  it('is guarded by PermissionGuard at the controller level', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, AdminBrandController) ?? [];
    expect(guards).toContain(PermissionGuard);
  });

  it('builds the paginated { data, meta } envelope from the service page (TASK-806)', async () => {
    const brands = [{ id: 'b1', name: 'Spigen' }];
    const meta = { total: 1, page: 1, limit: 20, totalPages: 1 };
    serviceMock.findAllAdmin.mockResolvedValue({ items: brands, meta });

    const result = await controller.findAllAdmin({});

    expect(result).toEqual({ data: brands, meta });
  });

  it('wraps findById in a { data } envelope', async () => {
    const brand = { id: 'b1', name: 'Spigen' };
    serviceMock.findById.mockResolvedValue(brand);

    const result = await controller.findById('b1');

    expect(result).toEqual({ data: brand });
  });

  it('wraps create in a { data } envelope', async () => {
    const brand = { id: 'b1', name: 'Spigen' };
    serviceMock.create.mockResolvedValue(brand);

    const result = await controller.create({ name: 'Spigen' });

    expect(result).toEqual({ data: brand });
    expect(serviceMock.create).toHaveBeenCalledWith({ name: 'Spigen' });
  });

  it('wraps update in a { data } envelope', async () => {
    const brand = { id: 'b1', name: 'Spigen UA' };
    serviceMock.update.mockResolvedValue(brand);

    // TASK-2537: the token travels apart from the fields it guards.
    const result = await controller.update('b1', {
      name: 'Spigen UA',
      expectedUpdatedAt: '2026-01-01T00:00:00.000Z',
    });

    expect(result).toEqual({ data: brand });
    expect(serviceMock.update).toHaveBeenCalledWith(
      'b1',
      { name: 'Spigen UA' },
      '2026-01-01T00:00:00.000Z',
    );
  });

  it('toggles status and wraps it in a { data } envelope', async () => {
    const brand = { id: 'b1', isActive: false };
    serviceMock.setActive.mockResolvedValue(brand);

    const result = await controller.setStatus('b1', {
      isActive: false,
      expectedUpdatedAt: '2026-01-01T00:00:00.000Z',
    });

    expect(result).toEqual({ data: brand });
    // TASK-2673: the list row's version reaches the service.
    expect(serviceMock.setActive).toHaveBeenCalledWith('b1', false, '2026-01-01T00:00:00.000Z');
  });
});
