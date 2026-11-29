import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { AddonServiceRepository } from '../src/addon-service/addon-service.repository';
import { AddonServiceService } from '../src/addon-service/addon-service.service';
import { CatalogImportRepository } from '../src/catalog-import/catalog-import.repository';
import { CategoryRepository } from '../src/category/category.repository';
import { CategoryService } from '../src/category/category.service';
import { PrismaService } from '../src/prisma';
import { SlugRedirectRepository } from '../src/slug-redirect';

/**
 * The category edit page from two admin tabs (TASK-2537) — the REAL services and
 * repositories against a REAL Postgres.
 *
 * The page saves two things on one «Зберегти», each with its own token: the category
 * form (`expectedUpdatedAt`) and the category's own add-on template (a collection
 * `expectedVersion`). For each: both operators load, A saves, B saves what B loaded →
 * 409 STALE_WRITE and A's data stays. And the trap the page itself could fall into: it
 * saves the form AND the template from the same load — neither write may move the
 * other's token.
 *
 * Writers that touch the row without changing anything the form shows (the branch
 * visibility recompute, the catalog import's find-or-create) must not move the token
 * either, or the page refuses a save nobody conflicted with.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('category admin writes — a stale save never overwrites a newer one (integration)', () => {
  let prisma: PrismaService;
  let categories: CategoryService;
  let addons: AddonServiceService;
  let importRepository: CatalogImportRepository;

  const tag = randomUUID().slice(0, 8);
  let parentId: string;
  let categoryId: string;
  const serviceIds: string[] = [];

  /** Any method, any argument: resolves to nothing. Cache, indexer, logger, purge. */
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
        AddonServiceRepository,
        CatalogImportRepository,
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    importRepository = moduleRef.get(CatalogImportRepository);
    const categoryRepository = moduleRef.get(CategoryRepository);
    categories = new CategoryService(
      categoryRepository,
      inert(),
      inert(),
      inert(),
      inert(),
      inert(),
    );
    addons = new AddonServiceService(
      moduleRef.get(AddonServiceRepository),
      inert(),
      categoryRepository,
      inert(),
      inert(),
    );

    for (const n of [1, 2, 3]) {
      const service = await prisma.addonService.create({
        data: { name: `Addon ${n} ${tag}`, price: new Prisma.Decimal(50) },
      });
      serviceIds.push(service.id);
    }
  });

  beforeEach(async () => {
    await cleanCategories();
    parentId = (
      await prisma.category.create({ data: { name: `Parent ${tag}`, slug: `parent-${tag}` } })
    ).id;
    categoryId = (
      await prisma.category.create({
        data: { name: `Cases ${tag}`, slug: `cases-${tag}`, parentId, description: 'Loaded' },
      })
    ).id;
  });

  afterAll(async () => {
    await cleanCategories();
    await prisma.addonService.deleteMany({ where: { id: { in: serviceIds } } });
    await prisma.$disconnect();
  });

  async function cleanCategories(): Promise<void> {
    await prisma.slugRedirect.deleteMany({ where: { oldSlug: { endsWith: `-${tag}` } } });
    await prisma.category.deleteMany({
      where: { slug: { endsWith: `-${tag}` }, parentId: { not: null } },
    });
    await prisma.category.deleteMany({ where: { slug: { endsWith: `-${tag}` } } });
  }

  /** What the edit page reads before anyone types: the category and its own template. */
  const loadCategory = async () =>
    new Date((await categories.findById(categoryId)).updatedAt).toISOString();
  const loadTemplate = async () => (await addons.findCategoryTemplate(categoryId)).templateVersion;
  /** What a list row of the admin tree carries for the category `id`. */
  const loadVersionOf = async (id: string) =>
    new Date((await categories.findById(id)).updatedAt).toISOString();

  function expectStale(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  const storedTemplate = async () =>
    (await prisma.categoryAddonTemplate.findMany({ where: { categoryId } }))
      .map((row) => row.addonServiceId)
      .sort();

  // ─── PUT /admin/categories/:id ────────────────────────────────────────────────

  describe('category form', () => {
    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s data stays', async () => {
      const version = await loadCategory();

      await categories.update(categoryId, { name: `From A ${tag}` }, version);
      const caught = await categories
        .update(categoryId, { description: 'From B' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.category.findUniqueOrThrow({ where: { id: categoryId } });
      expect(row.name).toBe(`From A ${tag}`);
      expect(row.description).toBe('Loaded');
    });

    it('lets a save from the current version through and moves the version on', async () => {
      const version = await loadCategory();

      const saved = await categories.update(categoryId, { name: `Renamed ${tag}` }, version);

      expect(saved.name).toBe(`Renamed ${tag}`);
      expect(new Date(saved.updatedAt).toISOString()).not.toBe(version);
    });

    it('refuses a stale save on the transactional path too (status, slug, parent) — nothing written', async () => {
      const version = await loadCategory();

      await categories.update(categoryId, { name: `From A ${tag}` }, version);
      const caught = await categories
        .update(
          categoryId,
          { isActive: false, slug: `moved-${tag}`, parentId: null, name: `From B ${tag}` },
          version,
        )
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.category.findUniqueOrThrow({ where: { id: categoryId } });
      expect(row).toMatchObject({
        name: `From A ${tag}`,
        slug: `cases-${tag}`,
        parentId,
        isActive: true,
      });
      expect(await prisma.slugRedirect.count({ where: { oldSlug: `cases-${tag}` } })).toBe(0);
    });

    it('answers 404 (not 409) for a category that is gone', async () => {
      const version = await loadCategory();
      await prisma.category.update({ where: { id: categoryId }, data: { deletedAt: new Date() } });

      const caught = await categories
        .update(categoryId, { name: 'Late' }, version)
        .catch((e: unknown) => e);

      expect((caught as HttpException).getStatus()).toBe(404);
    });

    it('a parent deactivated meanwhile does not refuse the child’s save (derived flag only)', async () => {
      const version = await loadCategory();
      await categories.deactivate(parentId, await loadVersionOf(parentId));

      const saved = await categories.update(categoryId, { name: `After ${tag}` }, version);

      expect(saved.name).toBe(`After ${tag}`);
    });

    it('a catalog import that only finds the category does not refuse the save', async () => {
      const version = await loadCategory();
      await importRepository.ensureCategories([{ name: 'Imported', slug: `cases-${tag}` }]);

      const saved = await categories.update(categoryId, { name: `After ${tag}` }, version);

      expect(saved.name).toBe(`After ${tag}`);
    });
  });

  // ─── PATCH /admin/categories/:id/activate | /deactivate (TASK-2673) ─────────

  describe('activate / deactivate from the list row', () => {
    const stored = () => prisma.category.findUniqueOrThrow({ where: { id: categoryId } });

    it('refuses B’s activate over A’s deactivate — 409 STALE_WRITE, the category stays off', async () => {
      const version = await loadCategory();

      await categories.deactivate(categoryId, version);
      const caught = await categories.activate(categoryId, version).catch((e: unknown) => e);

      expectStale(caught);
      expect((await stored()).isActive).toBe(false);
    });

    it('refuses B’s deactivate over A’s activate — 409 STALE_WRITE, the category stays on', async () => {
      await prisma.category.update({ where: { id: categoryId }, data: { isActive: false } });
      const version = await loadCategory();

      await categories.activate(categoryId, version);
      const caught = await categories.deactivate(categoryId, version).catch((e: unknown) => e);

      expectStale(caught);
      const row = await stored();
      expect(row.isActive).toBe(true);
      expect(row.ancestorsActive).toBe(true);
    });

    it('a stale deactivate leaves the branch visibility alone too — nothing written', async () => {
      const childId = (
        await prisma.category.create({
          data: { name: `Leaf ${tag}`, slug: `leaf-${tag}`, parentId: categoryId },
        })
      ).id;
      const version = await loadCategory();
      await categories.update(categoryId, { name: `From A ${tag}` }, version);

      expectStale(await categories.deactivate(categoryId, version).catch((e: unknown) => e));

      const child = await prisma.category.findUniqueOrThrow({ where: { id: childId } });
      expect(child.ancestorsActive).toBe(true);
    });

    it('lets a toggle from the current version through and moves the version on', async () => {
      const version = await loadCategory();

      const off = await categories.deactivate(categoryId, version);
      expect(off.isActive).toBe(false);
      expect(new Date(off.updatedAt).toISOString()).not.toBe(version);

      const on = await categories.activate(categoryId, new Date(off.updatedAt).toISOString());
      expect(on.isActive).toBe(true);
      expect(new Date(on.updatedAt).toISOString()).toBe(
        new Date((await stored()).updatedAt).toISOString(),
      );
    });

    it('a category deleted meanwhile is a 404, not a 409', async () => {
      const version = await loadCategory();
      await prisma.category.update({ where: { id: categoryId }, data: { deletedAt: new Date() } });

      const caught = await categories.deactivate(categoryId, version).catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(HttpException);
      expect((caught as HttpException).getStatus()).toBe(404);
    });

    it('toggling a child does not make its parent or a sibling stale', async () => {
      // The tree page lists every row with its own version. A child's toggle recomputes
      // the derived branch visibility of the whole tree; if that recompute moved
      // `updatedAt`, every other row of the open tree would answer 409 for nothing.
      const siblingId = (
        await prisma.category.create({
          data: { name: `Sibling ${tag}`, slug: `sibling-${tag}`, parentId },
        })
      ).id;
      const parentVersion = await loadVersionOf(parentId);
      const siblingVersion = await loadVersionOf(siblingId);

      await categories.deactivate(categoryId, await loadCategory());

      expect(await loadVersionOf(parentId)).toBe(parentVersion);
      expect(await loadVersionOf(siblingId)).toBe(siblingVersion);
      await expect(categories.deactivate(siblingId, siblingVersion)).resolves.toBeTruthy();
      await expect(categories.deactivate(parentId, parentVersion)).resolves.toBeTruthy();
    });

    it('deactivating the parent does not make the child stale (its branch flag is derived)', async () => {
      const childVersion = await loadCategory();

      await categories.deactivate(parentId, await loadVersionOf(parentId));

      const child = await stored();
      expect(child.ancestorsActive).toBe(false);
      expect(new Date(child.updatedAt).toISOString()).toBe(childVersion);
      await expect(categories.deactivate(categoryId, childVersion)).resolves.toBeTruthy();
    });
  });

  // ─── PATCH /admin/addon-services/templates/category/:categoryId ──────────────

  describe('own add-on template', () => {
    it('the read hands out a version, and the save echoes the next one', async () => {
      const version = await loadTemplate();
      expect(version).toMatch(/^[a-f0-9]{64}$/);

      const saved = await addons.setCategoryTemplate(categoryId, {
        addonServiceIds: [serviceIds[0]],
        expectedVersion: version,
      });

      expect(saved.addonServiceIds).toEqual([serviceIds[0]]);
      expect(saved.templateVersion).toMatch(/^[a-f0-9]{64}$/);
      expect(saved.templateVersion).not.toBe(version);
      expect(saved.templateVersion).toBe(await loadTemplate());
    });

    it('refuses B’s save over A’s — 409 STALE_WRITE, A’s set stays', async () => {
      const version = await loadTemplate();

      await addons.setCategoryTemplate(categoryId, {
        addonServiceIds: [serviceIds[0], serviceIds[1]],
        expectedVersion: version,
      });
      const caught = await addons
        .setCategoryTemplate(categoryId, {
          addonServiceIds: [serviceIds[2]],
          expectedVersion: version,
        })
        .catch((e: unknown) => e);

      expectStale(caught);
      expect(await storedTemplate()).toEqual([serviceIds[0], serviceIds[1]].sort());
    });

    it('two concurrent saves from one version: exactly one wins', async () => {
      const version = await loadTemplate();

      const results = await Promise.allSettled([
        addons.setCategoryTemplate(categoryId, {
          addonServiceIds: [serviceIds[0]],
          expectedVersion: version,
        }),
        addons.setCategoryTemplate(categoryId, {
          addonServiceIds: [serviceIds[1]],
          expectedVersion: version,
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expectStale((rejected[0] as PromiseRejectedResult).reason);
    });
  });

  // ─── One page, one load, two saves ────────────────────────────────────────────

  describe('the edit page never refuses itself', () => {
    it('form first, then template — both from the same load go through', async () => {
      const categoryVersion = await loadCategory();
      const templateVersion = await loadTemplate();

      await categories.update(categoryId, { name: `Both ${tag}` }, categoryVersion);
      await addons.setCategoryTemplate(categoryId, {
        addonServiceIds: [serviceIds[0]],
        expectedVersion: templateVersion,
      });

      expect(await storedTemplate()).toEqual([serviceIds[0]]);
    });

    it('template first, then form — both from the same load go through', async () => {
      const categoryVersion = await loadCategory();
      const templateVersion = await loadTemplate();

      await addons.setCategoryTemplate(categoryId, {
        addonServiceIds: [serviceIds[1]],
        expectedVersion: templateVersion,
      });
      const saved = await categories.update(categoryId, { name: `Both ${tag}` }, categoryVersion);

      expect(saved.name).toBe(`Both ${tag}`);
    });
  });
});
