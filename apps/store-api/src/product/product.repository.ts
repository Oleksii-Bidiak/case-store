import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma';
import { Product, Prisma, AttributeType, PaymentStatus, SlugRedirectEntity } from '@prisma/client';
import { SlugRedirectRepository } from '../slug-redirect';
import { rankProductIdsBySales } from './bestseller-rank.util';
import {
  ON_SALE_PRODUCT_IDS_SQL,
  buildProductListWhere,
  type ProductListWhereParams,
} from './product-list-where';
// eslint-disable-next-line local/no-deep-module-import -- cycle: order barrel > order.module > search barrel > search.module > this file
import { PRE_SHIPMENT_STATUSES } from '../order/order.constants';
// eslint-disable-next-line local/no-deep-module-import -- cycle: review barrel > review.controller > auth barrel > auth.module > wishlist.module > wishlist.repository > product barrel > this file
import { COUNTS_TOWARD_RATING } from '../review/review.constants';
import { COLOR_SPEC_KEY, isColorAxis, withColorAxis } from '../common/color-axis';
import { PUBLIC_PRODUCT_WHERE } from './product-visibility';
import {
  ProductCategoryBusyError,
  ProductCategoryGoneError,
  ProductRestoreConflictError,
  ProductStockChangedException,
  uniqueClashFromPrismaMeta,
} from './product.errors';
import { acquireAdvisoryLocks, acquireSharedAdvisoryLocks } from '../common/reorder';
import { guardedUpdate, StaleWriteException } from '../common/concurrency';
import { specsLockKey } from './product-list-locks';
// eslint-disable-next-line local/no-deep-module-import -- cycle: category barrel > category.module > ... > product barrel > this file; a dependency-free leaf
import { CATEGORY_TREE_LOCK_KEY } from '../category/category-locks';

/**
 * Interactive-transaction budget for the bulk colour write (TASK-487). See the
 * note at the end of {@link ProductRepository.setColorMany}.
 */
const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;

/**
 * Interactive-transaction budget of a write that files a product under a category
 * (TASK-1772). It waits on the category tree lock, and lock waits count against
 * `timeout` — the same budget `CategoryRepository.deleteSubtreeWithMove` gives itself,
 * so a save queued behind a delete does not time out before the delete could.
 */
const CATEGORY_WRITE_TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;

/**
 * How long a product write waits for the category tree lock before it gives up with
 * {@link ProductCategoryBusyError} (a 409 the admin can retry). Set as Postgres
 * `lock_timeout` for the lock statement only: the interactive-transaction `timeout`
 * does NOT cut a statement short — a save stuck behind a long tree operation would
 * keep waiting for as long as the holder holds the key, and only then fail its commit
 * with `P2028` (measured). Well inside {@link CATEGORY_WRITE_TX_OPTIONS}' 15 s.
 */
const CATEGORY_LOCK_TIMEOUT = '5s';

/**
 * Did this Prisma error come from Postgres giving up on a lock wait (`55P03`,
 * `lock_not_available` — what `lock_timeout` raises)? A raw statement fails as `P2010`;
 * through the pg driver adapter the SQLSTATE sits in `meta.driverAdapterError.cause`,
 * without it in `meta.code` — both are read.
 */
function isLockTimeout(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2010') {
    return false;
  }
  const meta = (error.meta ?? {}) as {
    code?: unknown;
    driverAdapterError?: { cause?: { code?: unknown; originalCode?: unknown } };
  };
  const cause = meta.driverAdapterError?.cause;
  return [meta.code, cause?.code, cause?.originalCode].includes('55P03');
}

/**
 * A category-filing write's transaction outlived its budget (`P2028`) — the only thing
 * that runs long in these short transactions is the wait for the tree lock — or its
 * lock wait timed out: either way the tree is busy, not broken. Re-thrown as
 * {@link ProductCategoryBusyError}; anything else passes through untouched.
 */
