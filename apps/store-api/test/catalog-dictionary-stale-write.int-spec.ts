import { HttpException } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { AttributeType, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AddonServiceRepository } from '../src/addon-service/addon-service.repository';
import { AddonServiceService } from '../src/addon-service/addon-service.service';
import { AttributeDefinitionRepository } from '../src/attribute-definition/attribute-definition.repository';
import { AttributeDefinitionService } from '../src/attribute-definition/attribute-definition.service';
import { BrandRepository } from '../src/brand/brand.repository';
import { BrandService } from '../src/brand/brand.service';
import { CatalogImportRepository } from '../src/catalog-import/catalog-import.repository';
import { CategoryRepository } from '../src/category/category.repository';
import { DeviceRepository } from '../src/device/device.repository';
import { DeviceService } from '../src/device/device.service';
import { PrismaService } from '../src/prisma';
import { SlugRedirectRepository } from '../src/slug-redirect';

/**
 * The catalog dictionaries from two admin tabs (TASK-2537) — the REAL services and
 * repositories against a REAL Postgres: brands, characteristic templates, device brands,
 * device models and add-on services. For each edit form: both operators load, A saves,
 * B saves what B loaded → 409 STALE_WRITE and A's data stays.
 *
 * Writers that touch these rows without changing anything the form shows (the catalog
 * import's find-or-create) must not move the token, or a form is refused for nothing.
 * A writer that DOES change a form field (a product spec save widening a SELECT's
 * options) must move it, or the stale form would drop that option again.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('catalog dictionary admin writes — a stale save never overwrites a newer one (integration)', () => {
  let prisma: PrismaService;
  let brands: BrandService;
  let definitions: AttributeDefinitionService;
  let definitionRepository: AttributeDefinitionRepository;
  let devices: DeviceService;
  let addons: AddonServiceService;
  let importRepository: CatalogImportRepository;

  const tag = randomUUID().slice(0, 8);
  let categoryId: string;
  let brandId: string;
  let definitionId: string;
  let deviceBrandId: string;
  let deviceModelId: string;
  let addonServiceId: string;

  /** Any method, any argument: resolves to nothing. Cache, revalidation, logger. */
  const inert = (): never =>
    new Proxy({}, { get: () => () => Promise.resolve(undefined) }) as never;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [
        PrismaService,
        SlugRedirectRepository,
        CategoryRepository,
        BrandRepository,
        AttributeDefinitionRepository,
        DeviceRepository,
        AddonServiceRepository,
        CatalogImportRepository,
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    importRepository = moduleRef.get(CatalogImportRepository);
    definitionRepository = moduleRef.get(AttributeDefinitionRepository);
    const categoryRepository = moduleRef.get(CategoryRepository);
    const config = moduleRef.get(ConfigService);
    brands = new BrandService(moduleRef.get(BrandRepository), categoryRepository, inert(), config);
    definitions = new AttributeDefinitionService(
      definitionRepository,
      categoryRepository,
      inert(),
      inert(),
      config,
    );
    devices = new DeviceService(moduleRef.get(DeviceRepository), inert(), inert());
    addons = new AddonServiceService(
      moduleRef.get(AddonServiceRepository),
      inert(),
      categoryRepository,
      inert(),
      inert(),
    );

    categoryId = (
      await prisma.category.create({ data: { name: `Dict ${tag}`, slug: `dict-${tag}` } })
    ).id;
  });

  beforeEach(async () => {
    await clean();
    brandId = (
      await prisma.brand.create({ data: { name: `Spigen ${tag}`, slug: `spigen-${tag}` } })
    ).id;
    definitionId = (
      await prisma.attributeDefinition.create({
        data: {
          categoryId,
          key: `material-${tag}`,
          label: 'Матеріал',
          type: AttributeType.SELECT,
          options: ['Силікон'],
        },
      })
    ).id;
    deviceBrandId = (
      await prisma.deviceBrand.create({ data: { name: `Apple ${tag}`, slug: `apple-${tag}` } })
    ).id;
    deviceModelId = (
      await prisma.deviceModel.create({
        data: { deviceBrandId, name: `iPhone ${tag}`, slug: `iphone-${tag}`, isActive: true },
      })
    ).id;
    addonServiceId = (
      await prisma.addonService.create({
        data: { name: `Glass ${tag}`, price: new Prisma.Decimal(100) },
      })
    ).id;
  });

  afterAll(async () => {
    await clean();
    await prisma.category.deleteMany({ where: { id: categoryId } });
    await prisma.$disconnect();
  });

  async function clean(): Promise<void> {
    await prisma.slugRedirect.deleteMany({ where: { oldSlug: { endsWith: `-${tag}` } } });
    await prisma.brand.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
    await prisma.attributeDefinition.deleteMany({ where: { categoryId } });
    await prisma.deviceModel.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
    await prisma.deviceBrand.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
    await prisma.addonService.deleteMany({ where: { name: { endsWith: ` ${tag}` } } });
  }

  const iso = (value: Date | string): string => new Date(value).toISOString();

  function expectStale(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  // ─── PATCH /admin/brands/:id ──────────────────────────────────────────────────

  describe('brand', () => {
    const load = async () => iso((await brands.findById(brandId)).updatedAt);

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s name stays', async () => {
      const version = await load();

      await brands.update(brandId, { name: `From A ${tag}` }, version);
      const caught = await brands
        .update(brandId, { logo: 'http://localhost:3001/uploads/content/b.webp' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.brand.findUniqueOrThrow({ where: { id: brandId } });
      expect(row.name).toBe(`From A ${tag}`);
      expect(row.logo).toBeNull();
    });

    it('lets a save from the current version through and moves the version on', async () => {
      const version = await load();

      const saved = await brands.update(brandId, { name: `Renamed ${tag}` }, version);

      expect(saved.name).toBe(`Renamed ${tag}`);
      expect(iso(saved.updatedAt)).not.toBe(version);
    });

    it('a catalog import that only finds the brand does not refuse the save', async () => {
      const version = await load();
      await importRepository.ensureBrands([{ name: 'Imported', slug: `spigen-${tag}` }]);

      await expect(brands.update(brandId, { name: `After ${tag}` }, version)).resolves.toBeTruthy();
    });
  });

  // ─── PATCH /attribute-definitions/:id ─────────────────────────────────────────

  describe('characteristic template', () => {
    const load = async () =>
      iso(
        (await prisma.attributeDefinition.findUniqueOrThrow({ where: { id: definitionId } }))
          .updatedAt,
      );

    it('the admin read carries updatedAt', async () => {
      const [read] = await definitions.findByCategory(categoryId);
      expect(read.updatedAt).toBeInstanceOf(Date);
    });

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s label stays', async () => {
      const version = await load();

      await definitions.update(definitionId, { label: 'From A' }, version);
      const caught = await definitions
        .update(definitionId, { unit: 'mm' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.attributeDefinition.findUniqueOrThrow({
        where: { id: definitionId },
      });
      expect(row.label).toBe('From A');
      expect(row.unit).toBeNull();
    });

    it('lets a save from the current version through and moves the version on', async () => {
      const version = await load();

      const saved = await definitions.update(definitionId, { label: 'Renamed' }, version);

      expect(saved.label).toBe('Renamed');
      expect(iso(saved.updatedAt)).not.toBe(version);
    });

    it('an option added by a product spec save meanwhile is a change: the stale options are refused', async () => {
      // `options` is a field of this form. If widening it did not move the version, the
      // stale form would save its old list and drop the value a product now holds.
      const version = await load();
      await definitionRepository.addOptions(definitionId, ['Шкіра']);

      const caught = await definitions
        .update(definitionId, { options: ['Силікон'] }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.attributeDefinition.findUniqueOrThrow({
        where: { id: definitionId },
      });
      expect(row.options).toEqual(['Силікон', 'Шкіра']);
    });

    it('a catalog import that only finds the template does not refuse the save', async () => {
      const version = await load();
      await importRepository.ensureAttributeDefinitions(categoryId, [
        { key: `material-${tag}`, label: 'Imported' },
      ]);

      await expect(
        definitions.update(definitionId, { label: 'After' }, version),
      ).resolves.toBeTruthy();
    });
  });

  // ─── PUT /admin/devices/brands/:id ────────────────────────────────────────────

  describe('device brand', () => {
    const load = async () => iso((await devices.findBrandById(deviceBrandId)).updatedAt);

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s name stays', async () => {
      const version = await load();

      await devices.updateBrand(deviceBrandId, { name: `From A ${tag}` }, version);
      const caught = await devices
        .updateBrand(deviceBrandId, { slug: `moved-${tag}` }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.deviceBrand.findUniqueOrThrow({ where: { id: deviceBrandId } });
      expect(row.name).toBe(`From A ${tag}`);
      expect(row.slug).toBe(`apple-${tag}`);
    });

    it('lets a save from the current version through and moves the version on', async () => {
      const version = await load();

      const saved = await devices.updateBrand(deviceBrandId, { name: `Renamed ${tag}` }, version);

      expect(saved.name).toBe(`Renamed ${tag}`);
      expect(iso(saved.updatedAt)).not.toBe(version);
    });

    it('a catalog import that only finds the device brand does not refuse the save', async () => {
      const version = await load();
      await importRepository.ensureDeviceBrands([{ name: 'Imported', slug: `apple-${tag}` }]);

      await expect(
        devices.updateBrand(deviceBrandId, { name: `After ${tag}` }, version),
      ).resolves.toBeTruthy();
    });
  });

  // ─── PUT /admin/devices/models/:id ────────────────────────────────────────────

  describe('device model', () => {
    const load = async () => iso((await devices.findModelById(deviceModelId)).updatedAt);

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s copy stays', async () => {
      const version = await load();

      await devices.updateModel(deviceModelId, { metaTitle: 'From A' }, version);
      const caught = await devices
        .updateModel(deviceModelId, { description: 'From B' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.deviceModel.findUniqueOrThrow({ where: { id: deviceModelId } });
      expect(row.metaTitle).toBe('From A');
      expect(row.description).toBeNull();
    });

    it('refuses a stale rename too — no redirect is recorded', async () => {
      const version = await load();

      await devices.updateModel(deviceModelId, { name: `From A ${tag}` }, version);
      const caught = await devices
        .updateModel(deviceModelId, { slug: `renamed-${tag}` }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.deviceModel.findUniqueOrThrow({ where: { id: deviceModelId } });
      expect(row.slug).toBe(`iphone-${tag}`);
      expect(await prisma.slugRedirect.count({ where: { oldSlug: `iphone-${tag}` } })).toBe(0);
    });

    it('lets a save from the current version through and moves the version on', async () => {
      const version = await load();

      const saved = await devices.updateModel(deviceModelId, { series: 'iPhone 15' }, version);

      expect(saved.series).toBe('iPhone 15');
      expect(iso(saved.updatedAt)).not.toBe(version);
    });

    it('a catalog import that only finds the model does not refuse the save', async () => {
      const version = await load();
      await importRepository.ensureDeviceModels([
        { name: 'Imported', slug: `iphone-${tag}`, deviceBrandId },
      ]);

      await expect(
        devices.updateModel(deviceModelId, { series: 'After' }, version),
      ).resolves.toBeTruthy();
    });
  });

  // ─── PATCH /admin/addon-services/:id ──────────────────────────────────────────

  describe('add-on service', () => {
    const load = async () => iso((await addons.findById(addonServiceId)).updatedAt);

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s price stays', async () => {
      const version = await load();

      await addons.update(addonServiceId, { price: 150 }, version);
      const caught = await addons
        .update(addonServiceId, { name: `From B ${tag}` }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.addonService.findUniqueOrThrow({ where: { id: addonServiceId } });
      expect(row.price.toString()).toBe('150');
      expect(row.name).toBe(`Glass ${tag}`);
    });

    it('lets a save from the current version through and moves the version on', async () => {
      const version = await load();

      const saved = await addons.update(addonServiceId, { name: `Renamed ${tag}` }, version);

      expect(saved.name).toBe(`Renamed ${tag}`);
      expect(iso(saved.updatedAt)).not.toBe(version);
    });
  });

  function expectNotFound(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(404);
  }

  // ─── PATCH /admin/brands/:id/status (TASK-2673) ───────────────────────────────

  describe('brand status toggle from the list row', () => {
    const load = async () => iso((await brands.findById(brandId)).updatedAt);

    it('refuses B’s activate over A’s deactivate — 409 STALE_WRITE, the brand stays hidden', async () => {
      const version = await load();

      await brands.setActive(brandId, false, version);
      const caught = await brands.setActive(brandId, true, version).catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.brand.findUniqueOrThrow({ where: { id: brandId } });
      expect(row.isActive).toBe(false);
    });

    it('lets a toggle from the current version through and moves the version on', async () => {
      const version = await load();

      const hidden = await brands.setActive(brandId, false, version);
      expect(hidden.isActive).toBe(false);
      expect(iso(hidden.updatedAt)).not.toBe(version);

      const shown = await brands.setActive(brandId, true, iso(hidden.updatedAt));
      expect(shown.isActive).toBe(true);
      const row = await prisma.brand.findUniqueOrThrow({ where: { id: brandId } });
      expect(iso(shown.updatedAt)).toBe(iso(row.updatedAt));
    });

    it('a brand deleted meanwhile is a 404, not a 409', async () => {
      const version = await load();
      await prisma.brand.delete({ where: { id: brandId } });

      expectNotFound(await brands.setActive(brandId, false, version).catch((e: unknown) => e));
    });
  });

  // ─── PATCH /admin/addon-services/:id/status (TASK-2673) ───────────────────────

  describe('add-on service status toggle from the list row', () => {
    const load = async () => iso((await addons.findById(addonServiceId)).updatedAt);

    it('refuses B’s activate over A’s deactivate — 409 STALE_WRITE, the service stays off', async () => {
      const version = await load();

      await addons.setActive(addonServiceId, false, version);
      const caught = await addons.setActive(addonServiceId, true, version).catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.addonService.findUniqueOrThrow({ where: { id: addonServiceId } });
      expect(row.isActive).toBe(false);
    });

    it('lets a toggle from the current version through and moves the version on', async () => {
      const version = await load();

      const off = await addons.setActive(addonServiceId, false, version);
      expect(off.isActive).toBe(false);
      expect(iso(off.updatedAt)).not.toBe(version);

      const on = await addons.setActive(addonServiceId, true, iso(off.updatedAt));
      expect(on.isActive).toBe(true);
      const row = await prisma.addonService.findUniqueOrThrow({ where: { id: addonServiceId } });
      expect(iso(on.updatedAt)).toBe(iso(row.updatedAt));
    });

    it('a service deleted meanwhile is a 404, not a 409', async () => {
      const version = await load();
      await prisma.addonService.delete({ where: { id: addonServiceId } });

      expectNotFound(
        await addons.setActive(addonServiceId, false, version).catch((e: unknown) => e),
      );
    });
  });

  // ─── PATCH /admin/devices/brands/:id/activate | /deactivate (TASK-2673) ───────

  describe('device brand activate / deactivate from the list row', () => {
    const load = async () => iso((await devices.findBrandById(deviceBrandId)).updatedAt);

    it('refuses B’s activate over A’s deactivate — 409 STALE_WRITE, the brand stays hidden', async () => {
      const version = await load();

      await devices.setBrandActive(deviceBrandId, false, version);
      const caught = await devices
        .setBrandActive(deviceBrandId, true, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.deviceBrand.findUniqueOrThrow({ where: { id: deviceBrandId } });
      expect(row.isActive).toBe(false);
    });

    it('refuses B’s deactivate over A’s activate — 409 STALE_WRITE, the brand stays shown', async () => {
      await prisma.deviceBrand.update({ where: { id: deviceBrandId }, data: { isActive: false } });
      const version = await load();

      await devices.setBrandActive(deviceBrandId, true, version);
      const caught = await devices
        .setBrandActive(deviceBrandId, false, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.deviceBrand.findUniqueOrThrow({ where: { id: deviceBrandId } });
      expect(row.isActive).toBe(true);
    });

    it('lets a toggle from the current version through and moves the version on', async () => {
      const version = await load();

      const hidden = await devices.setBrandActive(deviceBrandId, false, version);
      expect(hidden.isActive).toBe(false);
      expect(iso(hidden.updatedAt)).not.toBe(version);

      const shown = await devices.setBrandActive(deviceBrandId, true, iso(hidden.updatedAt));
      expect(shown.isActive).toBe(true);
      const row = await prisma.deviceBrand.findUniqueOrThrow({ where: { id: deviceBrandId } });
      expect(iso(shown.updatedAt)).toBe(iso(row.updatedAt));
    });

    it('a device brand deleted meanwhile is a 404, not a 409', async () => {
      const version = await load();
      await prisma.deviceModel.deleteMany({ where: { deviceBrandId } });
      await prisma.deviceBrand.delete({ where: { id: deviceBrandId } });

      expectNotFound(
        await devices.setBrandActive(deviceBrandId, false, version).catch((e: unknown) => e),
      );
    });
  });

  // ─── PATCH /admin/devices/models/:id/activate | /deactivate (TASK-2673) ───────

  describe('device model activate / deactivate from the list row', () => {
    const load = async () => iso((await devices.findModelById(deviceModelId)).updatedAt);

    it('refuses B’s activate over A’s deactivate — 409 STALE_WRITE, the model stays hidden', async () => {
      const version = await load();

      await devices.setModelActive(deviceModelId, false, version);
      const caught = await devices
        .setModelActive(deviceModelId, true, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.deviceModel.findUniqueOrThrow({ where: { id: deviceModelId } });
      expect(row.isActive).toBe(false);
    });

    it('refuses B’s deactivate over A’s activate — 409 STALE_WRITE, the model stays shown', async () => {
      await prisma.deviceModel.update({ where: { id: deviceModelId }, data: { isActive: false } });
      const version = await load();

      await devices.setModelActive(deviceModelId, true, version);
      const caught = await devices
        .setModelActive(deviceModelId, false, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.deviceModel.findUniqueOrThrow({ where: { id: deviceModelId } });
      expect(row.isActive).toBe(true);
    });

    it('lets a toggle from the current version through and moves the version on', async () => {
      const version = await load();

      const hidden = await devices.setModelActive(deviceModelId, false, version);
      expect(hidden.isActive).toBe(false);
      expect(hidden.brandName).toBe(`Apple ${tag}`);
      expect(iso(hidden.updatedAt)).not.toBe(version);

      const shown = await devices.setModelActive(deviceModelId, true, iso(hidden.updatedAt));
      expect(shown.isActive).toBe(true);
      const row = await prisma.deviceModel.findUniqueOrThrow({ where: { id: deviceModelId } });
      expect(iso(shown.updatedAt)).toBe(iso(row.updatedAt));
    });

    it('a device model deleted meanwhile is a 404, not a 409', async () => {
      const version = await load();
      await prisma.deviceModel.delete({ where: { id: deviceModelId } });

      expectNotFound(
        await devices.setModelActive(deviceModelId, false, version).catch((e: unknown) => e),
      );
    });
  });
});
