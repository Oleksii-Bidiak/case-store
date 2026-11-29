import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AttributeDefinition, AttributeType } from '@prisma/client';
import {
  ProductRepository,
  ProductGroupNotFoundError,
  ProductsNotFoundError,
  CreateProductInput,
  UpdateProductInput,
  FindAllParams,
  type ProductPublishFacts,
  type PublishCategoryFacts,
} from './product.repository';
import { isPubliclyVisible } from './product-visibility';
import {
  ProductErrorCode,
  ProductCategoryBusyError,
  ProductCategoryGoneError,
  ProductNotReadyException,
  ProductRestoreConflictError,
  type ProductUniqueClash,
  categoryBusyProduct,
  categoryGoneProduct,
  conflictProduct,
  restoreConflictCode,
  skuTakenProduct,
  slugTakenProduct,
} from './product.errors';
import { ProductDeviceCompatRepository } from './product-device-compat.repository';
import { publishBlockers, type PublishBlocker, type PublishFacts } from './product-readiness';
import { PRODUCT_DELETE_AUDIT } from './product.constants';
import { ProductSpecRepository, SpecValueWrite } from './product-spec.repository';
import {
  deviceCompatVersionOf,
  groupDeviceCompatVersionOf,
  specsVersionOf,
} from './product-list-locks';
import { CategoryRepository } from '../category';
import { BrandRepository } from '../brand';
import { DeviceRepository } from '../device';
import { AttributeDefinitionRepository } from '../attribute-definition';
import {
  ProductEntity,
  PublicProductEntity,
  ProductGroupEntity,
  ProductImageEntity,
  ProductCategoryEntity,
  ProductActorEntity,
  AdminProductListItemEntity,
} from './entities';
import { ProductListQueryDto, parseSpecFilters, serializeSpecFilters } from './dto';
import { generateSlug } from '../common/utils';
import { sanitizeRichText } from '../common/sanitize';
import type { Paginated } from '../common/pagination';
import {
  BRAND_LIST_PREFIX,
  CacheService,
  buildProductListKey,
  productDetailIdKey,
  productDetailSlugKey,
  PRODUCT_LIST_PREFIX,
} from '../cache';
import { CatalogueFilterResolver, type ResolvedCatalogueFilters } from '../catalog-filter';
import { ProductIndexer } from '../search';
import {
  CATALOGUE_REVALIDATE_TARGET,
  DEVICE_HUBS_REVALIDATE_TARGET,
  RevalidationNotifier,
} from '../publishing';
import { AuditService } from '../audit';

/** Fallback TTL (seconds) when REDIS_CACHE_TTL_SECONDS is not configured. */
const DEFAULT_CACHE_TTL_SECONDS = 300;

/** How many products a compat write evicts and re-indexes at once (TASK-1955). */
const COMPAT_WRITE_SYNC_BATCH = 10;

/**
 * Undo the `deleted:<id>:` mangling of a tombstone's slug/SKU (TASK-656). Only the
 * EXACT prefix is removed — a value that itself contains `:` survives intact. A value
 * without the prefix is returned as-is.
 */