function rethrowCategoryBusy(error: unknown): never {
  if (
    isLockTimeout(error) ||
    (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2028')
  ) {
    throw new ProductCategoryBusyError();
  }
  throw error;
}

/**
 * Slugs of a rename being persisted by this update — when present, the write
 * additionally records a 301 redirect `oldSlug → newSlug` in the SlugRedirect
 * ledger, atomically with the product update (TASK-285-G). The service passes
 * it only when the product was publicly visible (active) before the write
 * (plan 147 §Design Decision 3).
 */
export interface SlugRenameInput {
  oldSlug: string;
  newSlug: string;
}

/**
 * Raised by {@link ProductRepository.setActiveMany} when the batch names a
 * product that does not exist (or is soft-deleted), so the transaction rolls
 * back instead of half-applying.
 *
 * A domain error rather than a `NotFoundException`: repositories do not speak
 * HTTP in this codebase. `ProductService` maps it — the same split the category
 * module makes with `CategoryNotFoundError` (`category.errors.ts`), kept local
 * here because it is the product module's only one and a whole error hierarchy
 * for it would be ceremony.
 */
/**
 * Raised by {@link ProductRepository.setGroupMany} when the destination variant
 * group does not exist (TASK-423).
 *
 * A domain error, not a `NotFoundException` — repositories here do not speak
 * HTTP; `ProductService` maps it. Its job is to turn what would otherwise be a
 * Prisma foreign-key violation (a 500) into the 404 it plainly is.
 */
export class ProductGroupNotFoundError extends Error {
  constructor(readonly groupId: string) {
    super(`Unknown product group id: ${groupId}`);
    this.name = 'ProductGroupNotFoundError';
  }
}

/** The category link the publish state names when it hides a product (TASK-2573/2574). */
const PUBLISH_CATEGORY_SELECT = {
  id: true,
  name: true,
  isActive: true,
  ancestorsActive: true,
  parentId: true,
  deletedAt: true,
} as const satisfies Prisma.CategorySelect;

export interface PublishCategoryFacts {
  id: string;
  name: string;
  isActive: boolean;
  ancestorsActive: boolean;
  parentId: string | null;
  deletedAt: Date | null;
}

/** One product as the publish-readiness rule sees it (TASK-2573). */
export interface ProductPublishFacts {
  id: string;
  name: string;
  categoryId: string;
  price: Prisma.Decimal;
  imageCount: number;
  category: PublishCategoryFacts;
}

export class ProductsNotFoundError extends Error {
  constructor(readonly missingIds: string[]) {
    super(`Unknown product id(s): ${missingIds.join(', ')}`);
    this.name = 'ProductsNotFoundError';
  }
}

/**
 * Parameters for paginated product queries with filtering.
 *
 * The narrowing half lives in {@link ProductListWhereParams} (TASK-489) — it is
 * shared verbatim with the facet counters, so the listing and the numbers next
 * to the facet values can never describe two different slices of the catalogue.
 * What is left here is what only a PAGE needs: pagination and ordering.
 */
export interface FindAllParams extends ProductListWhereParams {
  page: number;
  limit: number;
  /**
   * Push everything out of stock behind everything in stock, ahead of the
   * requested sort (TASK-362). Set on the PUBLIC listing only: a shopper sorting
   * by price still wants the things they can actually buy first, whereas the
   * admin is often looking for exactly the zero-stock rows and must not have
   * them shuffled to the back.
   */
  inStockFirst?: boolean;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

/**
 * Brand summary joined onto product read rows (TASK-189). Nested on list/detail
 * responses so the storefront can surface the manufacturer.
 */
export interface ProductBrandSummary {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
}

/** Prisma select for the joined brand summary — shared by every read include. */
const BRAND_SUMMARY_SELECT = { id: true, name: true, slug: true, logo: true } as const;

/** A product row with its brand summary joined in — the shared list read shape. */
type ProductWithBrand = Product & { brand: ProductBrandSummary | null };

/**
 * Allowed fields for creating a product.
 */
export interface CreateProductInput {
  name: string;
  slug?: string;
  description?: string | null;
  price: number;
  compareAtPrice?: number | null;
  sku?: string | null;
  stock?: number;
  categoryId: string;
  groupId?: string | null;
  brandId?: string | null;
  attributes?: Record<string, string> | null;
  positionOrder?: number;
  isActive?: boolean;
  metaTitle?: string | null;
  metaDescription?: string | null;
  keywords?: string[];
  ogImage?: string | null;
}

/**
 * Allowed fields for updating a product.
 * Only provided fields will be updated.
 */
export interface UpdateProductInput {
  name?: string;
  slug?: string;
  description?: string | null;
  price?: number;
  compareAtPrice?: number | null;
  sku?: string | null;
  stock?: number;
  /**
   * TASK-2704: the stock the admin form loaded. Guards a `stock` write made under a
   * version (`update`'s `expectedUpdatedAt`); never written, ignored without `stock`.
   */
  expectedStock?: number;
  categoryId?: string;
  groupId?: string | null;
  brandId?: string | null;
  attributes?: Record<string, string> | null;
  positionOrder?: number;
  isActive?: boolean;
  metaTitle?: string | null;
  metaDescription?: string | null;
  /** Absent leaves the stored tags alone; `[]` clears them (TASK-437). */
  keywords?: string[];
  ogImage?: string | null;
}

/**
 * Aggregated rating for a product — every rating that COUNTS, whatever became of
 * the text beside it. `ratingAverage` is null when the product has no counting
 * ratings.
 *
 * Not "approved-review": since TASK-585 a rating needs no moderator, and the
 * predicate is `COUNTS_TOWARD_RATING` (`ratingVisible` alone). The distinction is
 * worth spelling out here because this docblock is what the next person reads
 * before deciding whether the aggregate should also consult `textStatus` — and
 * adding that arm to one of the two repositories is exactly how the same product
 * ends up showing two different scores one click apart.
 */
export interface ProductRating {
  ratingAverage: number | null;
  ratingCount: number;
}

/**
 * Source shape for building a Meilisearch document (TASK-075). Carries the
 * public-safe fields a result/suggestion card needs — category name + primary
 * image are joined in so the search index is self-contained. `price` stays a
 * Prisma Decimal here; the search service converts it to a number for the index.
 */
export interface ProductIndexSource {
  id: string;
  name: string;
  description: string | null;
  price: { toString(): string };
  compareAtPrice: { toString(): string } | null;
  slug: string;
  /**
   * Article number (TASK-522), or null when the product has none. Indexed so the
   * engine answers a partial code or a code inside a phrase; the exact-code
   * pre-pass in `SearchService` still owns a whole-code query.
   */
  sku: string | null;
  /**
   * Admin-curated tags (TASK-437) — the words a shopper types that the name and
   * description do not contain. Indexed and searchable since TASK-558; empty
   * when the admin set none.
   */
  keywords: string[];
  categoryId: string;
  categoryName: string;
  /** Manufacturer id/name joined for the search brand facet (TASK-189). */
  brandId: string | null;
  brandName: string | null;
  primaryImageUrl: string | null;
  blurDataUrl: string | null;
  stock: number;
  isActive: boolean;
  createdAt: Date;
  /** Compatible device-model ids for the Meilisearch `deviceModelIds` facet (TASK-190). */
  deviceModelIds: string[];
}

/**
 * Primary image shape attached to list rows (and used by the detail include).
 */
export interface PrimaryImage {
  id: string;
  url: string;
  alt: string | null;
  blurDataUrl: string | null;
  sortOrder: number;
  isPrimary: boolean;
}

/**
 * A lightweight active sibling position used to build a product's variant
 * summary on the list response (TASK-077): distinct colours, advertised "from"
 * price, and the default (cheapest) variant for quick-add.
 */
export interface VariantSiblingLite {
  id: string;
  slug: string;
  price: { toString(): string };
  attributes: unknown;
  stock: number;
  positionOrder: number;
}

/**
 * Result of a paginated product query. Each product is enriched with its
 * rating aggregate (for star ratings — every rating that counts, not only the
 * ones whose text was approved), its primary image (for cards),
 * and the active sibling positions of its variant group (for the variant
 * summary). `variantSiblings` is absent for standalone products (no group).
 */
export interface PaginatedProductsResult {
  products: (Product &
    ProductRating & {
      brand: ProductBrandSummary | null;
      primaryImage: PrimaryImage | null;
      variantSiblings?: VariantSiblingLite[];
    })[];
  total: number;
}

/**
 * A sibling position in the same group (TASK-142): another buyable Product row
 * the PDP can navigate to when the shopper changes an attribute axis.
 */
export interface SiblingPosition {
  id: string;
  slug: string;
  name: string;
  price: { toString(): string };
  attributes: unknown;
  stock: number;
  isActive: boolean;
  positionOrder: number;
}

/**
 * The group a position belongs to, with its attribute axes and sibling
 * positions, used to render the PDP's attribute selectors and cross-navigation.
 */
export interface ProductGroupRelation {
  id: string;
  name: string;
  axes: Array<{ name: string; sortOrder: number }>;
  positions: SiblingPosition[];
}

/**
 * Product with related category, group (siblings + axes), and images.
 * Used for the product detail endpoint.
 */
export interface ProductWithRelations {
  product: Product &
    ProductRating & {
      category: { id: string; name: string; slug: string };
      brand: ProductBrandSummary | null;
      group: ProductGroupRelation | null;
      images: Array<{
        id: string;
        url: string;
        alt: string | null;
        blurDataUrl: string | null;
        sortOrder: number;
        isPrimary: boolean;
      }>;
      // Structured spec values joined with their definition (TASK-191), for the
      // PDP "Характеристики" table + highlights hydration.
      specValues: Array<{
        value: string;
        definition: {
          key: string;
          label: string;
          type: AttributeType;
          unit: string | null;
          isFilterable: boolean;
          sortOrder: number;
        };
      }>;
    };
}

@Injectable()
export class ProductRepository {
  private readonly logger = new Logger(ProductRepository.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly slugRedirectRepository: SlugRedirectRepository,
  ) {}

  /**
   * Aggregate ratings for a set of products in a single query. Returns a map keyed
   * by product id; products nobody has rated are absent from the map (callers
   * default them to `{ null, 0 }`).
   *
   * The filter is {@link COUNTS_TOWARD_RATING}, imported rather than written out,
   * because `ReviewRepository.aggregate` asks the identical question for the PDP's
   * reviews tab — one click from these cards. See that constant for why the flag is
   * denormalised instead of joined.
   */
  private async getRatingsByProductId(productIds: string[]): Promise<Map<string, ProductRating>> {
    if (productIds.length === 0) {
      return new Map();
    }
    const groups = await this.prisma.review.groupBy({
      by: ['productId'],
      where: { productId: { in: productIds }, ...COUNTS_TOWARD_RATING },
      _avg: { rating: true },
      _count: { rating: true },
    });
    return new Map(
      groups.map((g) => [
        g.productId,
        { ratingAverage: g._avg.rating, ratingCount: g._count.rating },
      ]),
    );
  }

  /**
   * Find a product by ID.
   * Returns the product record or null if not found.
   *
   * Excludes soft-deleted products (`deletedAt IS NOT NULL`). `findFirst` is
   * used instead of `findUnique` because the `deletedAt: null` guard is not part
   * of a unique index.
   */
  findById(id: string): Promise<(Product & { brand: ProductBrandSummary | null }) | null> {
    return this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      include: { brand: { select: BRAND_SUMMARY_SELECT } },
    });
  }

  /**
   * What the publish-readiness rule and the publish state judge (TASK-2573), for
   * the named live products — soft-deleted and unknown ids are simply absent, so
   * the caller can tell which ids it asked for that do not exist.
   */
  async findPublishFacts(ids: string[]): Promise<ProductPublishFacts[]> {
    const rows = await this.prisma.product.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: {
        id: true,
        name: true,
        categoryId: true,
        price: true,
        _count: { select: { images: true } },
        category: { select: PUBLISH_CATEGORY_SELECT },
      },
    });
    return rows.map(({ _count, ...row }) => ({ ...row, imageCount: _count.images }));
  }

  /**
   * Find a product by id as a SHOPPER may see it (TASK-781): on sale, not
   * deleted, in an active category — {@link PUBLIC_PRODUCT_WHERE}. A draft, a
   * withdrawn product or one in a hidden category resolves to null, exactly like
   * an id that never existed, so a public route built on it cannot be used as an
   * existence oracle for hidden positions (nor leak their prices).
   *
   * {@link findById} stays the admin read: it returns drafts on purpose.
   */
  findPublicById(id: string): Promise<(Product & { brand: ProductBrandSummary | null }) | null> {
    return this.prisma.product.findFirst({
      where: { id, ...PUBLIC_PRODUCT_WHERE },
      include: { brand: { select: BRAND_SUMMARY_SELECT } },
    });
  }

  /**
   * Find a product by slug.
   * Returns the product record or null if not found. Excludes soft-deleted rows.
   */
  findBySlug(slug: string): Promise<Product | null> {
    return this.prisma.product.findFirst({ where: { slug, deletedAt: null } });
  }

  /**
   * Find a product by SKU.
   * Returns the product record or null if not found. Excludes soft-deleted rows.
   */
  findBySku(sku: string): Promise<Product | null> {
    return this.prisma.product.findFirst({ where: { sku, deletedAt: null } });
  }

  /**
   * Find the ONE product an article number names, ignoring case (TASK-542) —
   * the search pre-pass, where a shopper typing `ip15-1` means `IP15-1`. The
   * Postgres full-text fallback's `contains` already ignores case, so a
   * case-sensitive lookup here made the answer depend on whether Meilisearch
   * was up (the engine indexes `sku` since TASK-522, but only this lookup
   * answers a whole code with exactly one position).
   *
   * `sku` is unique only case-SENSITIVELY, so two positions may differ by case
   * alone. The exact-case one wins; with no exact spelling and more than one
   * case-variant, the code names no single position and this answers `null`,
   * letting search fall through to full text, which lists them all.
   *
   * Excludes soft-deleted rows; visibility is the caller's re-read (the card
   * read gates on {@link PUBLIC_PRODUCT_WHERE}). Admin uniqueness checks keep
   * using the case-sensitive {@link findBySku}, matching the database constraint.
   *
   * Prisma compiles an insensitive `equals` to `ILIKE`, so `_` and `%` in the
   * code would be wildcards (`ab_1` matching `AB-1`); they and the escape
   * character are escaped first. The integration spec pins this against a real
   * Postgres, so a Prisma change in how it compiles the filter fails loudly.
   */
  async findBySkuIgnoringCase(sku: string): Promise<Product | null> {
    const exact = await this.prisma.product.findFirst({ where: { sku, deletedAt: null } });
    if (exact) return exact;

    const variants = await this.prisma.product.findMany({
      where: {
        sku: { equals: sku.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' },
        deletedAt: null,
      },
      take: 2,
    });
    return variants.length === 1 ? variants[0] : null;
  }

  /**
   * Find a product position by slug with its category, group (sibling positions
   * + attribute axes), and images. Used for the public product detail endpoint.
   * Excludes soft-deleted rows. Sibling positions are the other active,
   * non-deleted positions in the same group, ordered by `positionOrder`
   * (TASK-142).
   *
   * @param slug - the product slug to look up.
   * @param options.activeOnly - when `true` (the default), only products that are
   *   ON SALE are returned — the product itself must be active AND so must its
   *   category (TASK-297), since deactivating a category withdraws its products.
   *   Either way the public PDP surfaces a 404 (TASK-145). Pass `false` to bypass
   *   both filters for staff preview of withdrawn products (TASK-155);
   *   soft-deleted rows remain excluded regardless.
   *
   * The sibling positions are ALWAYS filtered by {@link PUBLIC_PRODUCT_WHERE},
   * preview or not (TASK-782): the variant switcher links to them, and a sibling
   * whose category was withdrawn is a link to a 404. The preview shows what the
   * storefront will show, so it gets the same list.
   */
  async findBySlugWithRelations(
    slug: string,
    options?: { activeOnly?: boolean },
  ): Promise<ProductWithRelations['product'] | null> {
    const product = await this.prisma.product.findFirst({
      where:
        (options?.activeOnly ?? true)
          ? { slug, ...PUBLIC_PRODUCT_WHERE }
          : { slug, deletedAt: null },
      include: {
        category: {
          select: { id: true, name: true, slug: true },
        },
        brand: { select: BRAND_SUMMARY_SELECT },
        group: {
          include: {
            axes: {
              orderBy: { sortOrder: 'asc' },
              select: { name: true, sortOrder: true },
            },
            positions: {
              where: PUBLIC_PRODUCT_WHERE,
              orderBy: { positionOrder: 'asc' },
              select: {
                id: true,
                slug: true,
                name: true,
                price: true,
                attributes: true,
                stock: true,
                isActive: true,
                positionOrder: true,
              },
            },
          },
        },
        images: {
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            url: true,
            alt: true,
            blurDataUrl: true,
            sortOrder: true,
            isPrimary: true,
          },
        },
        specValues: {
          orderBy: [{ definition: { sortOrder: 'asc' } }, { definition: { label: 'asc' } }],
          select: {
            value: true,
            definition: {
              select: {
                key: true,
                label: true,
                type: true,
                unit: true,
                isFilterable: true,
                sortOrder: true,
              },
            },
          },
        },
      },
    });

    if (!product) {
      return null;
    }

    const ratings = await this.getRatingsByProductId([product.id]);
    const rating = ratings.get(product.id);
    const { group, ...rest } = product;
    return {
      ...rest,
      group: group
        ? { id: group.id, name: group.name, axes: group.axes, positions: group.positions }
        : null,
      ratingAverage: rating?.ratingAverage ?? null,
      ratingCount: rating?.ratingCount ?? 0,
    };
  }

  /**
   * Find all products with pagination and optional filtering.
   * Supports filtering by category, active status, price range,
   * and text search across name and description fields.
   *
   * Returns the paginated product list and total count for pagination metadata.
   */
  async findAll(params: FindAllParams): Promise<PaginatedProductsResult> {
    const { page, limit, sortBy = 'createdAt', sortOrder = 'desc' } = params;
    const skip = (page - 1) * limit;

    // The narrowing half of the query is built by the SHARED listing
    // where-builder (TASK-489) — the same one the facet counters run, so a
    // «Силікон (12)» can never lead to a page of eight. Only the on-sale ids,
    // the one filter that needs a round trip of its own, are resolved here and
    // handed to it.
    const where = buildProductListWhere(
      params,
      params.onSale ? await this.getOnSaleProductIds() : undefined,
    );

    // Bestselling (TASK-164) ranks by an aggregate over PAID order items rather
    // than a scalar column, so it takes a dedicated ranking path; every other
    // sort maps to a plain column order.
    const { products, total } =
      sortBy === 'bestselling'
        ? await this.findPageByBestselling(where, skip, limit)
        : await this.findPageByColumn(where, skip, limit, sortBy, sortOrder, params.inStockFirst);

    const enriched = await this.enrichProducts(products);
    return { products: enriched, total };
  }

  /**
   * Ids of every product currently on sale — `compareAtPrice` set AND strictly
   * greater than `price` (TASK-179). A raw query because Prisma's typed `where`
   * can't compare two columns of the same row. Queries the real snake_case
   * table/columns (`products` / `compare_at_price` / `price`). No
   * `deleted_at`/`is_active` guard here: the caller ANDs these ids into the
   * outer `where`, which already enforces both — a soft-deleted or inactive
   * on-sale row simply intersects to nothing.
   */
  private async getOnSaleProductIds(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>(ON_SALE_PRODUCT_IDS_SQL);
    return rows.map((row) => row.id);
  }

  /** Standard column-ordered page (createdAt / price / name / stock / deletedAt). */
  private async findPageByColumn(
    where: Prisma.ProductWhereInput,
    skip: number,
    limit: number,
    sortBy: string | undefined,
    sortOrder: 'asc' | 'desc',
    inStockFirst = false,
  ): Promise<{ products: ProductWithBrand[]; total: number }> {
    const allowedSortFields: Record<string, string> = {
      createdAt: 'createdAt',
      price: 'price',
      name: 'name',
      // Admin "Вільно" sort by available stock (TASK-254).
      stock: 'stock',
      // Admin «Видалені»: the moment of deletion (TASK-656). Only the service's
      // tombstone path sends it — every live row's `deletedAt` is NULL.
      deletedAt: 'deletedAt',
    };
    const sortField = allowedSortFields[sortBy ?? 'createdAt'];
    if (!sortField) {
      this.logger.warn(`Invalid sort field: ${sortBy}, falling back to createdAt`);
    }
    const effectiveSortField = sortField ?? 'createdAt';

    // `id` is always the last key. None of the sortable columns is unique: an
    // import writes many products with the same `createdAt`, a price list
    // repeats prices, and `stock` repeats constantly. Postgres is free to
    // return tied rows in a different order on every query, so paginating over
    // an unstable ordering makes a product appear on two pages and another on
    // none — with the totals still adding up, so nothing looks wrong until
    // someone counts. Same defect this wave fixed in `user.repository.ts`
    // (plan 168 §10.4).
    const orderBy: Prisma.ProductOrderByWithRelationInput[] = [
      { [effectiveSortField]: sortOrder },
      { id: 'asc' },
    ];

    // Partition only when the slice still HAS two sides (TASK-830). A filter
    // that already constrains `stock` — the storefront «Тільки в наявності»
    // (`inStock` ⇒ `stock > 0`) or the admin restock worklist (`outOfStock`) —
    // leaves exactly one partition. Partitioning anyway rebuilt the tail with
    // its own `stock: { lte: 0 }`, which REPLACED the filter's `stock: { gt: 0 }`
    // instead of narrowing it, so every page short of a full in-stock page was
    // topped up with sold-out products and the checkbox «did nothing»
    // (SF-CAT-13).
    if (inStockFirst && where.stock === undefined) {
      return this.findPageInStockFirst(where, skip, limit, orderBy);
    }

    const [products, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: { brand: { select: BRAND_SUMMARY_SELECT } },
      }),
      this.prisma.product.count({ where }),
    ]);
    return { products, total };
  }

  /**
   * The same page, but with everything out of stock pushed behind everything in
   * stock (TASK-362).
   *
   * Prisma cannot order by an expression, and ordering by `stock` itself is not
   * the same thing — that would rank a product with 100 units above one with 5,
   * reshuffling the whole catalogue instead of just moving the zeroes to the
   * end. So the page is assembled from two independently-ordered partitions,
   * which also keeps each partition's ordering as stable as the single-query
   * path above.
   *
   * Requesting a page wholly inside one partition costs the same two queries as
   * before; only a page that straddles the boundary needs a third.
   *
   * Precondition: `where` does not constrain `stock` itself — both partitions
   * set that key and would overwrite the caller's (the guard in
   * {@link findPageByColumn}, TASK-830).
   */
  private async findPageInStockFirst(
    where: Prisma.ProductWhereInput,
    skip: number,
    limit: number,
    orderBy: Prisma.ProductOrderByWithRelationInput[],
  ): Promise<{ products: ProductWithBrand[]; total: number }> {
    const inStockWhere: Prisma.ProductWhereInput = { ...where, stock: { gt: 0 } };
    const outOfStockWhere: Prisma.ProductWhereInput = { ...where, stock: { lte: 0 } };
    const include = { brand: { select: BRAND_SUMMARY_SELECT } };

    const [inStockTotal, total] = await Promise.all([
      this.prisma.product.count({ where: inStockWhere }),
      this.prisma.product.count({ where }),
    ]);

    // Entirely past the in-stock partition: page the remainder directly.
    if (skip >= inStockTotal) {
      const products = await this.prisma.product.findMany({
        where: outOfStockWhere,
        skip: skip - inStockTotal,
        take: limit,
        orderBy,
        include,
      });
      return { products, total };
    }

    const inStock = await this.prisma.product.findMany({
      where: inStockWhere,
      skip,
      take: limit,
      orderBy,
      include,
    });

    // Entirely inside the in-stock partition.
    if (inStock.length === limit) {
      return { products: inStock, total };
    }

    // Straddling the boundary: top the page up from the start of the tail.
    const tail = await this.prisma.product.findMany({
      where: outOfStockWhere,
      take: limit - inStock.length,
      orderBy,
      include,
    });
    return { products: [...inStock, ...tail], total };
  }

  /**
   * Bestselling page (TASK-164): rank the whole filtered candidate set by units
   * sold across PAID orders, then page in memory. Zero-sales products remain in
   * the list (newest-first tail) so the full catalogue stays browsable. `total`
   * is the filtered candidate count, so pagination metadata is unaffected by the
   * ranking.
   */
  private async findPageByBestselling(
    where: Prisma.ProductWhereInput,
    skip: number,
    limit: number,
  ): Promise<{ products: ProductWithBrand[]; total: number }> {
    const candidates = await this.prisma.product.findMany({
      where,
      select: { id: true, createdAt: true },
    });
    const unitsSold = await this.getUnitsSoldByProductId(candidates.map((c) => c.id));
    const rankedIds = rankProductIdsBySales(candidates, unitsSold);
    const pageIds = rankedIds.slice(skip, skip + limit);

    const rows = await this.prisma.product.findMany({
      where: { id: { in: pageIds } },
      include: { brand: { select: BRAND_SUMMARY_SELECT } },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const products = pageIds
      .map((id) => byId.get(id))
      .filter((product): product is ProductWithBrand => product != null);
    return { products, total: candidates.length };
  }

  /**
   * Sum sold quantity per product across PAID, non-deleted orders (TASK-164).
   * Restricted to the supplied candidate ids so the aggregate never scans the
   * whole order history. Products with no PAID sales are simply absent from the
   * returned map (treated as zero by the ranking).
   */
  private async getUnitsSoldByProductId(productIds: string[]): Promise<Map<string, number>> {
    if (productIds.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.orderItem.groupBy({
      by: ['productId'],
      where: {
        productId: { in: productIds },
        order: { paymentStatus: PaymentStatus.PAID, deletedAt: null },
      },
      _sum: { quantity: true },
    });
    const map = new Map<string, number>();
    for (const row of rows) {
      map.set(row.productId, row._sum.quantity ?? 0);
    }
    return map;
  }

  /**
   * Reserved (still-held) quantity per product — Σ `OrderItem.quantity` across
   * orders whose status is in {@link PRE_SHIPMENT_STATUSES} (PENDING / CONFIRMED
   * / PROCESSING) and that are not soft-deleted (TASK-254). This is the derived
   * "units tied up in unshipped orders" figure the admin panel surfaces as
   * «Резерв»; `stock` already had these units subtracted at order creation, so
   * physical = stock + reserved.
   *
   * Sibling of {@link getUnitsSoldByProductId} — same empty-input short-circuit,
   * same "absent from the map ⇒ zero" contract. No `restockedAt` filter is
   * needed: a live pre-shipment order never carries `restockedAt` (only a
   * CANCELLED order can, and `revive` clears it back to null), so a revived
   * order counts identically to any other live one — exactly correct.
   */
  async getReservedQtyByProductId(productIds: string[]): Promise<Map<string, number>> {
    if (productIds.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.orderItem.groupBy({
      by: ['productId'],
      where: {
        productId: { in: productIds },
        order: { status: { in: [...PRE_SHIPMENT_STATUSES] }, deletedAt: null },
      },
      _sum: { quantity: true },
    });
    const map = new Map<string, number>();
    for (const row of rows) {
      map.set(row.productId, row._sum.quantity ?? 0);
    }
    return map;
  }

  /**
   * Attach ratings, primary image and variant siblings to a page of products.
   * The ONE card hydration (TASK-814): shared by every listing sort path and by
   * {@link findByIdsForCards}. Runs the three lookups in one batched pass to
   * avoid N+1 queries.
   */
  private async enrichProducts(products: ProductWithBrand[]) {
    const productIds = products.map((p) => p.id);
    const groupIds = [
      ...new Set(products.map((p) => p.groupId).filter((id): id is string => id != null)),
    ];
    const [ratings, primaryImages, variantSiblings] = await Promise.all([
      this.getRatingsByProductId(productIds),
      this.getPrimaryImagesByProductId(productIds),
      this.getVariantSiblingsByGroupId(groupIds),
    ]);
    return products.map((product) => {
      const rating = ratings.get(product.id);
      return {
        ...product,
        ratingAverage: rating?.ratingAverage ?? null,
        ratingCount: rating?.ratingCount ?? 0,
        primaryImage: primaryImages.get(product.id) ?? null,
        variantSiblings: product.groupId ? (variantSiblings.get(product.groupId) ?? []) : undefined,
      };
    });
  }

  /**
   * Resolve the primary image for a set of products in a single query (no N+1).
   * Prefers the `isPrimary` image, falling back to the lowest `sortOrder`.
   * Returns a Map keyed by productId; products without images are absent.
   */
  private async getPrimaryImagesByProductId(
    productIds: string[],
  ): Promise<Map<string, PrimaryImage>> {
    if (productIds.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.productImage.findMany({
      where: { productId: { in: productIds } },
      orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
      select: {
        id: true,
        productId: true,
        url: true,
        alt: true,
        blurDataUrl: true,
        sortOrder: true,
        isPrimary: true,
      },
    });
    const map = new Map<string, PrimaryImage>();
    for (const row of rows) {
      if (!map.has(row.productId)) {
        const { productId, ...image } = row;
        map.set(productId, image);
      }
    }
    return map;
  }

  /**
   * Fetch the active sibling positions for a set of variant groups in a single
   * query (no N+1), keyed by groupId. Only active, non-deleted positions are
   * returned — these drive the list-card variant summary (colours, "from" price,
   * default quick-add variant). Groups with no active positions are absent.
   */
  private async getVariantSiblingsByGroupId(
    groupIds: string[],
  ): Promise<Map<string, VariantSiblingLite[]>> {
    if (groupIds.length === 0) {
      return new Map();
    }
    const rows = await this.prisma.product.findMany({
      where: { groupId: { in: groupIds }, ...PUBLIC_PRODUCT_WHERE },
      orderBy: { positionOrder: 'asc' },
      select: {
        id: true,
        slug: true,
        groupId: true,
        price: true,
        attributes: true,
        stock: true,
        positionOrder: true,
      },
    });
    const map = new Map<string, VariantSiblingLite[]>();
    for (const row of rows) {
      if (row.groupId == null) {
        continue;
      }
      const { groupId, ...sibling } = row;
      const bucket = map.get(groupId);
      if (bucket) {
        bucket.push(sibling);
      } else {
        map.set(groupId, [sibling]);
      }
    }
    return map;
  }

  /**
   * Enrich a set of products by id for card rendering (TASK-075 search-results
   * hydration). Meilisearch returns the matching ids ranked by relevance; this
   * loads the full active, non-deleted products with the same rating / primary
   * image / variant-sibling enrichment as {@link findAll}. Order is NOT
   * preserved here — the caller reorders by the Meili hit order.
   *
   * PUBLIC-ONLY (search results, the «Ви переглядали» rail), so products of a
   * DEACTIVATED category are dropped (TASK-297). This is also the backstop that
   * keeps a stale Meilisearch document — one whose category was withdrawn while
   * the engine was down — from ever rendering as a card.
   */
  async findByIdsForCards(ids: string[]): Promise<PaginatedProductsResult['products']> {
    if (ids.length === 0) {
      return [];
    }
    const products = await this.prisma.product.findMany({
      where: { id: { in: ids }, ...PUBLIC_PRODUCT_WHERE },
      include: { brand: { select: BRAND_SUMMARY_SELECT } },
    });
    // One hydration for every card (TASK-814): this used to be a copy of
    // enrichProducts, so a field added to the listing never reached search
    // results, «Ви переглядали» or the manual carousels.
    return this.enrichProducts(products);
  }

  /**
   * Resolve the ids of every active, non-deleted product filed DIRECTLY in any of
   * the given categories (TASK-291, plan 158 §3.13.2). The caller (the search
   * subtree-indexer) expands each moved category root into its full subtree first,
   * so a plain `categoryId IN (...)` is the correct membership test here.
   *
   * Inactive / soft-deleted products are excluded: they are not in the search index,
   * so re-indexing them would only issue a redundant delete.
   *
   * NOTE (TASK-297): the CATEGORY's own `isActive` is deliberately NOT filtered here.
   * These ids are the re-index WORK LIST, not a visibility query — when a category is
   * deactivated, it is precisely its still-active products that must be pushed through
   * `indexProduct` so `findOneForIndex` can resolve them to null and evict their
   * documents. Filtering them out here would leave them indexed forever.
   */
  async findIdsByCategoryIds(categoryIds: string[]): Promise<string[]> {
    if (categoryIds.length === 0) {
      return [];
    }

    const rows = await this.prisma.product.findMany({
      where: { categoryId: { in: categoryIds }, isActive: true, deletedAt: null },
      select: { id: true },
    });

    return rows.map((row) => row.id);
  }

  /**
   * Load a single active, non-deleted product as a search-index source
   * (TASK-075). Joins the category name + primary image so the built document is
   * self-contained. Returns null when the product is missing, soft-deleted,
   * deactivated, or filed in a DEACTIVATED category (TASK-297) — the search
   * service then removes it from the index instead.
   *
   * That null return IS the category-deactivation de-indexing mechanism: the
   * category status change re-indexes its subtree's products (`afterStatusChange`
   * → `CategorySubtreeIndexer`), each of which lands here, resolves to null, and
   * is deleted from the index. Re-activating the category re-indexes them the
   * same way. No separate de-index path exists — do not add one.
   */
  async findOneForIndex(id: string): Promise<ProductIndexSource | null> {
    const product = await this.prisma.product.findFirst({
      where: { id, ...PUBLIC_PRODUCT_WHERE },
      include: {
        category: { select: { name: true } },
        brand: { select: { name: true } },
        images: {
          orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
          take: 1,
          select: { url: true, blurDataUrl: true },
        },
        deviceCompat: { select: { deviceModelId: true } },
      },
    });
    return product ? this.toIndexSource(product) : null;
  }

  /**
   * Batch-pull active, non-deleted products as search-index sources (TASK-075
   * `reindexAll`). Ordered by `createdAt` for a stable pagination cursor.
   * Products of a deactivated category are excluded, so a full reindex rebuilds
   * exactly the on-sale catalogue (TASK-297) — same predicate as
   * {@link findOneForIndex}, which is what keeps incremental and full indexing
   * from disagreeing.
   */
  async findManyForIndex(skip: number, take: number): Promise<{ items: ProductIndexSource[] }> {
    const rows = await this.prisma.product.findMany({
      where: PUBLIC_PRODUCT_WHERE,
      orderBy: { createdAt: 'asc' },
      skip,
      take,
      include: {
        category: { select: { name: true } },
        brand: { select: { name: true } },
        images: {
          orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
          take: 1,
          select: { url: true, blurDataUrl: true },
        },
        deviceCompat: { select: { deviceModelId: true } },
      },
    });
    return { items: rows.map((row) => this.toIndexSource(row)) };
  }

  /** Map a Prisma product (with category + primary image joined) to an index source. */
  private toIndexSource(
    product: Product & {
      category: { name: string } | null;
      brand: { name: string } | null;
      images: Array<{ url: string; blurDataUrl: string | null }>;
      deviceCompat: Array<{ deviceModelId: string }>;
    },
  ): ProductIndexSource {
    const image = product.images[0];
    return {
      id: product.id,
      name: product.name,
      description: product.description,
      price: product.price,
      compareAtPrice: product.compareAtPrice,
      slug: product.slug,
      sku: product.sku,
      keywords: product.keywords ?? [],
      categoryId: product.categoryId,
      categoryName: product.category?.name ?? '',
      brandId: product.brandId,
      brandName: product.brand?.name ?? null,
      primaryImageUrl: image?.url ?? null,
      blurDataUrl: image?.blurDataUrl ?? null,
      stock: product.stock,
      isActive: product.isActive,
      createdAt: product.createdAt,
      deviceModelIds: product.deviceCompat.map((c) => c.deviceModelId),
    };
  }

  /**
   * Create a new product.
   * Slug is required — the service must generate it if not provided by the client.
   * Returns the created product record.
   *
   * Invariant I1 (TASK-1772): the category is re-checked under the category tree lock in
   * the same transaction as the insert — see {@link ProductRepository.lockLiveCategory}.
   * A deleted (or missing) category throws {@link ProductCategoryGoneError}; a tree lock
   * held past the wait throws {@link ProductCategoryBusyError}; nothing is written.
   */
  create(data: CreateProductInput & { slug: string }): Promise<Product> {
    return this.prisma
      .$transaction(async (tx) => {
        await this.lockLiveCategory(tx, data.categoryId);
        return this.insertProduct(tx, data);
      }, CATEGORY_WRITE_TX_OPTIONS)
      .catch(rethrowCategoryBusy);
  }

  /**
   * The category check every product write that sets `categoryId` runs inside its own
   * transaction (invariant I1 — a product never points at a deleted category).
   *
   * Takes the category TREE key in SHARED mode, then reads the category. A category
   * delete holds the same key EXCLUSIVELY for its whole transaction
   * (`CategoryRepository.deleteSubtreeWithMove`), so the two cannot interleave: either
   * the delete committed first — this read (a fresh READ COMMITTED snapshot, taken after
   * the lock) sees the tombstone and throws {@link ProductCategoryGoneError} — or the
   * delete waits until this write commits and then moves the product with the rest of
   * the subtree. Shared, not exclusive: product saves only need ordering against the
   * delete, not against each other.
   */
  /**
   * Why a stock-guarded form save matched no row (TASK-2704), read inside its transaction:
   * gone → 404, edited by someone → 409 STALE_WRITE (that wins: the form reloads either
   * way), otherwise the stock moved under it → 409 STOCK_CHANGED with the stock it holds.
   */
  private async stockGuardMiss(
    tx: Prisma.TransactionClient,
    id: string,
    expectedUpdatedAt: string,
    expectedStock: number,
  ): Promise<Error> {
    const row = await tx.product.findFirst({
      where: { id, deletedAt: null },
      select: { updatedAt: true, stock: true },
    });
    if (row === null) return new NotFoundException('Product not found');
    if (row.updatedAt.getTime() !== new Date(expectedUpdatedAt).getTime()) {
      return new StaleWriteException();
    }
    if (row.stock !== expectedStock) return new ProductStockChangedException(row.stock);
    return new StaleWriteException();
  }

  private async lockLiveCategory(tx: Prisma.TransactionClient, categoryId: string): Promise<void> {
    await this.lockCategoryTree(tx);
    await this.assertCategoryLive(tx, categoryId);
  }

  /**
   * The SHARED half of {@link ProductRepository.lockLiveCategory} — take it FIRST.
   *
   * The wait is bounded: `lock_timeout` is set to {@link CATEGORY_LOCK_TIMEOUT} for the
   * lock statement alone (transaction-local, then back to the default, so the product
   * write's own row locks keep the usual behaviour). A tree operation holding the key
   * longer than that makes the save fail fast with {@link ProductCategoryBusyError} —
   * a retryable 409 — instead of hanging until a 500. The lock itself is unchanged.
   */
  private async lockCategoryTree(tx: Prisma.TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT set_config('lock_timeout', ${CATEGORY_LOCK_TIMEOUT}, true)`;
    try {
      await acquireSharedAdvisoryLocks(tx, [CATEGORY_TREE_LOCK_KEY]);
    } catch (error) {
      rethrowCategoryBusy(error);
    }
    await tx.$executeRaw`SET LOCAL lock_timeout TO DEFAULT`;
  }

  /** The read half of {@link ProductRepository.lockLiveCategory} — only under the lock. */
  private async assertCategoryLive(
    tx: Prisma.TransactionClient,
    categoryId: string,
  ): Promise<void> {
    const category = await tx.category.findFirst({
      where: { id: categoryId, deletedAt: null },
      select: { id: true },
    });
    if (!category) {
      throw new ProductCategoryGoneError();
    }
  }

  private insertProduct(
    tx: Prisma.TransactionClient,
    data: CreateProductInput & { slug: string },
  ): Promise<Product> {
    return tx.product.create({
      data: {
        name: data.name,
        slug: data.slug,
        description: data.description ?? null,
        price: data.price,
        compareAtPrice: data.compareAtPrice ?? null,
        sku: data.sku ?? null,
        stock: data.stock ?? 0,
        categoryId: data.categoryId,
        groupId: data.groupId ?? null,
        brandId: data.brandId ?? null,
        attributes: (data.attributes ?? {}) as Prisma.InputJsonValue,
        positionOrder: data.positionOrder ?? 0,
        isActive: data.isActive ?? true,
        metaTitle: data.metaTitle ?? null,
        metaDescription: data.metaDescription ?? null,
        keywords: data.keywords ?? [],
        ogImage: data.ogImage ?? null,
      },
    });
  }

  /**
   * Update a product's fields.
   * Only the fields provided in the data object will be updated.
   * Returns the updated product record.
   *
   * When `slugRename` is present (a publicly-visible product's slug is
   * changing — gated by the service on the PRE-write `isActive`, plan 147
   * §Design Decision 3), the update and the slug-redirect chain-collapse
   * write commit in ONE transaction. When absent, the behavior is the
   * pre-TASK-285 single-statement update (no transaction on the hot,
   * no-rename path).
   *
   * When `data.categoryId` is present the write runs in a transaction that first
   * re-checks the category under the category tree lock (TASK-1772, invariant I1 —
   * {@link ProductRepository.lockLiveCategory}); a deleted category throws
   * {@link ProductCategoryGoneError} and nothing is written. That covers an UNCHANGED
   * `categoryId` too: a form re-sending the category it loaded would otherwise write a
   * product a concurrent delete has just moved straight back into the tombstone. A tree
   * lock held past the wait throws {@link ProductCategoryBusyError} (nothing written).
   *
   * `expectedUpdatedAt` (TASK-2537) is the `updatedAt` the admin edit form loaded: the
   * write goes through {@link guardedUpdate}, so of two tabs saving one product the
   * later one is refused with 409 STALE_WRITE — and a product deleted meanwhile with
   * 404 — and nothing (not the slug redirect either) is written. It is the first write
   * of the transaction; only the SHARED category tree lock comes before it, keeping
   * the order a category delete takes (tree key, then product rows). `null` is for a
   * writer with no loaded form behind it (the catalog import): the plain update.
   *
   * A sale or a return does NOT move `updatedAt` (TASK-2704): orders and returns write
   * `stock` through raw SQL (`order/stock-counter.ts`), so an operator with the product
   * open is not refused for a change nobody made to the product. The form's own stock
   * edit is guarded by the stock it loaded instead: when `stock` is written under a
   * version, `expectedStock` joins the guarded WHERE, and a row whose version still
   * matches but whose stock moved is 409 {@link ProductStockChangedException} (with
   * `currentStock`). `expectedStock` without `stock` is ignored, and it is never a column.
   */
  update(
    id: string,
    data: UpdateProductInput,
    slugRename: SlugRenameInput | undefined,
    expectedUpdatedAt: string | null,
  ): Promise<Product> {
    const { attributes, expectedStock, ...rest } = data;
    const stockGuard =
      rest.stock !== undefined && expectedStock !== undefined ? expectedStock : undefined;
    const updateData: Prisma.ProductUncheckedUpdateManyInput = {
      ...rest,
      ...(attributes !== undefined
        ? { attributes: (attributes ?? {}) as Prisma.InputJsonValue }
        : {}),
    };
    const filesCategory = data.categoryId !== undefined;

    if (!slugRename && !filesCategory && expectedUpdatedAt === null) {
      return this.prisma.product.update({ where: { id }, data: updateData });
    }

    const write = this.prisma.$transaction(async (tx) => {
      if (data.categoryId !== undefined) {
        await this.lockLiveCategory(tx, data.categoryId);
      }
      let updated: Product;
      if (expectedUpdatedAt === null) {
        updated = await tx.product.update({ where: { id }, data: updateData });
      } else {
        await guardedUpdate(
          tx.product,
          {
            where: {
              id,
              deletedAt: null,
              ...(stockGuard !== undefined ? { stock: stockGuard } : {}),
            },
            expectedUpdatedAt,
          },
          updateData,
          { notFound: () => new NotFoundException('Product not found') },
        ).catch(async (error: unknown) => {
          // guardedUpdate's own diagnosis read carries the stock in its WHERE, so a moved
          // stock looks "gone" to it; re-read without it to tell the three apart.
          const missed = error instanceof NotFoundException || error instanceof StaleWriteException;
          if (stockGuard === undefined || !missed) throw error;
          throw await this.stockGuardMiss(tx, id, expectedUpdatedAt, stockGuard);
        });
        updated = await tx.product.findUniqueOrThrow({ where: { id } });
      }
      if (slugRename) {
        await this.slugRedirectRepository.recordRename(
          tx,
          SlugRedirectEntity.PRODUCT,
          slugRename.oldSlug,
          slugRename.newSlug,
        );
      }
      return updated;
    }, CATEGORY_WRITE_TX_OPTIONS);
    // Only a write that waited on the tree lock can be "busy"; a rename alone is not.
    return filesCategory ? write.catch(rethrowCategoryBusy) : write;
  }

  /**
   * Deactivate a product by setting isActive = false.
   * Returns the updated product record. See {@link setActive} for `expectedUpdatedAt`.
   */
  deactivate(id: string, expectedUpdatedAt: string | null): Promise<Product> {
    return this.setActive(id, false, expectedUpdatedAt);
  }

  /**
   * Activate a product by setting isActive = true.
   * Returns the updated product record. See {@link setActive} for `expectedUpdatedAt`.
   */
  activate(id: string, expectedUpdatedAt: string | null): Promise<Product> {
    return this.setActive(id, true, expectedUpdatedAt);
  }

  /**
   * `expectedUpdatedAt` (TASK-2673) is the `updatedAt` the list row was loaded with — the
   * same column the edit form's main section echoes (TASK-2537), so a toggle and a form
   * save refuse each other's stale copies. The write goes through {@link guardedUpdate}:
   * a stale row is 409 STALE_WRITE, a product deleted (or soft-deleted) meanwhile 404.
   * `null` is for a writer with no loaded row behind it (the catalog import hiding an
   * article that fell out of the file): the plain update.
   */
  private async setActive(
    id: string,
    isActive: boolean,
    expectedUpdatedAt: string | null,
  ): Promise<Product> {
    if (expectedUpdatedAt === null) {
      return this.prisma.product.update({ where: { id }, data: { isActive } });
    }
    return this.prisma.$transaction(async (tx) => {
      await guardedUpdate(
        tx.product,
        { where: { id, deletedAt: null }, expectedUpdatedAt },
        { isActive },
        { notFound: () => new NotFoundException('Product not found') },
      );
      return tx.product.findUniqueOrThrow({ where: { id } });
    });
  }

  /**
   * Bulk set `isActive` on exactly the named products (TASK-355).
   *
   * All-or-nothing, in one transaction: an id that does not exist — or that
   * points at a soft-deleted row, which `findMany` here excludes the same way
   * every other read does — aborts the whole batch rather than silently applying
   * the rest. A partial write would leave the operator's selection and the store
   * disagreeing with no indication of which half landed.
   *
   * Returns the updated rows (id, slug, isActive) because the service needs the
   * slug to evict each product's detail cache entry and the id to re-sync the
   * search index — the same side effects the per-row toggle performs.
   */
  async setActiveMany(
    ids: string[],
    isActive: boolean,
  ): Promise<Array<Pick<Product, 'id' | 'slug' | 'isActive'>>> {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.product.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { id: true },
      });

      if (found.length !== ids.length) {
        const known = new Set(found.map((row) => row.id));
        throw new ProductsNotFoundError(ids.filter((id) => !known.has(id)));
      }

      await tx.product.updateMany({
        where: { id: { in: ids }, deletedAt: null },
        data: { isActive },
      });

      return tx.product.findMany({
        where: { id: { in: ids } },
        select: { id: true, slug: true, isActive: true },
      });
    });
  }

  /**
   * Bulk reassign the variant group of exactly the named products (TASK-423).
   *
   * All-or-nothing, in one transaction, for the same reason {@link setActiveMany}
   * is: a half-applied grouping is worse than none, because a variant group means
   * nothing until every position in it points at the same group.
   *
   * ── Why it also returns the SIBLINGS ────────────────────────────────────────
   * A product's cached detail payload carries its `variantSiblings` — derived
   * from `groupId`. So moving X into group G changes what G's OTHER members
   * should say, and moving X out of H changes what H's remaining members should
   * say. Evicting only the rows this call wrote would leave the neighbours
   * serving a variant switcher that either omits the newcomer or still offers a
   * position that left: the one thing the operator ran this action to fix, still
   * wrong on the storefront until the TTL expires.
   *
   * Both the source groups and the destination group are therefore collected here
   * — inside the transaction, where the PRE-write `groupId` is still readable —
   * and handed back for the service to evict. (The single-product write path has
   * the same gap; it is out of TASK-423's scope and noted in the service.)
   *
   * @throws ProductsNotFoundError  when an id is unknown or soft-deleted.
   * @throws ProductGroupNotFoundError  when the destination group does not exist.
   */
  async setGroupMany(
    ids: string[],
    groupId: string | null,
  ): Promise<{
    updated: Array<Pick<Product, 'id' | 'slug' | 'isActive' | 'groupId'>>;
    siblings: Array<Pick<Product, 'id' | 'slug'>>;
  }> {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.product.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { id: true, groupId: true },
      });

      if (found.length !== ids.length) {
        const known = new Set(found.map((row) => row.id));
        throw new ProductsNotFoundError(ids.filter((id) => !known.has(id)));
      }

      // An unknown destination would otherwise surface as a Prisma foreign-key
      // error, i.e. a 500 for what is plainly a bad request.
      if (groupId !== null) {
        const group = await tx.productGroup.findUnique({
          where: { id: groupId },
          select: { id: true },
        });
        if (!group) throw new ProductGroupNotFoundError(groupId);
      }

      const affectedGroupIds = [
        ...new Set(
          [...found.map((row) => row.groupId), groupId].filter((id): id is string => id !== null),
        ),
      ];

      await tx.product.updateMany({
        where: { id: { in: ids }, deletedAt: null },
        data: { groupId },
      });

      const [updated, siblings] = await Promise.all([
        tx.product.findMany({
          where: { id: { in: ids } },
          // `isActive` travels with the row because the service re-syncs the
          // search index per product, and that sync must not guess a visibility
          // it did not read (an inactive product being indexed as visible is how
          // a hidden product reappears in storefront search).
          select: { id: true, slug: true, isActive: true, groupId: true },
        }),
        affectedGroupIds.length === 0
          ? Promise.resolve([])
          : tx.product.findMany({
              where: {
                groupId: { in: affectedGroupIds },
                id: { notIn: ids },
                deletedAt: null,
              },
              select: { id: true, slug: true },
            }),
      ]);

      return { updated, siblings };
    });
  }

  /**
   * The category (and group) each of the named products sits in — the read the
   * bulk colour edit needs BEFORE it can write anything (TASK-487).
   *
   * Colour has to be filed against the `AttributeDefinition` that the product's
   * category tree declares, and resolving that is cross-repository work the
   * SERVICE owns (`AttributeDefinitionRepository.ensureColorDefinitionForCategory`).
   * So the write is a two-step: read the categories here, resolve the
   * definitions there, then call {@link setColorMany} with the answer.
   *
   * All-or-nothing check lives here too: an unknown or soft-deleted id aborts
   * before anything is resolved, let alone written.
   *
   * @throws ProductsNotFoundError when an id is unknown or soft-deleted.
   */
  async findCategoriesForBulk(
    ids: string[],
  ): Promise<Array<Pick<Product, 'id' | 'categoryId' | 'groupId'>>> {
    const found = await this.prisma.product.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true, categoryId: true, groupId: true },
    });

    if (found.length !== ids.length) {
      const known = new Set(found.map((row) => row.id));
      throw new ProductsNotFoundError(ids.filter((id) => !known.has(id)));
    }

    return found;
  }

  /**
   * Bulk set (or clear) the colour of exactly the named products — TASK-487,
   * the admin panel's «Задати колір».
   *
   * ── Why BOTH writes are in one transaction ──────────────────────────────────
   * Colour lives in two places, and this method is the only write path that has
   * to keep them equal:
   *
   *   - `products.attributes` — the VARIANT AXIS value. It is what splits a
   *     group into positions, what the PDP variant navigator reads, and what
   *     paints the colour dots on a card.
   *   - `product_attribute_values` — the structured spec bound to the `color`
   *     `AttributeDefinition`. It is the ONLY one the facet machinery can see.
   *
   * Writing one without the other re-creates the exact defect TASK-487 exists to
   * fix: a catalogue whose swatches and whose colour filter disagree. Two
   * repository calls would make that a half-failure away, so the spec-value
   * write is done here rather than through `ProductSpecRepository` — both tables
   * belong to this module, and atomicity is the requirement.
   *
   * ── Why the axis NAME is resolved per product ───────────────────────────────
   * The axis a colour is stored under is free text: the seed writes «Колір», the
   * XLSX import writes `color`. A position already carrying one keeps it; one
   * joining a group adopts the group's own colour axis name, so it goes on
   * matching its siblings on the PDP. See `withColorAxis`.
   *
   * ── Why it returns the siblings ─────────────────────────────────────────────
   * Same reason {@link setGroupMany} does: a cached product detail carries its
   * `variantSiblings`, complete with their attributes, so recolouring X changes
   * what X's untouched siblings should say. The service evicts them.
   *
   * `color: null` clears the colour: every colour-ish axis key is removed and
   * EVERY `color`-keyed spec value is deleted — not just the one on the
   * definition this category resolves to, because a product that changed
   * category could be carrying a value on an older root's definition, and a
   * half-cleared colour still shows up in the facet.
   */
  async setColorMany(
    ids: string[],
    color: string | null,
    definitionIdByProduct: ReadonlyMap<string, string>,
  ): Promise<{
    updated: Array<Pick<Product, 'id' | 'slug' | 'isActive'>>;
    siblings: Array<Pick<Product, 'id' | 'slug'>>;
  }> {
    return this.prisma.$transaction(async (tx) => {
      // TASK-2537: the spec half rewrites these products' spec rows, so it takes the
      // `product-specs` lock every writer of them takes — first, before any row lock,
      // the same order the guarded specs save uses (it never locks a product row).
      await acquireAdvisoryLocks(tx, ids.map(specsLockKey));
      const products = await tx.product.findMany({
        where: { id: { in: ids }, deletedAt: null },
        select: { id: true, slug: true, isActive: true, groupId: true, attributes: true },
      });

      if (products.length !== ids.length) {
        const known = new Set(products.map((row) => row.id));
        throw new ProductsNotFoundError(ids.filter((id) => !known.has(id)));
      }

      // The colour axis name each affected GROUP uses, so a bulk edit files the
      // value under the spelling the group's other positions already use.
      const groupIds = [
        ...new Set(products.map((row) => row.groupId).filter((id): id is string => id !== null)),
      ];
      const axes =
        groupIds.length === 0
          ? []
          : await tx.productGroupAxis.findMany({
              where: { groupId: { in: groupIds } },
              select: { groupId: true, name: true },
            });
      const colorAxisByGroup = new Map<string, string>();
      for (const axis of axes) {
        if (isColorAxis(axis.name) && !colorAxisByGroup.has(axis.groupId)) {
          colorAxisByGroup.set(axis.groupId, axis.name);
        }
      }

      const value = color === null ? null : color.trim();

      // ── The axis half ────────────────────────────────────────────────────────
      // One UPDATE per product, because each row's OTHER axes differ and the
      // column is a whole JSON document. Rows whose JSON would not change are
      // skipped: a bulk recolour of a family usually already has most of it
      // right, and 500 no-op writes is 500 row locks for nothing.
      const specRows: Array<{ productId: string; definitionId: string; value: string }> = [];
      for (const product of products) {
        const preferredAxis = product.groupId ? colorAxisByGroup.get(product.groupId) : undefined;
        const next = withColorAxis(product.attributes, value, preferredAxis);
        if (JSON.stringify(next) !== JSON.stringify(product.attributes ?? {})) {
          await tx.product.update({
            where: { id: product.id },
            data: { attributes: next as Prisma.InputJsonValue },
          });
        }

        if (value !== null) {
          const definitionId = definitionIdByProduct.get(product.id);
          if (!definitionId) {
            // The service resolves one per product before calling; a gap means
            // the two steps disagree, and writing the axis alone is the drift
            // this method exists to prevent. Abort the whole batch.
            throw new Error(`No colour definition resolved for product ${product.id}`);
          }
          specRows.push({ productId: product.id, definitionId, value });
        }
      }

      // ── The spec half ────────────────────────────────────────────────────────
      // Delete-then-insert rather than N upserts: two statements instead of two
      // per product, and it is the only shape that also clears a STALE value on
      // another root's colour definition — which a product that changed category
      // since it was last coloured will be carrying, still answering the facet
      // with the old colour.
      await tx.productAttributeValue.deleteMany({
        where: { productId: { in: ids }, definition: { key: COLOR_SPEC_KEY } },
      });
      if (specRows.length > 0) {
        await tx.productAttributeValue.createMany({ data: specRows });
      }

      const siblings =
        groupIds.length === 0
          ? []
          : await tx.product.findMany({
              where: { groupId: { in: groupIds }, id: { notIn: ids }, deletedAt: null },
              select: { id: true, slug: true },
            });

      return {
        updated: products.map(({ id, slug, isActive }) => ({ id, slug, isActive })),
        siblings,
      };
      // The DTO caps a batch at MAX_REORDER_IDS (500) and the axis half is one
      // UPDATE per changed row, so the default 5 s interactive-transaction
      // budget is not obviously enough on a loaded server — and a timeout here
      // rolls back a write the operator was told nothing about. Raised
      // deliberately rather than discovered in production.
    }, TX_OPTIONS);
  }

  /**
   * Soft-delete a product (TASK-104): stamp `deletedAt`, set `isActive = false`,
   * and replace the unique `slug`/`sku` with caller-supplied mangled values so
   * those unique slots are freed for new products. The row itself is kept so
   * historical OrderItems still resolve the product name.
   *
   * Mangling is done in the service (read-then-build) to keep this method a
   * simple write; pass `mangledSku = null` when the product had no SKU.
   */
  softDelete(id: string, mangledSlug: string, mangledSku: string | null): Promise<Product> {
    return this.prisma.product.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        isActive: false,
        slug: mangledSlug,
        sku: mangledSku,
      },
    });
  }

  /**
   * Find a SOFT-DELETED product by id (TASK-656) — the one read that looks only at
   * tombstones. Every other read hides them; restore needs exactly the opposite, so a
   * live id answers null here just as an unknown one does.
   */
  findDeletedById(id: string): Promise<Product | null> {
    return this.prisma.product.findFirst({ where: { id, deletedAt: { not: null } } });
  }

  /**
   * Bring a tombstoned product back (TASK-656): clear `deletedAt`, put back the given
   * `slug`/`sku`, and leave it HIDDEN (`isActive = false`) — re-publishing is a separate,
   * deliberate act, so a restored product cannot reappear on the storefront unasked.
   *
   * The `deletedAt: { not: null }` guard makes a concurrent double restore a P2025
   * (→ 404 via the global Prisma translator) instead of a second write. A unique
   * violation — another product took the slug or SKU after the service checked them —
   * is re-thrown as {@link ProductRestoreConflictError}, naming the column(s) when
   * Prisma's metadata says which; the product stays deleted.
   *
   * Invariant I1 (a product never points at a deleted category) is checked HERE, under
   * the category tree lock that `CategoryRepository.deleteSubtreeWithMove` holds for the
   * whole delete: the check and the write run in one transaction, so a category delete
   * either committed before it (the row's CURRENT category is read, never the one the
   * service saw) or waits until the restore commits — and then moves the now-live product
   * with the rest of the subtree. A deleted category throws
   * {@link ProductCategoryGoneError} and nothing is written. The lock is the shared one
   * every category-filing product write takes ({@link ProductRepository.lockLiveCategory}),
   * with the same bounded wait ({@link ProductCategoryBusyError}).
   *
   * Coming back on a slug other than its native one (`nativeSlug`, the address it was
   * deleted from — TASK-1828), the old links follow it, in the same transaction:
   * `SlugRedirectRepository.recordRestoreRename` repoints the product's own aliases,
   * drops any redirect off the new address (it is live now — no 301 loop) and
   * records `native → new` — unless another live product now lives on the native
   * address, which is then that product's and gets no redirect. Recorded although the
   * product comes back hidden: the redirect is what makes the old links work the moment
   * it is published again (until then the new address 404s like any hidden product).
   * Back on the native slug, only a redirect a later holder left on it is dropped.
   */
  async restore(
    id: string,
    slug: string,
    sku: string | null,
    nativeSlug: string = slug,
  ): Promise<Product> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockCategoryTree(tx);

        const tombstone = await tx.product.findFirst({
          where: { id, deletedAt: { not: null } },
          select: { categoryId: true, deletedAt: true },
        });
        // No tombstone: let the guarded update below answer P2025 → 404, as before.
        if (tombstone) {
          await this.assertCategoryLive(tx, tombstone.categoryId);
        }

        const restored = await tx.product.update({
          where: { id, deletedAt: { not: null } },
          data: { deletedAt: null, isActive: false, slug, sku },
        });

        if (tombstone?.deletedAt) {
          // The restored row now holds `slug`, so any live holder of the native
          // address is another product. Back on the native slug there is none, and
          // the call only drops a redirect a later holder left on it.
          const nativeHolder =
            nativeSlug === slug
              ? null
              : await tx.product.findFirst({
                  where: { slug: nativeSlug, deletedAt: null },
                  select: { id: true },
                });
          await this.slugRedirectRepository.recordRestoreRename(
            tx,
            SlugRedirectEntity.PRODUCT,
            nativeSlug,
            slug,
            { deletedAt: tombstone.deletedAt, redirectFrom: nativeHolder === null },
          );
        }

        return restored;
      }, CATEGORY_WRITE_TX_OPTIONS);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ProductRestoreConflictError(uniqueClashFromPrismaMeta(error.meta));
      }
      rethrowCategoryBusy(error);
    }
  }
}
