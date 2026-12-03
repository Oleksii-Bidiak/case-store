import { HttpException } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { AttributeType, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { CatalogImportRepository } from '../src/catalog-import/catalog-import.repository';
import { takeStock } from '../src/order/stock-counter';
import { PrismaService } from '../src/prisma';
import { ProductDeviceCompatRepository } from '../src/product/product-device-compat.repository';
import { ProductSpecRepository } from '../src/product/product-spec.repository';
import { ProductRepository } from '../src/product/product.repository';
import { ProductService } from '../src/product/product.service';
import { ProductGroupRepository } from '../src/product-group/product-group.repository';
import { ProductGroupService } from '../src/product-group/product-group.service';
import { SlugRedirectRepository } from '../src/slug-redirect';

/**
 * The product edit page from two admin tabs (TASK-2537) — the REAL service and
 * repositories against a REAL Postgres.
 *
 * The page saves four things, each with its own token: the main form
 * (`expectedUpdatedAt`), the specs and the device compatibility (a collection
 * `expectedVersion` each), and «apply to the whole group» (the group's compat
 * version). For each: both operators load, A saves, B saves what B loaded → 409
 * STALE_WRITE and A's data stays. And the trap the page itself could fall into: one
 * page saves the main form AND the sections from the same load — none of those
 * writes may move another section's token.
 *
 * Every other writer of the specs / compat lists (bulk colour, bulk compat, catalog
 * import) has no version to check, but must take the same advisory lock — or the
 * version check of the guarded writers serialises nothing.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('product admin writes — a stale save never overwrites a newer one (integration)', () => {
  let prisma: PrismaService;
  let products: ProductService;
  let groups: ProductGroupService;
  let productRepository: ProductRepository;
  let compatRepository: ProductDeviceCompatRepository;
  let importRepository: CatalogImportRepository;

  const tag = randomUUID().slice(0, 8);
  let categoryId: string;
  let definitionId: string;
  let colorDefinitionId: string;
  let deviceBrandId: string;
  let modelIds: string[];
  let groupId: string;
  let productId: string;
  let siblingId: string;

  /** Any method, any argument: resolves to nothing. Cache, search, purge, audit. */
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
        ProductRepository,
        ProductSpecRepository,
        ProductDeviceCompatRepository,
        ProductGroupRepository,
        CatalogImportRepository,
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    productRepository = moduleRef.get(ProductRepository);
    compatRepository = moduleRef.get(ProductDeviceCompatRepository);
    importRepository = moduleRef.get(CatalogImportRepository);
    groups = new ProductGroupService(moduleRef.get(ProductGroupRepository));

    const attributeDefinitions = {
      findEffectiveForCategory: () =>
        prisma.attributeDefinition.findMany({ where: { categoryId } }),
    };
    const devices = {
      findModelsByIds: (ids: string[]) => Promise.resolve(ids.map((id) => ({ id }))),
    };
    products = new ProductService(
      productRepository,
      inert(),
      moduleRef.get(ConfigService),
      inert(),
      inert(),
      inert(),
      compatRepository,
      devices as never,
      moduleRef.get(ProductSpecRepository),
      attributeDefinitions as never,
      inert(),
      inert(),
      inert(),
    );

    const category = await prisma.category.create({
      data: { name: `Stale ${tag}`, slug: `stale-${tag}` },
    });
    categoryId = category.id;
    definitionId = (
      await prisma.attributeDefinition.create({
        data: { categoryId, key: `material-${tag}`, label: 'Матеріал', type: AttributeType.TEXT },
      })
    ).id;
    colorDefinitionId = (
      await prisma.attributeDefinition.create({
        data: { categoryId, key: 'color', label: 'Колір', type: AttributeType.TEXT },
      })
    ).id;
    const brand = await prisma.deviceBrand.create({
      data: { name: `Brand ${tag}`, slug: `brand-${tag}` },
    });
    deviceBrandId = brand.id;
    modelIds = [];
    for (const n of [1, 2, 3]) {
      const model = await prisma.deviceModel.create({
        data: { deviceBrandId, name: `Model ${n} ${tag}`, slug: `model-${n}-${tag}` },
      });
      modelIds.push(model.id);
    }
  });

  beforeEach(async () => {
    await cleanProducts();
    const group = await prisma.productGroup.create({
      data: { name: `Group ${tag}`, axes: { create: [{ name: 'color', sortOrder: 0 }] } },
    });
    groupId = group.id;
    const make = (suffix: string) =>
      prisma.product.create({
        data: {
          name: `Case ${suffix}`,
          slug: `stale-${suffix}-${tag}`,
          price: new Prisma.Decimal(100),
          stock: 5,
          categoryId,
          groupId,
        },
      });
    productId = (await make('main')).id;
    siblingId = (await make('sibling')).id;
  });

  afterAll(async () => {
    await cleanProducts();
    await prisma.deviceModel.deleteMany({ where: { deviceBrandId } });
    await prisma.deviceBrand.deleteMany({ where: { id: deviceBrandId } });
    await prisma.category.deleteMany({ where: { id: categoryId } });
    await prisma.$disconnect();
  });

  async function cleanProducts(): Promise<void> {
    await prisma.product.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
    await prisma.productGroup.deleteMany({ where: { name: `Group ${tag}` } });
  }

  /** What the edit page reads before anyone types. */
  const load = () => products.findById(productId);

  function expectStale(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  const spec = (value: string) => [{ definitionId, value }];
  const storedSpecs = async () =>
    (await prisma.productAttributeValue.findMany({ where: { productId } })).map((r) => r.value);
  const storedCompat = async (id = productId) =>
    (await prisma.productDeviceCompat.findMany({ where: { productId: id } }))
      .map((r) => r.deviceModelId)
      .sort();

  // ─── The read hands out a token per section ──────────────────────────────────

  it('the admin read carries a token for each section the page saves separately', async () => {
    const page = await load();

    expect(page.updatedAt).toBeInstanceOf(Date);
    expect(page.specsVersion).toMatch(/^[a-f0-9]{64}$/);
    expect(page.deviceCompatVersion).toMatch(/^[a-f0-9]{64}$/);
    expect(page.groupDeviceCompatVersion).toMatch(/^[a-f0-9]{64}$/);
  });

  // ─── PUT /products/:id ───────────────────────────────────────────────────────

  describe('main form', () => {
    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s name stays', async () => {
      const { updatedAt } = await load();
      const version = new Date(updatedAt).toISOString();

      await products.update(productId, { name: 'From A', stock: 4 }, version);
      const caught = await products
        .update(productId, { name: 'From B', stock: 5 }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(row.name).toBe('From A');
      expect(row.stock).toBe(4);
    });

    it('lets a save from the current version through and moves the version on', async () => {
      const version = new Date((await load()).updatedAt).toISOString();

      const saved = await products.update(productId, { name: 'Renamed' }, version);

      expect(saved.name).toBe('Renamed');
      expect(new Date(saved.updatedAt).toISOString()).not.toBe(version);
    });

    it('refuses a save over a category or slug change too (the transactional path)', async () => {
      const version = new Date((await load()).updatedAt).toISOString();

      await products.update(productId, { name: 'From A', categoryId }, version);
      const caught = await products
        .update(productId, { name: 'From B', categoryId, slug: `renamed-${tag}` }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(row.name).toBe('From A');
      expect(row.slug).toBe(`stale-main-${tag}`);
    });

    it('answers 404 (not 409) for a product that is gone', async () => {
      const version = new Date((await load()).updatedAt).toISOString();
      await prisma.product.update({ where: { id: productId }, data: { deletedAt: new Date() } });

      const caught = await products
        .update(productId, { name: 'Late' }, version)
        .catch((e: unknown) => e);

      expect((caught as HttpException).getStatus()).toBe(404);
    });

    // TASK-2704: a sale is not an edit. It goes through the same helper checkout uses,
    // which leaves the edit version alone — so the operator's open form still saves.
    it('a sale between load and save does not refuse a save that leaves stock alone', async () => {
      const loaded = await load();
      const version = new Date(loaded.updatedAt).toISOString();
      await takeStock(prisma, productId, 1);
      const sold = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(sold.updatedAt.toISOString()).toBe(version);

      const saved = await products.update(productId, { name: 'Renamed after a sale' }, version);

      expect(saved.name).toBe('Renamed after a sale');
      const row = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(row.stock).toBe(4);
    });

    // The form's stock is guarded by the stock it loaded, so a save from before the sale
    // cannot put the sold unit back on sale.
    it('a stock edit from before a sale is refused — 409 STOCK_CHANGED with the current stock', async () => {
      const loaded = await load();
      const version = new Date(loaded.updatedAt).toISOString();
      await takeStock(prisma, productId, 1);

      const caught = await products
        .update(productId, { stock: 7, expectedStock: loaded.stock }, version)
        .catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(409);
      expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STOCK_CHANGED' });
      expect(caught).toMatchObject({ currentStock: 4 });
      const row = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(row.stock).toBe(4);
    });

    it('the retry with the stock the 409 named goes through', async () => {
      const loaded = await load();
      const version = new Date(loaded.updatedAt).toISOString();
      await takeStock(prisma, productId, 1);

      const saved = await products.update(productId, { stock: 7, expectedStock: 4 }, version);

      expect(saved.stock).toBe(7);
    });
  });

  // ─── PATCH /products/:id/activate | /deactivate (TASK-2673) ─────────────────

  describe('activate / deactivate from the list row', () => {
    const version = async () => new Date((await load()).updatedAt).toISOString();
    const stored = () => prisma.product.findUniqueOrThrow({ where: { id: productId } });
    /** A photo is the one readiness requirement the fixture lacks (TASK-2573). */
    const makeReady = () =>
      prisma.productImage.create({
        data: { productId, url: `https://cdn.example.com/${tag}.webp`, isPrimary: true },
      });

    it('refuses B’s activate over A’s deactivate — 409 STALE_WRITE, the product stays hidden', async () => {
      await makeReady();
      const loaded = await version();

      await products.deactivate(productId, loaded);
      const caught = await products.activate(productId, loaded).catch((e: unknown) => e);

      expectStale(caught);
      expect((await stored()).isActive).toBe(false);
    });

    it('refuses B’s deactivate over A’s activate — 409 STALE_WRITE, the product stays shown', async () => {
      await makeReady();
      await prisma.product.update({ where: { id: productId }, data: { isActive: false } });
      const loaded = await version();

      await products.activate(productId, loaded);
      const caught = await products.deactivate(productId, loaded).catch((e: unknown) => e);

      expectStale(caught);
      expect((await stored()).isActive).toBe(true);
    });

    it('lets a toggle from the current version through and moves the version on', async () => {
      await makeReady();
      const loaded = await version();

      const hidden = await products.deactivate(productId, loaded);
      expect(hidden.isActive).toBe(false);
      expect(new Date(hidden.updatedAt).toISOString()).not.toBe(loaded);

      const shown = await products.activate(productId, new Date(hidden.updatedAt).toISOString());
      expect(shown.isActive).toBe(true);
      expect(new Date(shown.updatedAt).toISOString()).toBe(
        new Date((await stored()).updatedAt).toISOString(),
      );
    });

    // TASK-2704: the list row was loaded before a sale; the sale is not an edit.
    it('a sale between load and toggle does not refuse the toggle', async () => {
      const loaded = await version();
      await takeStock(prisma, productId, 1);

      const hidden = await products.deactivate(productId, loaded);

      expect(hidden.isActive).toBe(false);
      expect((await stored()).stock).toBe(4);
    });

    it('shares the edit form’s version: a form save makes the row stale, a toggle makes the form stale', async () => {
      const loaded = await version();

      await products.update(productId, { name: 'From the form' }, loaded);
      expectStale(await products.deactivate(productId, loaded).catch((e: unknown) => e));
      expect((await stored()).isActive).toBe(true);

      const fresh = await version();
      await products.deactivate(productId, fresh);
      expectStale(
        await products.update(productId, { name: 'Stale form' }, fresh).catch((e: unknown) => e),
      );
      expect((await stored()).name).toBe('From the form');
    });

    it('a soft-deleted product is a 404, not a 409', async () => {
      const loaded = await version();
      await prisma.product.update({ where: { id: productId }, data: { deletedAt: new Date() } });

      const caught = await products.deactivate(productId, loaded).catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(404);
    });

    it('a product that is not ready answers 400 PRODUCT_NOT_READY even from a stale row — readiness is judged first', async () => {
      // Readiness is a fact of the stored product, not of the operator's copy: whatever
      // version the row carries, the answer is "not ready", so that answer comes first.
      await prisma.product.update({ where: { id: productId }, data: { isActive: false } });
      const loaded = await version();
      await products.update(productId, { name: 'Moved on' }, loaded);

      const caught = await products.activate(productId, loaded).catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(400);
      expect((caught as HttpException).getResponse()).toMatchObject({
        error: 'PRODUCT_NOT_READY',
      });
      expect((await stored()).isActive).toBe(false);
    });
  });

  // ─── PUT /products/:id/specs ─────────────────────────────────────────────────

  describe('specs', () => {
    it('refuses B’s specs over A’s — 409 STALE_WRITE, A’s values stay', async () => {
      const { specsVersion } = await load();

      await products.updateSpecs(productId, spec('силікон'), specsVersion!);
      const caught = await products
        .updateSpecs(productId, spec('шкіра'), specsVersion!)
        .catch((e: unknown) => e);

      expectStale(caught);
      expect(await storedSpecs()).toEqual(['силікон']);
    });

    it('answers the new version, so the same page can save the specs again', async () => {
      const { specsVersion } = await load();

      const first = await products.updateSpecs(productId, spec('силікон'), specsVersion!);
      const second = await products.updateSpecs(productId, spec('шкіра'), first.specsVersion!);

      expect(second.specsVersion).not.toBe(first.specsVersion);
      expect(await storedSpecs()).toEqual(['шкіра']);
      expect((await load()).specsVersion).toBe(second.specsVersion);
    });
  });

  // ─── PUT /products/:id/device-compat ─────────────────────────────────────────

  describe('device compatibility', () => {
    it('refuses B’s set over A’s — 409 STALE_WRITE, A’s set stays', async () => {
      const { deviceCompatVersion } = await load();

      await products.updateDeviceCompat(productId, [modelIds[0]], deviceCompatVersion!);
      const caught = await products
        .updateDeviceCompat(productId, [modelIds[1]], deviceCompatVersion!)
        .catch((e: unknown) => e);

      expectStale(caught);
      expect(await storedCompat()).toEqual([modelIds[0]]);
    });

    it('answers the new versions of the set and of the group', async () => {
      const { deviceCompatVersion } = await load();

      const saved = await products.updateDeviceCompat(
        productId,
        [modelIds[0]],
        deviceCompatVersion!,
      );
      const reread = await load();

      expect(saved.deviceCompatVersion).toBe(reread.deviceCompatVersion);
      expect(saved.groupDeviceCompatVersion).toBe(reread.groupDeviceCompatVersion);
    });
  });

  // ─── PUT /products/group/:groupId/device-compat ──────────────────────────────

  describe('apply compatibility to the whole group', () => {
    it('refuses an apply over a sibling changed since the page loaded', async () => {
      const { groupDeviceCompatVersion } = await load();
      // A colleague edits the sibling's own compat meanwhile.
      const sibling = await products.findById(siblingId);
      await products.updateDeviceCompat(siblingId, [modelIds[2]], sibling.deviceCompatVersion!);

      const caught = await products
        .updateGroupDeviceCompat(groupId, [modelIds[0]], groupDeviceCompatVersion!)
        .catch((e: unknown) => e);

      expectStale(caught);
      expect(await storedCompat(siblingId)).toEqual([modelIds[2]]);
      expect(await storedCompat()).toEqual([]);
    });

    it('refuses the second of two applies from pages loaded at the same time', async () => {
      const { groupDeviceCompatVersion } = await load();

      await products.updateGroupDeviceCompat(groupId, [modelIds[0]], groupDeviceCompatVersion!);
      const caught = await products
        .updateGroupDeviceCompat(groupId, [modelIds[1]], groupDeviceCompatVersion!)
        .catch((e: unknown) => e);

      expectStale(caught);
      expect(await storedCompat(siblingId)).toEqual([modelIds[0]]);
    });

    it('answers the new tokens, so the page can save its own set after applying', async () => {
      const page = await load();

      const applied = await products.updateGroupDeviceCompat(
        groupId,
        [modelIds[0], modelIds[1]],
        page.groupDeviceCompatVersion!,
      );
      await products.updateDeviceCompat(productId, [modelIds[1]], applied.deviceCompatVersion);

      expect(await storedCompat()).toEqual([modelIds[1]]);
      expect(applied.groupDeviceCompatVersion).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  // ─── The self-409 trap: one page, four saves, one load ───────────────────────

  describe('one page saving every section from the same load', () => {
    it('main form first, then specs and compat — all succeed', async () => {
      const page = await load();

      await products.update(
        productId,
        { name: 'Saved together', keywords: ['magsafe'], attributes: { color: 'red' } },
        new Date(page.updatedAt).toISOString(),
      );
      await products.updateSpecs(productId, spec('силікон'), page.specsVersion!);
      await products.updateDeviceCompat(productId, [modelIds[0]], page.deviceCompatVersion!);

      const row = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(row.name).toBe('Saved together');
      expect(await storedSpecs()).toEqual(['силікон']);
      expect(await storedCompat()).toEqual([modelIds[0]]);
    });

    it('specs and compat first, then the main form — all succeed', async () => {
      const page = await load();

      await products.updateSpecs(productId, spec('силікон'), page.specsVersion!);
      await products.updateDeviceCompat(productId, [modelIds[0]], page.deviceCompatVersion!);
      await products.update(
        productId,
        { name: 'Saved last' },
        new Date(page.updatedAt).toISOString(),
      );

      const row = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(row.name).toBe('Saved last');
    });
  });

  // ─── Writers with no version: the lock, not the check ────────────────────────

  describe('every other writer of the lists waits for the same lock', () => {
    /** Hold `key` in a transaction until `release()`; resolves once it is held. */
    async function holdLock(key: string): Promise<() => Promise<void>> {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let held!: () => void;
      const isHeld = new Promise<void>((resolve) => (held = resolve));
      const tx = prisma.$transaction(
        async (client) => {
          await client.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}::text, 0))`;
          held();
          await gate;
        },
        { timeout: 20_000 },
      );
      await isHeld;
      return async () => {
        release();
        await tx;
      };
    }

    /** True when `write` is still waiting after `ms`. */
    async function stillWaiting(write: Promise<unknown>, ms = 400): Promise<boolean> {
      const timer = new Promise<'waiting'>((resolve) => setTimeout(() => resolve('waiting'), ms));
      return (await Promise.race([write.then(() => 'done'), timer])) === 'waiting';
    }

    it.each([
      [
        'bulk compat replace',
        () => compatRepository.replaceCompat([productId], [modelIds[0]]),
        'product-compat',
      ],
      [
        'bulk compat add',
        () => compatRepository.addCompat([productId], [modelIds[0]]),
        'product-compat',
      ],
      [
        'bulk compat remove',
        () => compatRepository.removeCompat([productId], [modelIds[0]]),
        'product-compat',
      ],
      [
        'catalog import compat',
        () => importRepository.setDeviceCompat(productId, [modelIds[0]]),
        'product-compat',
      ],
      [
        'catalog import specs',
        () => importRepository.setSpecValues(productId, [{ definitionId, value: 'імпорт' }]),
        'product-specs',
      ],
      [
        'bulk colour',
        () =>
          productRepository.setColorMany(
            [productId],
            'синій',
            new Map([[productId, colorDefinitionId]]),
          ),
        'product-specs',
      ],
    ])('%s', async (_label, write, resource) => {
      const release = await holdLock(`${resource}:${productId}`);

      const pending = write();
      const waited = await stillWaiting(pending);
      await release();
      await pending;

      expect(waited).toBe(true);
    });

    it('a group apply waits for a writer of one position’s own set', async () => {
      const { groupDeviceCompatVersion } = await load();
      const release = await holdLock(`product-compat:${siblingId}`);

      const pending = products.updateGroupDeviceCompat(
        groupId,
        [modelIds[0]],
        groupDeviceCompatVersion!,
      );
      const waited = await stillWaiting(pending);
      await release();
      await pending;

      expect(waited).toBe(true);
    });
  });

  // ─── PATCH /product-groups/:id ───────────────────────────────────────────────

  describe('product group', () => {
    it('exposes updatedAt on the detail', async () => {
      const group = await groups.findById(groupId);

      expect(group.updatedAt).toBeInstanceOf(Date);
    });

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s name and axes stay', async () => {
      const version = (await groups.findById(groupId)).updatedAt.toISOString();

      await groups.update(groupId, {
        name: 'From A',
        axes: [{ name: 'color' }, { name: 'pack' }],
        expectedUpdatedAt: version,
      });
      const caught = await groups
        .update(groupId, { name: 'From B', axes: [{ name: 'size' }], expectedUpdatedAt: version })
        .catch((e: unknown) => e);

      expectStale(caught);
      const stored = await groups.findById(groupId);
      expect(stored.name).toBe('From A');
      expect(stored.axes.map((a) => a.name)).toEqual(['color', 'pack']);
    });

    it('an axes-only save moves the version on', async () => {
      const version = (await groups.findById(groupId)).updatedAt.toISOString();

      const saved = await groups.update(groupId, {
        axes: [{ name: 'pack' }],
        expectedUpdatedAt: version,
      });

      expect(saved.updatedAt.toISOString()).not.toBe(version);
    });

    it('answers 404 (not 409) for a group that is gone', async () => {
      const version = (await groups.findById(groupId)).updatedAt.toISOString();
      await prisma.product.updateMany({ where: { groupId }, data: { groupId: null } });
      await prisma.productGroup.delete({ where: { id: groupId } });

      const caught = await groups
        .update(groupId, { name: 'Late', expectedUpdatedAt: version })
        .catch((e: unknown) => e);

      expect((caught as HttpException).getStatus()).toBe(404);
    });
  });
});