function stripTombstonePrefix(value: string, prefix: string): string {
  return value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

/**
 * The sort a listing actually runs (TASK-656). On the tombstone list an absent
 * `sortBy` means newest deletion first; on every live listing it means newest
 * creation first, and an explicit `deletedAt` — every live row's `deletedAt`
 * is NULL, so it would order by nothing but the id tiebreaker — falls back to
 * the same `createdAt`.
 */
function listSortBy(requested: string | undefined, tombstones: boolean): string {
  if (tombstones) return requested ?? 'deletedAt';
  return requested === undefined || requested === 'deletedAt' ? 'createdAt' : requested;
}

/**
 * Map the repository's under-lock category check onto HTTP: a
 * {@link ProductCategoryGoneError} is the same 400 the service's early check gives
 * (TASK-1772), a {@link ProductCategoryBusyError} — the tree lock stayed held past the
 * wait — the retryable 409 `PRODUCT_CATEGORY_BUSY`. Anything else re-throws.
 */
function rethrowCategoryWrite(error: unknown): never {
  if (error instanceof ProductCategoryGoneError) {
    throw categoryGoneProduct();
  }
  if (error instanceof ProductCategoryBusyError) {
    throw categoryBusyProduct();
  }
  throw error;
}

/** A product a bulk show left hidden, and what it lacks (TASK-2573). */
export interface SkippedProduct {
  id: string;
  name: string;
  blockers: PublishBlocker[];
}

/** Whether a saved product may be shown, and what hides it otherwise (TASK-2573). */
export interface PublishState {
  blockers: PublishBlocker[];
  hiddenByCategory: { id: string; name: string } | null;
}

/** What a bulk status write did: rows written, and the ones a show left hidden. */
export interface BulkStatusResult {
  updatedCount: number;
  skipped: SkippedProduct[];
}

/**
 * A product together with the relations its detail page renders: category,
 * group (siblings + axes) and images. The public read carries the public-safe
 * {@link PublicProductEntity}; the admin preview (TASK-155) the full
 * {@link ProductEntity} with raw `stock` and `isActive`.
 *
 * Lists are `Paginated<PublicProductEntity>` (public) and
 * `Paginated<AdminProductListItemEntity>` (admin, TASK-254 — raw `stock`, `isActive` and the
 * derived `reservedQty`/`physicalQty`, which the public list never exposes).
 */
export interface ProductDetail<
  P extends PublicProductEntity | ProductEntity = PublicProductEntity,
> {
  product: P;
  category: ProductCategoryEntity;
  group: ProductGroupEntity | null;
  images: ProductImageEntity[];
}

/**
 * Cache invalidation obligation: ANY method that mutates product data MUST
 * evict the affected cache entries after the write, otherwise stale data is
 * served until the TTL expires. Use {@link ProductService.evictProductDetail}
 * for detail keys and {@link ProductService.invalidateProductLists} for list
 * pages — the latter also purges the storefront, and calling
 * `delByPrefix(PRODUCT_LIST_PREFIX)` directly skips that half (TASK-384).
 */
@Injectable()
export class ProductService {
  private readonly cacheTtlSeconds: number;

  constructor(
    private readonly productRepository: ProductRepository,
    private readonly cache: CacheService,
    private readonly config: ConfigService,
    private readonly productIndexer: ProductIndexer,
    private readonly categoryRepository: CategoryRepository,
    private readonly brandRepository: BrandRepository,
    private readonly deviceCompatRepository: ProductDeviceCompatRepository,
    private readonly deviceRepository: DeviceRepository,
    private readonly specRepository: ProductSpecRepository,
    private readonly attributeDefinitionRepository: AttributeDefinitionRepository,
    private readonly revalidation: RevalidationNotifier,
    private readonly catalogueFilters: CatalogueFilterResolver,
    private readonly audit: AuditService,
  ) {
    this.cacheTtlSeconds =
      this.config.get<number>('REDIS_CACHE_TTL_SECONDS') ?? DEFAULT_CACHE_TTL_SECONDS;
  }

  /**
   * Get a paginated list of products with optional filtering.
   * Public endpoint — ALWAYS restricted to products that are ON SALE: the
   * position itself must be active (TASK-230 — the query's `isActive` is
   * deliberately overridden) AND its category must be active (TASK-297), since
   * deactivating a category withdraws its products from sale. Neither can be
   * listed publicly (the PDP 404s both per TASK-145 / TASK-297).
   * The admin table uses {@link adminFindAll} instead.
   * Cache-aside: a cache hit skips the database entirely.
   */
  async findAll(query: ProductListQueryDto): Promise<Paginated<PublicProductEntity>> {
    // Slug → id, once, before anything else (TASK-420). At most three indexed
    // point lookups, and none at all on the unfiltered listing — the hot path is
    // unchanged. It cannot be deferred past the cache read: the key is keyed on
    // the canonical SLUG of each axis, which is exactly what this produces.
    const filters = await this.catalogueFilters.resolve(query);
    const listParams = this.toListParams(query, filters);

    // The cache key stays keyed on the SINGLE requested category (not the
    // expanded subtree list) so it is stable and cheap — a hit still skips the
    // subtree resolution, the listing query and the hydration entirely.
    const cacheKey = buildProductListKey({
      page: listParams.page,
      limit: listParams.limit,
      // ONE canonical spelling per axis (TASK-420): the slug the resolver read
      // back, never the raw query value. `?brand=apple` and the legacy
      // `?brandId=<apple's uuid>` are the same listing and must share the one
      // entry, or every filtered page is cached twice and hit half as often.
      category: filters.categoryKey,
      brand: filters.brandKey,
      device: filters.deviceKey,
      minPrice: listParams.minPrice,
      maxPrice: listParams.maxPrice,
      search: listParams.search,
      // Key on what was actually APPLIED, not on what was typed: re-serializing
      // the parsed facets drops malformed chunks and anything past the caps, so
      // an ignored value can never fragment the key from an equivalent request.
      // `buildProductListKey` then canonicalizes the ordering (TASK-414).
      specs: serializeSpecFilters(listParams.specFilters ?? []),
      // Any filter absent from the key silently cache-collides (TASK-236/230) —
      // `onSale=true` and `onSale` absent MUST map to distinct keys (TASK-179),
      // and the same goes for `inStock` (TASK-414): it is a PUBLIC filter, so
      // unlike `outOfStock` it cannot be forced off, and it must be in the key.
      onSale: listParams.onSale,
      inStock: listParams.inStock,
      sortBy: listParams.sortBy,
      sortOrder: listParams.sortOrder,
      isActive: true,
    });
    const cached = await this.cache.get<Paginated<PublicProductEntity>>(cacheKey);
    if (cached) {
      return cached;
    }

    const params: FindAllParams = {
      ...listParams,
      isActive: true,
      // Withdrawn categories take their products off the public list (TASK-297).
      // Not part of the cache key: it is a CONSTANT on this path (and absent on
      // the uncached admin path), so it can never fragment or collide keys.
      categoryActiveOnly: true,
      // Sold-out products sort to the back of every public listing (TASK-362).
      // Also a CONSTANT on this path, for the same reason. Deliberately NOT
      // applied to `adminFindAll`: the operator is often hunting for exactly the
      // zero-stock rows.
      inStockFirst: true,
      // The restock worklist filter is admin-only, and forcing it off here is
      // not just tidiness: it is absent from `buildProductListKey`, so honouring
      // it publicly would serve a sold-out-only page from — and into — the cache
      // entry for the unfiltered listing. Constant means it can never collide.
      outOfStock: undefined,
      // Tombstones are admin-only (TASK-427), and forced off here for the same
      // two reasons as `outOfStock` above: `toListParams` never carries the flag
      // (so this is belt-and-braces, and says so in one line at the place a
      // future edit would break it), and `buildProductListKey` does not know
      // about it — honouring `?deleted=true` publicly would serve a page of
      // withdrawn products from, and into, the unfiltered listing's cache entry.
      deleted: undefined,
      categoryIds: await this.resolveSubtreeIds(filters.categoryId),
    };
    const page = await this.listFromDb(params);

    // Cached list entries hold `{ items, meta }` of `PublicProductEntity` (no raw
    // `stock`, with `inStock`/`lowStock`). A change to that shape bumps the
    // value-shape version in `buildProductListKey` (TASK-806), so a deploy never
    // reads an entry the previous release wrote.
    await this.cache.set(cacheKey, page, this.cacheTtlSeconds);
    return page;
  }

  /**
   * Admin — the same paginated listing but with the `isActive` filter respected
   * as sent (undefined = ALL products, including deactivated) and WITHOUT the
   * cache layer: the admin table must reflect activate/deactivate toggles
   * immediately, and admin traffic is too low to be worth caching (TASK-230).
   *
   * `categoryActiveOnly` is deliberately left unset (TASK-297): the operator must
   * still see — and be able to re-file — the products stranded by a category
   * deactivation, which is exactly the list they would vanish from.
   *
   * `deleted` (TASK-427) is forwarded here and NOWHERE else: this is the only
   * read in the system that can return soft-deleted rows, and it returns them
   * INSTEAD of the live ones, never mixed in.
   */
  async adminFindAll(query: ProductListQueryDto): Promise<Paginated<AdminProductListItemEntity>> {
    // The admin table addresses categories/brands/devices by id, but it binds
    // the SAME DTO, so it goes through the same resolver (TASK-420) — which
    // accepts either spelling and leaves an id untouched when it resolves.
    const filters = await this.catalogueFilters.resolve(query);
    const params: FindAllParams = {
      ...this.toListParams(query, filters),
      categoryIds: await this.resolveSubtreeIds(filters.categoryId),
      // AD-PROD-08 (TASK-406): the operator searches for a position by its
      // article number. Set HERE and nowhere else — `toListParams` is shared
      // with the public listing, and an SKU is an internal identifier that the
      // storefront search must not accept as a query.
      searchIncludesSku: true,
      // TASK-427: the ONLY read in the system that may return tombstoned rows.
      // Set here and nowhere else, for the same reason as the flag above —
      // `toListParams` is shared with the public storefront listing, which must
      // stay live-only whatever query string it is handed.
      deleted: query.deleted,
      // TASK-2530: the kept-selection pruning query. Set here and nowhere else:
      // the public listing is cached, and its key does not know about ids.
      ids: query.ids,
      // TASK-656 (Т8): «Видалені» reads newest-DELETION-first unless the
      // operator picked a column — the product deleted by mistake a minute ago
      // is the one they came for, and by creation date it could sit on the
      // last page. Overrides the live-listing default `toListParams` set.
      sortBy: listSortBy(query.sortBy, query.deleted === true),
    };
    return this.listFromDbForAdmin(params);
  }

  /**
   * Public — hydrate a bounded set of product CARDS by id (TASK-211, the
   * «Ви переглядали» rail). Returns full {@link PublicProductEntity} items
   * (with `variantSummary`, rating, primary image — the same enrichment as the
   * list) for the ACTIVE, non-deleted subset of `ids`, in request order.
   * Unknown, deactivated, or deleted ids are silently dropped, so a stale
   * client history self-heals. Duplicates are collapsed to the first
   * occurrence. Not cached: id combinations are per-visitor, so hit rates
   * would be negligible.
   */
  async getCardsByIds(ids: string[]): Promise<PublicProductEntity[]> {
    const uniqueIds = [...new Set(ids)];
    const products = await this.productRepository.findByIdsForCards(uniqueIds);
    const compatIds = await this.deviceCompatRepository.getDeviceModelIdsByProductIds(
      products.map((product) => product.id),
    );
    const byId = new Map(products.map((product) => [product.id, product]));
    return uniqueIds
      .map((id) => byId.get(id))
      .filter((product): product is NonNullable<typeof product> => product != null)
      .map((product) =>
        PublicProductEntity.fromPrisma({
          ...product,
          compatibleDeviceModelIds: compatIds.get(product.id) ?? [],
        }),
      );
  }

  /**
   * Map the list query DTO onto repository params (shared defaults), MINUS the
   * category rollup — callers add `categoryIds` via {@link resolveSubtreeIds}
   * so the async subtree expansion happens once, after the cache check.
   */
  private toListParams(
    query: ProductListQueryDto,
    filters: ResolvedCatalogueFilters,
  ): FindAllParams {
    // Collapse "asked for nothing" to `undefined` rather than an empty array:
    // every other optional filter here means "absent = unfiltered", and the
    // repository's facet branch is written against that convention.
    const specFilters = parseSpecFilters(query.specs);

    return {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      // Ids only — the repository layer never learns what a slug is (TASK-420).
      brandId: filters.brandId,
      deviceModelIds: filters.deviceModelIds,
      isActive: query.isActive,
      outOfStock: query.outOfStock,
      minPrice: query.minPrice,
      maxPrice: query.maxPrice,
      search: query.search,
      specFilters: specFilters.length > 0 ? specFilters : undefined,
      inStock: query.inStock,
      onSale: query.onSale,
      // Shared with the PUBLIC listing, which never shows tombstones — so the
      // live-listing resolution: an explicit `deletedAt` collapses to the
      // default here, and the cache key never fragments on a no-op sort.
      sortBy: listSortBy(query.sortBy, false),
      sortOrder: query.sortOrder ?? 'desc',
    };
  }

  /**
   * Expand a single requested category id into its full subtree (self +
   * descendants) so filtering by a parent category rolls up every product filed
   * under it (TASK-236). Returns `undefined` when no category filter is
   * requested (the repository then applies no category constraint). Shared by
   * the public {@link findAll} and admin {@link adminFindAll} paths.
   *
   * Takes the RESOLVED id (TASK-420), so an unknown `?category=` slug arrives as
   * the nil-uuid sentinel and expands to a subtree of one row that matches no
   * product — an empty page, not an unfiltered one.
   */
  private async resolveSubtreeIds(categoryId?: string): Promise<string[] | undefined> {
    if (!categoryId) {
      return undefined;
    }
    return this.categoryRepository.findSubtreeIds(categoryId);
  }

  /**
   * Run the repository listing and map it onto one page of public entities.
   * The compatible device-model ids of the whole page arrive in ONE batched
   * query (TASK-1953), never one per card.
   */
  private async listFromDb(params: FindAllParams): Promise<Paginated<PublicProductEntity>> {
    const { products, total } = await this.productRepository.findAll(params);
    const compatIds = await this.deviceCompatRepository.getDeviceModelIdsByProductIds(
      products.map((product) => product.id),
    );
    const totalPages = Math.ceil(total / params.limit);

    return {
      items: products.map((product) =>
        PublicProductEntity.fromPrisma({
          ...product,
          compatibleDeviceModelIds: compatIds.get(product.id) ?? [],
        }),
      ),
      meta: {
        total,
        page: params.page,
        limit: params.limit,
        totalPages,
      },
    };
  }

  /**
   * Admin variant of {@link listFromDb} (TASK-254). Reuses the exact same
   * paginated repository query (`findAll`) but builds {@link ProductEntity}
   * items — carrying raw `stock`, `isActive`, and the derived
   * `reservedQty`/`physicalQty` — instead of the public-safe `PublicProductEntity`.
   * The reserved aggregate is fetched once for the whole page (one `groupBy`),
   * never per-row.
   */
  private async listFromDbForAdmin(
    params: FindAllParams,
  ): Promise<Paginated<AdminProductListItemEntity>> {
    const { products, total } = await this.productRepository.findAll(params);
    const productIds = products.map((product) => product.id);
    const reservedByProductId = await this.productRepository.getReservedQtyByProductId(productIds);
    // TASK-1955: the bulk «Сумісність…» dialog summarises what the selected rows
    // already have («Зараз у вибраних: 2 без сумісності…») — one batched query per
    // page, no N+1. Before this every admin row came back with `[]`.
    const compatByProductId =
      await this.deviceCompatRepository.getDeviceCompatByProductIds(productIds);
    const deletedByProductId = params.deleted
      ? await this.findDeleters(productIds)
      : new Map<string, ProductActorEntity>();
    const totalPages = Math.ceil(total / params.limit);

    return {
      items: products.map((product) =>
        AdminProductListItemEntity.fromListRow(
          {
            ...product,
            reservedQty: reservedByProductId.get(product.id) ?? 0,
            compatibleDeviceModels: compatByProductId.get(product.id) ?? [],
          },
          deletedByProductId.get(product.id) ?? null,
        ),
      ),
      meta: {
        total,
        page: params.page,
        limit: params.limit,
        totalPages,
      },
    };
  }

  /**
   * Who deleted each of `productIds` (TASK-1830) — the actor of the latest
   * `product.remove` entry in the action log, one read for the whole page. Read from
   * the log rather than a new column: the log already records every delete with its
   * actor (`AuditInterceptor`), so no migration and no backfill — tombstones deleted
   * before this task get their actor too. A product with no logged staff actor is
   * absent (→ `deletedBy: null`).
   */
  private async findDeleters(productIds: string[]): Promise<Map<string, ProductActorEntity>> {
    const actors = await this.audit.findLatestActors(
      PRODUCT_DELETE_AUDIT.action,
      PRODUCT_DELETE_AUDIT.entityType,
      productIds,
    );
    const result = new Map<string, ProductActorEntity>();
    for (const [productId, actor] of actors) {
      result.set(productId, Object.assign(new ProductActorEntity(), actor));
    }
    return result;
  }

  /**
   * The reserved-units aggregate for ONE product — the single-row form of
   * {@link ProductRepository.getReservedQtyByProductId} (TASK-408).
   *
   * Every admin mutation echoes the written row back as a {@link ProductEntity},
   * and that entity carries `physicalQty` — the number the admin form labels
   * «фізично на складі». Before TASK-408 the mutation paths passed no
   * `reservedQty` at all and the entity defaulted it to 0, so every save reported
   * physical == free: a product with 3 units held by unshipped orders showed its
   * true 10 on the shelf as 7. The echo is precisely when the operator reads that
   * number, so "the next list read heals it" was never a defence.
   *
   * One indexed `groupBy` on a path that already writes, evicts two cache key
   * spaces and re-indexes a search document — the cost is noise, and the
   * alternative (dropping the derived fields from mutation responses) would force
   * the admin form to refetch after every save.
   */
  private async reservedQtyFor(productId: string): Promise<number> {
    const reservedByProductId = await this.productRepository.getReservedQtyByProductId([productId]);
    return reservedByProductId.get(productId) ?? 0;
  }

  /**
   * Get a product by slug with its category, variants, and images.
   * Public endpoint — used for product detail pages.
   * Cache-aside; throws NotFoundException if the product is not found.
   *
   * Uses the repository's default `activeOnly: true` filter, so a deactivated
   * product — or one whose CATEGORY was deactivated (TASK-297) — is
   * indistinguishable from a missing slug and returns 404 (TASK-145).
   */
  async findBySlug(slug: string): Promise<ProductDetail> {
    const cacheKey = productDetailSlugKey(slug);
    const cached = await this.cache.get<ProductDetail>(cacheKey);
    if (cached) {
      return cached;
    }

    const product = await this.productRepository.findBySlugWithRelations(slug);

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const compatibleDeviceModels = await this.deviceCompatRepository.getDeviceCompat(product.id);
    const detail: ProductDetail = {
      product: PublicProductEntity.fromPrisma({ ...product, compatibleDeviceModels }),
      category: ProductCategoryEntity.fromPrisma(product.category),
      group: product.group ? ProductGroupEntity.fromPrisma(product.group) : null,
      images: product.images.map((img) => ProductImageEntity.fromPrisma(img)),
    };

    await this.cache.set(cacheKey, detail, this.cacheTtlSeconds);
    return detail;
  }

  /**
   * The storefront product page of a signed preview (TASK-668): the product at `slug`
   * EVEN WHEN it is hidden (`isActive = false` — the product draft state), but only if
   * it is exactly the product the token was issued for. Returns null otherwise, and the
   * caller then serves the ordinary public read — a token for another product opens
   * nothing.
   *
   * Never touches the Redis detail cache, in either direction: a cached public copy
   * must not answer a preview, and above all a draft must never be written where the
   * public read would find it.
   */
  async findBySlugForPreview(slug: string, productId: string): Promise<ProductDetail | null> {
    const product = await this.productRepository.findBySlugWithRelations(slug, {
      activeOnly: false,
    });
    if (!product || product.id !== productId) {
      return null;
    }

    const compatibleDeviceModels = await this.deviceCompatRepository.getDeviceCompat(product.id);
    return {
      product: PublicProductEntity.fromPrisma({ ...product, compatibleDeviceModels }),
      category: ProductCategoryEntity.fromPrisma(product.category),
      group: product.group ? ProductGroupEntity.fromPrisma(product.group) : null,
      images: product.images.map((img) => ProductImageEntity.fromPrisma(img)),
    };
  }

  /**
   * Get a product by ID (admin-only).
   * Cache-aside; throws NotFoundException if the product is not found.
   */
  async findById(id: string): Promise<ProductEntity> {
    const cacheKey = productDetailIdKey(id);
    const cached = await this.cache.get<ProductEntity>(cacheKey);
    if (cached) {
      return this.withGroupToken(cached);
    }

    const product = await this.productRepository.findById(id);

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const compatibleDeviceModels = await this.deviceCompatRepository.getDeviceCompat(id);
    // Hydrate structured specs (TASK-191) so the admin edit form can seed its
    // spec editor. This detail cache is evicted whenever specs change
    // (updateSpecs → evictProductDetail), so it stays consistent.
    const specValues = await this.specRepository.getSpecs(id);
    // Derived reserved/physical for the admin edit form's stock breakdown (TASK-254).
    const reservedByProductId = await this.productRepository.getReservedQtyByProductId([id]);
    const entity = ProductEntity.fromPrisma({
      ...product,
      compatibleDeviceModels,
      specValues,
      reservedQty: reservedByProductId.get(id) ?? 0,
    });
    // TASK-2537: the list tokens are computed from the very rows the page renders and
    // cached with them, so a cached detail can never hand out a token newer than the
    // list it shows (that would let a stale edit through) — only an older one (409).
    entity.specsVersion = specsVersionOf(specValues);
    entity.deviceCompatVersion = deviceCompatVersionOf(compatibleDeviceModels.map((m) => m.id));
    await this.cache.set(cacheKey, entity, this.cacheTtlSeconds);
    return this.withGroupToken(entity);
  }

  /**
   * The group compat token, read LIVE rather than cached (TASK-2537): it covers the
   * sibling positions too, and a sibling's compat save evicts only the sibling's
   * detail — a cached group token would refuse every apply until the TTL ran out.
   * The page renders none of the siblings, so a fresh token hides nothing from it.
   */
  private async withGroupToken(entity: ProductEntity): Promise<ProductEntity> {
    // Set on the (already cached) object itself: whatever the cache holds is
    // overwritten here on every read, so a stale value never leaves this method.
    entity.groupDeviceCompatVersion = await this.groupDeviceCompatVersion(entity.groupId);
    return entity;
  }

  private async groupDeviceCompatVersion(groupId: string | null): Promise<string | null> {
    if (!groupId) {
      return null;
    }
    return groupDeviceCompatVersionOf(await this.deviceCompatRepository.readGroupState(groupId));
  }

  /** Every section token of a product, read fresh — for the echoes of create / update. */
  private async sectionTokens(
    productId: string,
    groupId: string | null,
  ): Promise<
    Pick<ProductEntity, 'specsVersion' | 'deviceCompatVersion' | 'groupDeviceCompatVersion'>
  > {
    const [specRows, modelIds, groupDeviceCompatVersion] = await Promise.all([
      this.specRepository.readStored(productId),
      this.deviceCompatRepository.getDeviceModelIds(productId),
      this.groupDeviceCompatVersion(groupId),
    ]);
    return {
      specsVersion: specsVersionOf(specRows),
      deviceCompatVersion: deviceCompatVersionOf(modelIds),
      groupDeviceCompatVersion,
    };
  }

  /**
   * Get the full product detail by slug for admin preview (admin-only).
   *
   * Unlike {@link findBySlug}, this calls the repository with
   * `{ activeOnly: false }` so deactivated products ARE returned — letting staff
   * preview hidden products live before re-activating them (TASK-155). The RBAC
   * guard lives at the controller level (`PermissionGuard`); soft-deleted rows remain
   * excluded by the repository regardless.
   *
   * Intentionally skips the public detail cache entirely: the response holds a
   * `ProductEntity` (raw `stock`, `isActive`) whereas the public cache holds a
   * `PublicProductEntity`. Writing here would poison `productDetailSlugKey` and
   * leak admin-only fields to public callers; reading from it would return the
   * wrong shape. Staff preview is infrequent, so a cache miss is acceptable.
   *
   * Throws NotFoundException when the slug does not resolve (missing or
   * soft-deleted).
   */
  async findBySlugForAdminPreview(slug: string): Promise<ProductDetail<ProductEntity>> {
    const product = await this.productRepository.findBySlugWithRelations(slug, {
      activeOnly: false,
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const { category, group, images, ...productFields } = product;
    // Derived reserved/physical for the admin preview's stock rows (TASK-254).
    const reservedByProductId = await this.productRepository.getReservedQtyByProductId([
      product.id,
    ]);
    return {
      product: ProductEntity.fromPrisma({
        ...productFields,
        reservedQty: reservedByProductId.get(product.id) ?? 0,
      }),
      category: ProductCategoryEntity.fromPrisma(category),
      group: group ? ProductGroupEntity.fromPrisma(group) : null,
      images: images.map((img) => ProductImageEntity.fromPrisma(img)),
    };
  }

  /**
   * Create a new product (admin-only).
   * Validates slug and SKU uniqueness before creating.
   * Auto-generates slug from name if not provided.
   * Throws ConflictException if slug or SKU is already taken.
   *
   * A product created WITHOUT an explicit `isActive` is a hidden DRAFT
   * (TASK-361). Publishing is a separate, deliberate act: images, structured
   * specs and device compatibility all live on endpoints that need a product id,
   * so a product that went live on create was always live in its most incomplete
   * state — no photo, no specs, no compat. The Prisma column default stays
   * `true` (it is the right default for a row that someone deliberately writes);
   * this service is the single door every admin write comes through, so the
   * draft policy belongs here.
   */
  async create(input: CreateProductInput): Promise<ProductEntity> {
    // Auto-generate slug from name if not provided
    const slug = input.slug ?? generateSlug(input.name);

    // Check slug uniqueness
    const existingBySlug = await this.productRepository.findBySlug(slug);
    if (existingBySlug) {
      throw slugTakenProduct();
    }

    // Check SKU uniqueness (only if SKU is provided)
    if (input.sku) {
      const existingBySku = await this.productRepository.findBySku(input.sku);
      if (existingBySku) {
        throw skuTakenProduct();
      }
    }

    // Reject an unknown brand id up front (TASK-189).
    await this.ensureBrandExists(input.brandId);
    // A fast fail only: the authoritative check runs again inside the insert, under the
    // category tree lock a category delete holds (TASK-1772), and surfaces as
    // ProductCategoryGoneError → the same 400.
    await this.ensureCategoryIsLive(input.categoryId);

    // TASK-2573: a product being created has no images yet, so an explicit
    // `isActive: true` is always refused (with `photo` among the blockers).
    if (input.isActive === true) {
      this.assertReadyToShow({ ...input, imageCount: 0 });
    }

    const product = await this.productRepository
      .create({
        ...input,
        slug,
        description: this.sanitizeDescription(input.description),
        isActive: input.isActive ?? false,
      })
      .catch(rethrowCategoryWrite);

    // A new product may appear on any list page — bust every list cache entry.
    await this.invalidateProductLists();
    await this.syncSearchIndex(product);

    // The create page saves the specs and the compat right after this, with these.
    return Object.assign(
      ProductEntity.fromPrisma({
        ...product,
        reservedQty: await this.reservedQtyFor(product.id),
      }),
      await this.sectionTokens(product.id, product.groupId),
    );
  }

  /**
   * Update a product (admin-only).
   * Validates slug and SKU uniqueness if they are being changed.
   * Throws NotFoundException if the product is not found.
   * Throws ConflictException if the new slug or SKU is already taken.
   *
   * `expectedUpdatedAt` (TASK-2537): the `updatedAt` the admin form loaded — a product
   * saved by someone else since is refused with 409 STALE_WRITE and nothing is
   * written. `null` only for a writer with no loaded form behind it (the catalog
   * import). The checks above run on the row read before the write; the guarded
   * write itself re-checks the version, so a save they passed on an older row is
   * still refused.
   */
  async update(
    id: string,
    input: UpdateProductInput,
    expectedUpdatedAt: string | null,
  ): Promise<ProductEntity> {
    // Verify the product exists
    const product = await this.productRepository.findById(id);

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    // If slug is being changed, check uniqueness
    if (input.slug !== undefined && input.slug !== product.slug) {
      const existingBySlug = await this.productRepository.findBySlug(input.slug);
      if (existingBySlug && existingBySlug.id !== id) {
        throw slugTakenProduct();
      }
    }

    // If SKU is being changed, check uniqueness (only for non-null values)
    if (input.sku !== undefined && input.sku !== null && input.sku !== product.sku) {
      const existingBySku = await this.productRepository.findBySku(input.sku);
      if (existingBySku && existingBySku.id !== id) {
        throw skuTakenProduct();
      }
    }

    // Reject an unknown brand id when brandId is being (re)assigned (TASK-189).
    if (input.brandId !== undefined) {
      await this.ensureBrandExists(input.brandId);
    }

    // Only when the category CHANGES: a product already filed in a category keeps
    // saving even while an unrelated edit re-sends its current `categoryId`. A fast
    // fail only — whenever `categoryId` is written at all, the repository re-checks it
    // under the category tree lock (TASK-1772) → ProductCategoryGoneError → same 400.
    if (input.categoryId !== undefined && input.categoryId !== product.categoryId) {
      await this.ensureCategoryIsLive(input.categoryId);
    }

    // TASK-2573: showing a hidden product through PUT is judged like activate, on
    // the values it will have after this write — the input over the stored row.
    if (input.isActive === true && !product.isActive) {
      const stored = await this.publishFactsOf(id);
      this.assertReadyToShow({
        name: input.name ?? stored.name,
        categoryId: input.categoryId ?? stored.categoryId,
        price: input.price ?? stored.price,
        imageCount: stored.imageCount,
      });
    }

    // Record a 301 redirect only when the product was publicly visible (active)
    // immediately BEFORE this write and the slug is actually changing (plan 147
    // §Design Decision 3). The PRE-write snapshot matters: a single call may
    // rename the slug AND deactivate the product — the old URL was reachable
    // until now, so the redirect is still recorded.
    const wasActive = product.isActive;
    const slugRename =
      wasActive && input.slug !== undefined && input.slug !== product.slug
        ? { oldSlug: product.slug, newSlug: input.slug }
        : undefined;

    const updatedProduct = await this.productRepository
      .update(
        id,
        {
          ...input,
          // `description` is rich text since TASK-361 — sanitize on the write path,
          // exactly as Page.content and BlogPost.content already do. `undefined`
          // means "not being updated" and must stay undefined, or a partial update
          // would blank the description.
          ...(input.description !== undefined
            ? { description: this.sanitizeDescription(input.description) }
            : {}),
        },
        slugRename,
        expectedUpdatedAt,
      )
      .catch(rethrowCategoryWrite);

    // Evict list pages and both detail variants. The slug may have changed, so
    // evict the OLD slug captured above; if it changed, also evict the new one.
    await this.invalidateProductLists();
    await this.evictProductDetail(id, product.slug);
    if (input.slug !== undefined && input.slug !== product.slug) {
      await this.cache.del(productDetailSlugKey(input.slug));
    }
    await this.syncSearchIndex(updatedProduct);

    // The main save moves `updatedAt` only; the list tokens come back unchanged (and
    // the group token moved if the save changed the group).
    return Object.assign(
      ProductEntity.fromPrisma({
        ...updatedProduct,
        reservedQty: await this.reservedQtyFor(updatedProduct.id),
      }),
      await this.sectionTokens(updatedProduct.id, updatedProduct.groupId),
    );
  }

  /**
   * Deactivate a product by setting isActive = false (admin-only).
   * Throws NotFoundException if the product is not found.
   */
  async deactivate(id: string, expectedUpdatedAt: string | null): Promise<ProductEntity> {
    const product = await this.productRepository.findById(id);

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const deactivatedProduct = await this.productRepository.deactivate(id, expectedUpdatedAt);

    await this.invalidateProductLists();
    await this.evictProductDetail(id, product.slug);
    await this.syncSearchIndex(deactivatedProduct);

    return ProductEntity.fromPrisma({
      ...deactivatedProduct,
      reservedQty: await this.reservedQtyFor(deactivatedProduct.id),
    });
  }

  /**
   * Activate a product by setting isActive = true (admin-only).
   * Throws NotFoundException if the product is not found, and
   * {@link ProductNotReadyException} when it misses a blocking requirement (TASK-2573).
   */
  async activate(id: string, expectedUpdatedAt: string | null): Promise<ProductEntity> {
    const product = await this.productRepository.findById(id);

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    this.assertReadyToShow(await this.publishFactsOf(id));

    const activatedProduct = await this.productRepository.activate(id, expectedUpdatedAt);

    await this.invalidateProductLists();
    await this.evictProductDetail(id, product.slug);
    await this.syncSearchIndex(activatedProduct);

    return ProductEntity.fromPrisma({
      ...activatedProduct,
      reservedQty: await this.reservedQtyFor(activatedProduct.id),
    });
  }

  /**
   * What the publish panel shows (TASK-2573): the saved product's blockers, judged by
   * the same rule every show path enforces, and — when the storefront hides it anyway
   * — the category responsible (`hiddenByCategory`, null when the category is on sale).
   * Uncached: it is an admin read right after edits.
   */
  async getPublishState(id: string): Promise<PublishState> {
    const facts = await this.publishFactsOf(id);
    return {
      blockers: publishBlockers(facts),
      hiddenByCategory: await this.hidingCategory(facts.category),
    };
  }

  /**
   * The category that keeps a product off the storefront (TASK-2574), or null when it
   * is on sale. Hidden is decided ONLY by {@link isPubliclyVisible} — the storefront's
   * own rule — so the panel can never disagree with what shoppers see. Only then is
   * the link named: the product's own category when it is inactive or deleted, otherwise the
   * nearest inactive / deleted ancestor; if that walk finds nothing (the stored
   * `ancestorsActive` drifted), the own category rather than a silent null.
   */
  private async hidingCategory(
    category: PublishCategoryFacts,
  ): Promise<{ id: string; name: string } | null> {
    if (isPubliclyVisible({ isActive: true, deletedAt: null, category })) {
      return null;
    }
    const own = { id: category.id, name: category.name };
    if (!category.isActive || category.deletedAt) {
      return own;
    }
    return (await this.categoryRepository.findNearestHiddenAncestor(category.id)) ?? own;
  }

  /**
   * Bulk activate / deactivate (TASK-355) — the per-row toggle applied to N
   * products, in one transaction.
   *
   * The side effects are deliberately the SAME ones {@link activate} and
   * {@link deactivate} perform, per product: list-cache eviction, detail-cache
   * eviction by id AND slug, and a Meilisearch sync. TASK-293 was bitten by the
   * opposite — the category per-row toggles skipped their side effects entirely,
   * and nobody noticed until a bulk path made the divergence visible. So the
   * rule for every bulk endpoint here is that it must be indistinguishable from
   * running the single-row action N times, side effects included.
   *
   * The list prefix is evicted once rather than per product: it is one key
   * space, and N identical `delByPrefix` scans would be pure waste.
   *
   * A bulk SHOW applies the readiness rule {@link activate} does (TASK-2573), per
   * product: the ready ones are written, the rest come back as `skipped` with
   * their blockers. An unknown id still fails the whole batch with a 404, and a
   * batch with nothing ready writes nothing. A bulk hide is never checked.
   */
  async setStatusMany(ids: string[], isActive: boolean): Promise<BulkStatusResult> {
    if (!isActive) {
      return { updatedCount: await this.writeStatusMany(ids, false), skipped: [] };
    }

    const factsById = new Map(
      (await this.productRepository.findPublishFacts(ids)).map((facts) => [facts.id, facts]),
    );
    const missing = ids.filter((id) => !factsById.has(id));
    if (missing.length > 0) {
      throw new NotFoundException(new ProductsNotFoundError(missing).message);
    }

    const readyIds: string[] = [];
    const skipped: SkippedProduct[] = [];
    for (const id of ids) {
      const facts = factsById.get(id)!;
      const blockers = publishBlockers(facts);
      if (blockers.length === 0) {
        readyIds.push(id);
      } else {
        skipped.push({ id, name: facts.name, blockers });
      }
    }

    const updatedCount = readyIds.length > 0 ? await this.writeStatusMany(readyIds, true) : 0;
    return { updatedCount, skipped };
  }

  /** The bulk status write and its per-product side effects; returns rows written. */
  private async writeStatusMany(ids: string[], isActive: boolean): Promise<number> {
    let updated;
    try {
      updated = await this.productRepository.setActiveMany(ids, isActive);
    } catch (error) {
      if (error instanceof ProductsNotFoundError) {
        throw new NotFoundException(error.message);
      }
      throw error;
    }

    await this.invalidateProductLists();
    for (const product of updated) {
      await this.evictProductDetail(product.id, product.slug);
      await this.syncSearchIndex(product);
    }

    return updated.length;
  }

  /**
   * Bulk reassign the variant group (TASK-423) — «Перемістити до групи» on the
   * product list's selection. `groupId: null` takes the products out of whatever
   * group they were in.
   *
   * The side effects follow the rule every bulk endpoint here follows: be
   * indistinguishable from running the single-row action N times — list-cache
   * eviction once, detail-cache eviction per product, one search re-sync per
   * product (`groupId` is not an indexed field, but a product's indexed document
   * is rebuilt wholesale, so skipping the sync would be a silent divergence).
   *
   * ── Plus the neighbours ─────────────────────────────────────────────────────
   * It goes ONE STEP FURTHER than parity, deliberately: the siblings of the
   * source and destination groups get their detail caches evicted too. A cached
   * product detail carries its `variantSiblings`, so this write changes what the
   * UNTOUCHED members of both groups should say. Without that eviction the
   * storefront keeps offering a variant that left the family, and omitting the one
   * that joined — i.e. exactly the thing the operator ran this action to fix stays
   * visibly broken until the TTL expires, which reads as "the bulk action did
   * nothing".
   *
   * The single-product write path (`update`, with `groupId` in the body) has the
   * same gap and is left alone here: fixing it is a separate change with its own
   * test, not a rider on a bulk endpoint.
   *
   * @throws NotFoundException when an id is unknown/soft-deleted, or the
   *         destination group does not exist. Nothing is written in either case.
   */
  async setGroupMany(ids: string[], groupId: string | null): Promise<number> {
    let result;
    try {
      result = await this.productRepository.setGroupMany(ids, groupId);
    } catch (error) {
      if (error instanceof ProductsNotFoundError || error instanceof ProductGroupNotFoundError) {
        throw new NotFoundException(error.message);
      }
      throw error;
    }

    await this.invalidateProductLists();
    for (const product of result.updated) {
      await this.evictProductDetail(product.id, product.slug);
      await this.syncSearchIndex(product);
    }
    for (const sibling of result.siblings) {
      await this.evictProductDetail(sibling.id, sibling.slug);
    }

    return result.updated.length;
  }

  /**
   * Bulk set (or clear) the colour of the selected products — TASK-487,
   * «Задати колір» on the product list's selection.
   *
   * ── Why this endpoint exists at all ─────────────────────────────────────────
   * Colour is the strongest facet in accessories (owner decision B-10), and it
   * is the one spec nobody fills in: it arrives as a variant axis, which the
   * product form edits one position at a time, and the XLSX import's «дизайн»
   * column, which only fires on import. An operator assembling a colour family
   * of nine had no way to make those nine filterable short of nine visits to the
   * spec editor.
   *
   * ── The two writes, and why neither is optional ─────────────────────────────
   * Each product gets its colour in BOTH places: the `attributes` axis JSON (so
   * the PDP navigator and the card's colour dots see it) and a
   * `ProductAttributeValue` row on the category's `color` definition (so the
   * FACET sees it). The repository does both in one transaction; this method's
   * job is the part a repository may not do — resolving which definition each
   * product's category tree declares, and creating it on the root when the tree
   * declares none. See `ensureColorDefinitionForCategory`.
   *
   * ── Side effects ────────────────────────────────────────────────────────────
   * The rule every bulk endpoint here follows: be indistinguishable from running
   * the single-row action N times. List cache once, detail cache per product,
   * one search re-sync per product. Plus the SIBLINGS' detail caches, exactly as
   * {@link setGroupMany} evicts them and for the same reason — a cached detail
   * carries its `variantSiblings` and their attributes, so recolouring one
   * position changes what its untouched neighbours should say.
   *
   * @throws NotFoundException when an id is unknown or soft-deleted. Nothing is
   *         written in that case.
   */
  async setColorMany(ids: string[], color: string | null): Promise<number> {
    let rows;
    try {
      rows = await this.productRepository.findCategoriesForBulk(ids);
    } catch (error) {
      if (error instanceof ProductsNotFoundError) {
        throw new NotFoundException(error.message);
      }
      throw error;
    }

    // Resolve ONE definition per distinct category, not per product: a bulk edit
    // over a colour family is N products in one or two categories, and
    // `ensureColorDefinitionForCategory` walks the ancestor chain each time.
    const definitionIdByProduct = new Map<string, string>();
    const definitionIds = new Set<string>();
    if (color !== null) {
      const byCategory = new Map<string, string>();
      for (const row of rows) {
        let definitionId = byCategory.get(row.categoryId);
        if (definitionId === undefined) {
          const definition =
            await this.attributeDefinitionRepository.ensureColorDefinitionForCategory(
              row.categoryId,
            );
          definitionId = definition.id;
          byCategory.set(row.categoryId, definitionId);
        }
        definitionIdByProduct.set(row.id, definitionId);
        definitionIds.add(definitionId);
      }
    }

    let result;
    try {
      result = await this.productRepository.setColorMany(ids, color, definitionIdByProduct);
    } catch (error) {
      if (error instanceof ProductsNotFoundError) {
        throw new NotFoundException(error.message);
      }
      throw error;
    }

    // Keep the SELECT's option list covering the value just written — the admin
    // spec editor renders it as a closed dropdown, so a colour stored but not
    // listed is one the panel cannot re-pick.
    if (color !== null) {
      for (const definitionId of definitionIds) {
        await this.attributeDefinitionRepository.addOptions(definitionId, [color.trim()]);
      }
    }

    await this.invalidateProductLists();
    for (const product of result.updated) {
      await this.evictProductDetail(product.id, product.slug);
      await this.syncSearchIndex(product);
    }
    for (const sibling of result.siblings) {
      await this.evictProductDetail(sibling.id, sibling.slug);
    }

    return result.updated.length;
  }

  /**
   * Soft-delete a product (admin-only, TASK-104). Stamps `deletedAt`, sets
   * `isActive = false`, and mangles the unique `slug`/`sku` (prefixing
   * `deleted:<id>:`) so those slots are freed for new products. The row is kept
   * so historical order items still resolve the product name.
   *
   * Throws NotFoundException if the product does not exist (or is already
   * soft-deleted — `findById` excludes tombstoned rows).
   */
  async delete(id: string): Promise<ProductEntity> {
    const product = await this.productRepository.findById(id);

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const mangledSlug = `deleted:${product.id}:${product.slug}`;
    const mangledSku = product.sku ? `deleted:${product.id}:${product.sku}` : null;

    const deleted = await this.productRepository.softDelete(id, mangledSlug, mangledSku);

    // A removed product must disappear from every list page and its detail caches.
    await this.invalidateProductLists();
    await this.evictProductDetail(id, product.slug);
    await this.syncSearchIndex(deleted);

    return ProductEntity.fromPrisma({
      ...deleted,
      reservedQty: await this.reservedQtyFor(deleted.id),
    });
  }

  /**
   * Restore a soft-deleted product (admin-only, TASK-656) — the inverse of
   * {@link ProductService.delete}.
   *
   * The product comes back HIDDEN (`isActive = false`): it went off the storefront
   * when it was deleted, and putting it back on sale is the operator's separate call.
   * Its native slug/SKU are recovered by removing the exact `deleted:<id>:` prefix
   * `delete()` added — never by splitting on `:`, which would corrupt a value that
   * itself contains a colon. `overrides` replaces either one; the restore dialog sends
   * it after a 409 told the operator which address is taken.
   *
   * There is no silent suffix: when a live product now holds the slug or SKU, this
   * answers 409 with a code naming the field(s) and writes nothing — the product
   * stays deleted. The same mapping covers the race where the slot is taken between
   * this check and the write (P2002 → {@link ProductRestoreConflictError}).
   *
   * Restored onto a NEW slug, the native address and the product's own old aliases
   * redirect (301) to it — written by the repository in the restore's transaction
   * (TASK-1828), except a native address another live product now holds.
   *
   * Throws NotFoundException when no TOMBSTONE has this id (a live product included),
   * and a 400 `PRODUCT_CATEGORY_GONE` when its category is gone (TASK-653 invariant,
   * TASK-1831) — from the early check and from the repository's under-lock one alike.
   */
  async restore(
    id: string,
    overrides: { slug?: string; sku?: string } = {},
  ): Promise<ProductEntity> {
    const tombstone = await this.productRepository.findDeletedById(id);

    if (!tombstone) {
      throw new NotFoundException('Product not found');
    }

    const tombstonePrefix = `deleted:${tombstone.id}:`;
    const nativeSlug = stripTombstonePrefix(tombstone.slug, tombstonePrefix);
    const nativeSku =
      tombstone.sku === null ? null : stripTombstonePrefix(tombstone.sku, tombstonePrefix);
    const slug = overrides.slug ?? nativeSlug;
    const sku = overrides.sku ?? nativeSku;

    // Deleting a category moves its soft-deleted products out too (invariant I1),
    // so this is a guard, not an expected path — but a product must never come back
    // into a tombstoned category, where no public read would ever show it. This early
    // read only orders the answers (a gone category is reported before a slug clash);
    // the authoritative check runs again inside the write, under the category tree
    // lock, and surfaces as ProductCategoryGoneError → the same 400.
    await this.ensureCategoryIsLive(tombstone.categoryId);

    const clash = await this.findUniqueClash(slug, sku);
    const code = restoreConflictCode(clash);
    if (code) {
      throw conflictProduct(code);
    }

    const restored = await this.productRepository
      .restore(id, slug, sku, nativeSlug)
      .catch((error: unknown) => this.rethrowRestoreRace(error, slug, sku));

    // Same side effects as delete(), in reverse: lists change (the product is back in
    // the admin's live view), the restored slug's detail entry must not serve a
    // cached 404, and the search index is re-synced (inactive → removed).
    await this.invalidateProductLists();
    await this.evictProductDetail(id, restored.slug);
    if (restored.slug !== nativeSlug) {
      // The native address may now redirect (TASK-1828) — drop whatever it cached.
      await this.cache.del(productDetailSlugKey(nativeSlug));
    }
    await this.syncSearchIndex(restored);

    return ProductEntity.fromPrisma({
      ...restored,
      reservedQty: await this.reservedQtyFor(restored.id),
    });
  }

  /**
   * Map a restore write that lost the race for a unique slot onto the same 409 the
   * up-front check gives. When Prisma did not say which constraint fired, re-read
   * which slot is held; a violation nobody can be found holding any more still was
   * one, so it names every field being written and the dialog asks for all of them.
   *
   * A category deleted between the up-front check and the locked write is the same
   * 400 that check gives; a tree lock held past the wait is the retryable 409
   * `PRODUCT_CATEGORY_BUSY`.
   */
  private async rethrowRestoreRace(
    error: unknown,
    slug: string,
    sku: string | null,
  ): Promise<never> {
    if (error instanceof ProductCategoryGoneError) {
      throw categoryGoneProduct();
    }
    if (error instanceof ProductCategoryBusyError) {
      throw categoryBusyProduct();
    }
    if (!(error instanceof ProductRestoreConflictError)) {
      throw error;
    }
    const clash = error.clash ?? (await this.findUniqueClash(slug, sku));
    throw conflictProduct(
      restoreConflictCode(clash) ??
        (sku === null ? ProductErrorCode.SLUG_CONFLICT : ProductErrorCode.SLUG_SKU_CONFLICT),
    );
  }

  /** Which of `slug`/`sku` a LIVE product already holds (a null SKU never clashes). */
  private async findUniqueClash(slug: string, sku: string | null): Promise<ProductUniqueClash> {
    const [slugHolder, skuHolder] = await Promise.all([
      this.productRepository.findBySlug(slug),
      sku === null ? Promise.resolve(null) : this.productRepository.findBySku(sku),
    ]);
    return { slug: slugHolder !== null, sku: skuHolder !== null };
  }

  /**
   * Run a product description through the shared rich-text allow-list
   * (TASK-361). The description became real HTML when the admin form swapped its
   * plain textarea for the same Tiptap editor pages/blog use, and the supplier
   * catalogue import feeds HTML straight from the source file — neither may
   * reach the storefront unsanitized, since the PDP now renders it as markup.
   *
   * `null`/`undefined` pass through untouched so "no description" and "clear the
   * description" both keep meaning what they meant.
   */
  private sanitizeDescription<T extends string | null | undefined>(description: T): T {
    return (typeof description === 'string' ? sanitizeRichText(description) : description) as T;
  }

  /**
   * Refuse a write that would show a product missing a blocking requirement
   * (TASK-2573) — the one place every show path (activate, bulk show, create /
   * update with `isActive: true`) is judged by {@link publishBlockers}.
   */
  private assertReadyToShow(facts: PublishFacts): void {
    const blockers = publishBlockers(facts);
    if (blockers.length > 0) {
      throw new ProductNotReadyException(blockers);
    }
  }

  /** The publish facts of one live product; 404 when it is gone. */
  private async publishFactsOf(id: string): Promise<ProductPublishFacts> {
    const [facts] = await this.productRepository.findPublishFacts([id]);
    if (!facts) {
      throw new NotFoundException('Product not found');
    }
    return facts;
  }

  /**
   * Validate that a supplied brand id references an existing brand (TASK-189).
   * A null / undefined id means "no brand" and is always allowed. Throws
   * NotFoundException for an unknown brand so the write fails cleanly before it
   * hits the DB foreign key.
   */
  /**
   * Refuse to file a product in a category that does not exist or is deleted
   * (TASK-653). Deleting a category moves every product out of it in one
   * transaction (invariant I1); without this guard the product API alone could put
   * one straight back into the tombstone, where no public read would ever show it.
   * `CategoryRepository.findById` hides tombstones, so one read covers both cases.
   *
   * 400, not 404: the product request is well-addressed — it is its `categoryId`
   * field that is invalid.
   */
  private async ensureCategoryIsLive(categoryId: string): Promise<void> {
    const category = await this.categoryRepository.findById(categoryId);
    if (!category) {
      throw categoryGoneProduct();
    }
  }

  private async ensureBrandExists(brandId?: string | null): Promise<void> {
    if (brandId == null) {
      return;
    }
    const brand = await this.brandRepository.findById(brandId);
    if (!brand) {
      throw new NotFoundException('Brand not found');
    }
  }

  /**
   * Replace a product's device-compatibility set (admin-only, TASK-190).
   * Validates every device-model id exists (rejecting unknown ids with a 400
   * BEFORE any write), replaces the compat rows in one transaction, then evicts
   * the product's caches and re-indexes it. Returns the product with its new
   * `compatibleDeviceModels`.
   */
  async updateDeviceCompat(
    productId: string,
    deviceModelIds: string[],
    expectedVersion: string,
  ): Promise<ProductEntity> {
    const product = await this.productRepository.findById(productId);
    if (!product) {
      throw new NotFoundException('Product not found');
    }

    await this.assertDeviceModelsExist(deviceModelIds);
    // TASK-2537: 409 STALE_WRITE when the set moved on since the page loaded it.
    const storedIds = await this.deviceCompatRepository.setDeviceCompat(
      productId,
      deviceModelIds,
      expectedVersion,
    );

    await this.afterDeviceCompatWrite([product]);

    const compatibleDeviceModels = await this.deviceCompatRepository.getDeviceCompat(productId);
    const entity = ProductEntity.fromPrisma({
      ...product,
      compatibleDeviceModels,
      reservedQty: await this.reservedQtyFor(productId),
    });
    // Both compat tokens move (this set is part of the group's); `updatedAt` does not.
    entity.deviceCompatVersion = deviceCompatVersionOf(storedIds);
    entity.groupDeviceCompatVersion = await this.groupDeviceCompatVersion(product.groupId);
    return entity;
  }

  /**
   * Apply the same device-compatibility set to every position sharing `groupId`
   * (admin-only bulk action, TASK-190 — doc 099 §3). Validates the ids, then
   * writes the set to all sibling positions in one transaction. 404 if the group
   * has zero live positions. Returns the count of positions updated.
   *
   * TASK-2537: `expectedVersion` is the group token the page loaded
   * (`groupDeviceCompatVersion`); a sibling edited since → 409 STALE_WRITE. Returns
   * the new tokens — the page's own set is now this one, so without them the page's
   * next compat save would refuse itself.
   */
  async updateGroupDeviceCompat(
    groupId: string,
    deviceModelIds: string[],
    expectedVersion: string,
  ): Promise<{
    updatedCount: number;
    deviceCompatVersion: string;
    groupDeviceCompatVersion: string;
  }> {
    const positionCount = await this.deviceCompatRepository.countGroupPositions(groupId);
    if (positionCount === 0) {
      throw new NotFoundException('Product group not found or has no positions');
    }

    await this.assertDeviceModelsExist(deviceModelIds);
    const { updatedCount, positions, groupState } =
      await this.deviceCompatRepository.setDeviceCompatForGroup(
        groupId,
        deviceModelIds,
        expectedVersion,
      );

    await this.afterDeviceCompatWrite(positions);

    return {
      updatedCount,
      deviceCompatVersion: deviceCompatVersionOf(deviceModelIds),
      groupDeviceCompatVersion: groupDeviceCompatVersionOf(groupState),
    };
  }

  /**
   * Everything downstream of a compatibility write, for the products it touched —
   * the one obligation every compat path shares (single product, group, and the
   * bulk `PUT /admin/devices/compat/bulk`, TASK-1955):
   *
   * - bust the list prefix once (and the storefront homepage with it);
   * - evict BOTH detail keys of each product — the public PDP is cached by slug
   *   (TASK-826) — and index or de-index it by its real `isActive`;
   * - purge the storefront device hubs «Все для <модель>» (TASK-1955). Their
   *   sections are built from compat rows, and until this task only a DEVICE write
   *   purged them, so a product newly linked to a model reached that model's hub
   *   only when the ISR timer expired. Best-effort, like the catalogue purge.
   *
   * Public so the bulk compat service reuses it instead of re-spelling the list;
   * it writes nothing of its own. No products → nothing to purge.
   */
  async afterDeviceCompatWrite(
    products: ReadonlyArray<{ id: string; slug: string; isActive: boolean }>,
  ): Promise<void> {
    if (products.length === 0) {
      return;
    }
    await this.invalidateProductLists();
    // The bulk path can hand over up to 500 products; one at a time that is a
    // long serial chain of Redis + Meilisearch round trips inside the request.
    // Bounded batches keep it short without flooding either backend.
    for (let start = 0; start < products.length; start += COMPAT_WRITE_SYNC_BATCH) {
      await Promise.all(
        products.slice(start, start + COMPAT_WRITE_SYNC_BATCH).map(async (product) => {
          await this.evictProductDetail(product.id, product.slug);
          await this.syncSearchIndex(product);
        }),
      );
    }
    try {
      await this.revalidation.revalidate(DEVICE_HUBS_REVALIDATE_TARGET);
    } catch {
      // Swallowed: purging the storefront is never allowed to fail the write.
    }
  }

  /**
   * Validate that every id in `deviceModelIds` references an existing device
   * model. Throws 400 with the offending ids when any is unknown. An empty set
   * is valid (clears compat).
   */
  private async assertDeviceModelsExist(deviceModelIds: string[]): Promise<void> {
    const uniqueIds = [...new Set(deviceModelIds)];
    if (uniqueIds.length === 0) {
      return;
    }
    const found = await this.deviceRepository.findModelsByIds(uniqueIds);
    const foundIds = new Set(found.map((m) => m.id));
    const unknown = uniqueIds.filter((id) => !foundIds.has(id));
    if (unknown.length > 0) {
      throw new BadRequestException(`Unknown device model id(s): ${unknown.join(', ')}`);
    }
  }

  /**
   * Replace a product's structured spec VALUES (TASK-191, admin-only). Resolves
   * the product's EFFECTIVE definitions (own category + ancestors), validates
   * every incoming value against them, then writes the full set in one
   * transaction (replace-all — no partial writes). Returns the product with its
   * specs hydrated.
   *
   * Rejections (400, nothing written):
   *   - a `definitionId` not in the product's effective definition set;
   *   - a value that violates its definition's type (non-numeric for NUMBER,
   *     an option outside `options` for SELECT, non-boolean for BOOLEAN).
   *
   * Blank values are treated as "no value" and dropped, so the admin form can
   * submit its full effective-definition set with only the filled-in ones
   * persisting.
   */
  async updateSpecs(
    productId: string,
    incoming: Array<{ definitionId: string; value: string; valueNumber?: number | null }>,
    expectedVersion: string,
  ): Promise<ProductEntity> {
    const product = await this.productRepository.findById(productId);
    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const effective = await this.attributeDefinitionRepository.findEffectiveForCategory(
      product.categoryId,
    );
    const byId = new Map(effective.map((def) => [def.id, def]));

    const seen = new Set<string>();
    const writes: SpecValueWrite[] = [];
    for (const item of incoming) {
      // Blank value → clear this spec (skip persisting it).
      if (item.value === undefined || item.value === null || String(item.value).trim() === '') {
        continue;
      }

      const def = byId.get(item.definitionId);
      if (!def) {
        throw new BadRequestException(
          `Characteristic "${item.definitionId}" is not defined for this product's category`,
        );
      }
      if (seen.has(item.definitionId)) {
        throw new BadRequestException('Duplicate value for the same characteristic');
      }
      seen.add(item.definitionId);

      writes.push({ definitionId: def.id, ...this.validateSpecValue(def, item.value) });
    }

    // TASK-2537: 409 STALE_WRITE when the specs moved on since the page loaded them.
    const stored = await this.specRepository.setSpecs(productId, writes, expectedVersion);

    await this.invalidateProductLists();
    await this.evictProductDetail(productId, product.slug);

    const specValues = await this.specRepository.getSpecs(productId);
    const entity = ProductEntity.fromPrisma({
      ...product,
      specValues,
      reservedQty: await this.reservedQtyFor(productId),
    });
    // Only the specs token moves; the product row (`updatedAt`) is not touched.
    entity.specsVersion = specsVersionOf(stored);
    return entity;
  }

  /**
   * Validate and canonicalize a single spec value against its definition's type.
   * Returns the canonical string `value` (used for exact facet matching) plus an
   * optional numeric mirror for NUMBER-typed definitions. Throws
   * BadRequestException on a type mismatch.
   */
  private validateSpecValue(
    def: AttributeDefinition,
    raw: string,
  ): { value: string; valueNumber?: number | null } {
    switch (def.type) {
      case AttributeType.NUMBER: {
        const num = Number(raw);
        if (Number.isNaN(num)) {
          throw new BadRequestException(`"${def.label}" must be a number`);
        }
        return { value: String(num), valueNumber: num };
      }
      case AttributeType.BOOLEAN: {
        const normalized = String(raw).trim().toLowerCase();
        if (normalized !== 'true' && normalized !== 'false') {
          throw new BadRequestException(`"${def.label}" must be true or false`);
        }
        return { value: normalized };
      }
      case AttributeType.SELECT: {
        const options = Array.isArray(def.options)
          ? (def.options as unknown[]).filter((o): o is string => typeof o === 'string')
          : [];
        if (!options.includes(raw)) {
          throw new BadRequestException(`"${raw}" is not an allowed option for "${def.label}"`);
        }
        return { value: raw };
      }
      case AttributeType.TEXT:
      default:
        return { value: String(raw) };
    }
  }

  /**
   * Drop everything downstream of a product write: the Redis list cache in this
   * process, and the storefront's prerendered homepage.
   *
   * The two halves live in ONE method on purpose. Until TASK-384 only the Redis
   * half existed at all nine call sites, and the result was invisible in
   * exactly the way that matters: `/products` and the PDP refreshed within
   * seconds (they are rendered per request), while the homepage — whose
   * carousels bake product name, price and image into prerendered HTML — kept
   * the old numbers until its ISR timer expired. Two separate calls at nine
   * sites is how the halves drift apart again; one call cannot.
   *
   * Best-effort on both sides: cache errors are swallowed inside CacheService,
   * and the notifier already catches its own — the `catch` here is the same
   * belt-and-braces guard {@link ProductService.syncSearchIndex} carries, so an
   * unreachable storefront can never fail an admin write even if that contract
   * changes.
   */
  private async invalidateProductLists(): Promise<void> {
    await this.cache.delByPrefix(PRODUCT_LIST_PREFIX);
    // The per-category brand list is DERIVED from products (TASK-414): which
    // brands a category offers changes the moment a product is filed under a
    // brand, moved between categories, deactivated or deleted — i.e. at exactly
    // these call sites. Purged here so it can never drift from the listing it
    // filters.
    await this.cache.delByPrefix(BRAND_LIST_PREFIX);
    try {
      await this.revalidation.revalidate(CATALOGUE_REVALIDATE_TARGET);
    } catch {
      // Swallowed: purging the storefront is never allowed to fail the write.
    }
  }

  /**
   * Evict both detail cache variants (by id and by slug) for a product. Cache
   * errors are swallowed inside CacheService, so this never affects the caller.
   */
  private async evictProductDetail(id: string, slug: string): Promise<void> {
    await this.cache.del(productDetailIdKey(id));
    await this.cache.del(productDetailSlugKey(slug));
  }

  /**
   * Keep the Meilisearch index in step with a product mutation (TASK-075):
   * active products are (re)indexed, inactive ones removed. **Best-effort** —
   * any failure is swallowed here so a down/unconfigured search engine can never
   * block or fail the product write. The `ProductIndexer` itself also logs and
   * degrades gracefully; this catch is the belt-and-braces guard the spec
   * asserts (a throwing indexer must not fail the mutation).
   */
  private async syncSearchIndex(product: { id: string; isActive: boolean }): Promise<void> {
    try {
      if (product.isActive) {
        await this.productIndexer.index(product.id);
      } else {
        await this.productIndexer.remove(product.id);
      }
    } catch {
      // Swallowed: indexing is never allowed to affect the product write.
    }
  }
}
