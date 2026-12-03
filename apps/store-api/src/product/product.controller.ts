import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  Headers,
  Res,
  Req,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiExtraModels,
  ApiProperty,
  ApiBody,
  ApiHeader,
} from '@nestjs/swagger';
import { PREVIEW_TOKEN_HEADER, PreviewTokenService, markPreviewResponse } from '../preview-token';
import { ExpectedUpdatedAtDto } from '../common/concurrency';
import { ProductService } from './product.service';
import { PUBLISH_BLOCKERS, type PublishBlocker } from './product-readiness';
import {
  CreateProductDto,
  UpdateProductDto,
  ProductListQueryDto,
  ProductCardsQueryDto,
  SetDeviceCompatDto,
  UpdateProductSpecsDto,
  BulkProductStatusDto,
  BulkProductGroupDto,
  BulkProductColorDto,
  RestoreProductDto,
} from './dto';
import {
  CurrentActor,
  PermissionGuard,
  RequirePermission,
  type PermissionActor,
} from '../auth/permissions';
import { AuditService, RecordsOwnAudit, entityTypeFromController } from '../audit';
import {
  ProductEntity,
  AdminProductListItemEntity,
  PublicProductEntity,
  ProductGroupEntity,
  ProductImageEntity,
  ProductCategoryEntity,
  ProductVariantSummaryEntity,
  ProductVariantColorEntity,
} from './entities';

/**
 * Response envelope for a single product.
 */
class ProductResponseEnvelope {
  @ApiProperty({ type: ProductEntity })
  data!: ProductEntity;
}

/**
 * Pagination metadata.
 */
class PaginationMeta {
  @ApiProperty({ description: 'Total number of items', example: 42 })
  total!: number;

  @ApiProperty({ description: 'Current page (1-based)', example: 1 })
  page!: number;

  @ApiProperty({ description: 'Items per page', example: 20 })
  limit!: number;

  @ApiProperty({ description: 'Total number of pages', example: 3 })
  totalPages!: number;
}

/**
 * Response envelope for a paginated product list.
 */
class ProductListResponseEnvelope {
  @ApiProperty({ type: [PublicProductEntity], description: 'Products for the current page' })
  data!: PublicProductEntity[];

  @ApiProperty({ type: PaginationMeta })
  meta!: PaginationMeta;
}

/**
 * Response envelope for the ADMIN paginated product list (TASK-254). Items are
 * full {@link ProductEntity} objects carrying raw `stock`, `isActive`, and the
 * derived `reservedQty`/`physicalQty` — the public list envelope deliberately
 * exposes none of these.
 */
class AdminProductListResponseEnvelope {
  @ApiProperty({
    type: [AdminProductListItemEntity],
    description:
      'Products for the current page (admin, all statuses); on deleted=true each row also ' +
      'says when and by whom it was deleted (TASK-1830)',
  })
  data!: AdminProductListItemEntity[];

  @ApiProperty({ type: PaginationMeta })
  meta!: PaginationMeta;
}

/** A product a bulk show left hidden, and why (TASK-2573). */
class BulkProductStatusSkipped {
  @ApiProperty({ description: 'Product UUID' })
  id!: string;

  @ApiProperty({ description: 'Product name, for the operator report' })
  name!: string;

  @ApiProperty({
    description: 'What keeps the product hidden, in checklist order',
    enum: PUBLISH_BLOCKERS,
    enumName: 'PublishBlocker',
    isArray: true,
  })
  blockers!: PublishBlocker[];
}

/**
 * What a bulk status write reports back (TASK-355): how many rows the database
 * actually wrote, not how many the payload asked for. The two can only differ
 * if something went wrong, and the operator's confirmation should say what
 * happened rather than what was requested.
 */
class BulkProductStatusResult {
  @ApiProperty({ description: 'Products whose isActive was written', example: 12 })
  updatedCount!: number;

  @ApiProperty({
    type: [BulkProductStatusSkipped],
    description:
      'Products a bulk SHOW left hidden because they are not ready (TASK-2573); always ' +
      'empty for a bulk hide',
  })
  skipped!: BulkProductStatusSkipped[];
}

/** The category that hides an otherwise shown product (TASK-2574). */
class PublishStateHiddenCategory {
  @ApiProperty({ description: 'Category UUID' })
  id!: string;

  @ApiProperty()
  name!: string;
}

/** What the publish panel shows for a saved product (TASK-2573). */
class ProductPublishState {
  @ApiProperty({
    description: 'Unmet blocking requirements, in checklist order; empty = may be shown',
    enum: PUBLISH_BLOCKERS,
    enumName: 'PublishBlocker',
    isArray: true,
  })
  blockers!: PublishBlocker[];

  @ApiProperty({
    type: PublishStateHiddenCategory,
    nullable: true,
    description:
      'The category (the product’s own or an ancestor) that keeps the product off the ' +
      'storefront even while it is active; null when the category is on sale',
  })
  hiddenByCategory!: PublishStateHiddenCategory | null;
}

class ProductPublishStateResponse {
  @ApiProperty({ type: ProductPublishState })
  data!: ProductPublishState;
}

/** The 400 body a refused show answers with (TASK-2573). */
class ProductNotReadyErrorBody {
  @ApiProperty({ example: 400 })
  statusCode!: number;

  @ApiProperty({ example: 'PRODUCT_NOT_READY' })
  error!: string;

  @ApiProperty()
  message!: string;

  @ApiProperty({
    enum: PUBLISH_BLOCKERS,
    enumName: 'PublishBlocker',
    isArray: true,
    required: false,
    description: 'Present for PRODUCT_NOT_READY only: what is missing, in checklist order',
  })
  blockers?: PublishBlocker[];
}

const PRODUCT_NOT_READY_DESCRIPTION =
  'PRODUCT_NOT_READY — the write would show a product that is not ready (no name, ' +
  'category, price above zero or photo); `blockers` lists what is missing (TASK-2573)';

const PRODUCT_ROW_STALE_DESCRIPTION =
  'error: STALE_WRITE — expectedUpdatedAt is no longer the product’s `updatedAt`: a ' +
  'colleague edited or toggled it since the list loaded (a sale or a return does not move ' +
  'it, TASK-2704); nothing was written, reload the list and retry (TASK-2673)';

/** The 409 body a product save answers with (TASK-2537, TASK-2704). */
class ProductSaveConflictErrorBody {
  @ApiProperty({ example: 409 })
  statusCode!: number;

  @ApiProperty({ example: 'STOCK_CHANGED' })
  error!: string;

  @ApiProperty()
  message!: string;

  @ApiProperty({
    required: false,
    minimum: 0,
    description:
      'Present for STOCK_CHANGED only: the stock the product holds now — send it as ' +
      '`expectedStock` to save the stock again',
  })
  currentStock?: number;
}

class BulkProductStatusResponse {
  @ApiProperty({ type: BulkProductStatusResult })
  data!: BulkProductStatusResult;
}

/**
 * What a bulk group reassignment reports back (TASK-423) — the rows actually
 * written, for the same reason {@link BulkProductStatusResult} does.
 */
class BulkProductGroupResult {
  @ApiProperty({ description: 'Products whose groupId was written', example: 9 })
  updatedCount!: number;
}

class BulkProductGroupResponse {
  @ApiProperty({ type: BulkProductGroupResult })
  data!: BulkProductGroupResult;
}

/**
 * What a bulk colour edit reports back (TASK-487) — the rows actually written,
 * for the same reason {@link BulkProductStatusResult} does.
 */
class BulkProductColorResult {
  @ApiProperty({ description: 'Products whose colour was written', example: 9 })
  updatedCount!: number;
}

class BulkProductColorResponse {
  @ApiProperty({ type: BulkProductColorResult })
  data!: BulkProductColorResult;
}

/**
 * Response envelope for the by-ids card hydration (TASK-211). No pagination
 * meta — the request is bounded by {@link ProductCardsQueryDto}'s max-ids cap.
 */
class ProductCardsResponseEnvelope {
  @ApiProperty({
    type: [PublicProductEntity],
    description: 'Cards in the requested id order; unknown or inactive ids are dropped',
  })
  data!: PublicProductEntity[];
}

/**
 * Response envelope for a product detail with relations.
 */
class ProductDetailResponseEnvelope {
  @ApiProperty({ type: PublicProductEntity })
  data!: PublicProductEntity;

  @ApiProperty({ type: ProductCategoryEntity })
  category!: ProductCategoryEntity;

  @ApiProperty({ type: ProductGroupEntity, nullable: true })
  group!: ProductGroupEntity | null;

  @ApiProperty({ type: [ProductImageEntity] })
  images!: ProductImageEntity[];
}

/**
 * Admin preview envelope (TASK-155). Same shape as the public detail envelope
 * but carries the full {@link ProductEntity} (raw `stock`, `isActive`) so staff
 * can preview deactivated products.
 */
class AdminProductPreviewResponseEnvelope {
  @ApiProperty({ type: ProductEntity })
  data!: ProductEntity;

  @ApiProperty({ type: ProductCategoryEntity })
  category!: ProductCategoryEntity;

  @ApiProperty({ type: ProductGroupEntity, nullable: true })
  group!: ProductGroupEntity | null;

  @ApiProperty({ type: [ProductImageEntity] })
  images!: ProductImageEntity[];
}

/**
 * Result payload for the bulk group-compat action (TASK-190).
 */
class GroupDeviceCompatResult {
  @ApiProperty({ description: 'Number of positions updated', example: 3 })
  updatedCount!: number;

  @ApiProperty({
    description:
      'The new `deviceCompatVersion` of every position of the group — they all hold this set ' +
      'now (TASK-2537). The page that applied it sends this with its next compat save.',
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    pattern: '^[a-f0-9]{64}$',
  })
  deviceCompatVersion!: string;

  @ApiProperty({
    description: 'The new `groupDeviceCompatVersion` of the group (TASK-2537).',
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    pattern: '^[a-f0-9]{64}$',
  })
  groupDeviceCompatVersion!: string;
}

/**
 * Response envelope for the bulk group-compat action.
 */
class GroupDeviceCompatResponseEnvelope {
  @ApiProperty({ type: GroupDeviceCompatResult })
  data!: GroupDeviceCompatResult;
}

/**
 * Type aliases for controller return types.
 */
type ProductResponse = { data: ProductEntity };
type GroupDeviceCompatResponse = { data: GroupDeviceCompatResult };
type ProductListResponse = { data: PublicProductEntity[]; meta: PaginationMeta };
type AdminProductListResponse = { data: AdminProductListItemEntity[]; meta: PaginationMeta };
type ProductCardsResponse = { data: PublicProductEntity[] };
type ProductDetailResponse = {
  data: PublicProductEntity;
  category: ProductCategoryEntity;
  group: ProductGroupEntity | null;
  images: ProductImageEntity[];
};
type AdminProductPreviewResponse = {
  data: ProductEntity;
  category: ProductCategoryEntity;
  group: ProductGroupEntity | null;
  images: ProductImageEntity[];
};

/**
 * Controller for product browsing and admin product management.
 *
 * Public endpoints (no auth required):
 *   GET  /products           — List active products (paginated, filterable)
 *   GET  /products/:slug     — Get product detail by slug
 *
 * Admin endpoints (ADMIN role required):
 *   GET    /products/admin/:id    — Get a product by UUID (for edit forms)
 *   POST   /products              — Create a new product
 *   PUT    /products/:id          — Update a product
 *   PATCH  /products/:id/deactivate — Deactivate a product
 *   PATCH  /products/:id/activate   — Activate a product
 */
@ApiTags('Products')
@ApiExtraModels(
  ProductEntity,
  PublicProductEntity,
  ProductGroupEntity,
  ProductImageEntity,
  ProductCategoryEntity,
  ProductVariantSummaryEntity,
  ProductVariantColorEntity,
  ProductResponseEnvelope,
  ProductListResponseEnvelope,
  AdminProductListResponseEnvelope,
  ProductCardsResponseEnvelope,
  ProductDetailResponseEnvelope,
  AdminProductPreviewResponseEnvelope,
  GroupDeviceCompatResult,
  GroupDeviceCompatResponseEnvelope,
)
@Controller('products')
export class ProductController {
  constructor(
    private readonly productService: ProductService,
    private readonly previewTokenService: PreviewTokenService,
    // TASK-2573: the bulk status change writes its own row (see setStatusMany).
    private readonly auditService: AuditService,
  ) {}

  /**
   * GET /api/products
   *
   * Returns a paginated list of products.
   * Supports filtering by category, price range, and text search.
   * Public endpoint — no authentication required. Always restricted to ACTIVE
   * products (TASK-230): the `isActive` query param is ignored here and only
   * honoured by the admin listing below.
   */
  @Get()
  @ApiOperation({ summary: 'List products (active only)' })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of active products',
    type: ProductListResponseEnvelope,
  })
  async findAll(@Query() query: ProductListQueryDto): Promise<ProductListResponse> {
    const page = await this.productService.findAll(query);
    return { data: page.items, meta: page.meta };
  }

  /**
   * GET /api/products/admin/list
   *
   * Admin listing: same shape and filters as the public list, but the
   * `isActive` filter is respected as sent (omitted = ALL products, including
   * deactivated) and responses bypass the cache, so activate/deactivate
   * toggles show up immediately (TASK-230).
   *
   * IMPORTANT: must be declared before `@Get('admin/:id')` — NestJS matches
   * routes in declaration order, and `admin/:id` would capture "list" as `:id`.
   */
  @Get('admin/list')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:read')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'List products including deactivated (admin)',
    operationId: 'productControllerAdminFindAll',
  })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of products (all statuses)',
    type: AdminProductListResponseEnvelope,
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async adminFindAll(@Query() query: ProductListQueryDto): Promise<AdminProductListResponse> {
    const page = await this.productService.adminFindAll(query);
    return { data: page.items, meta: page.meta };
  }

  /**
   * GET /api/products/cards?ids=a,b,c
   *
   * Hydrates a bounded set of product cards by id — used by the storefront
   * «Ви переглядали» rail (TASK-211) to refresh a locally-stored history with
   * live prices/stock. Cards come back in the requested id order; unknown,
   * deactivated, or deleted ids are silently dropped. Public — no auth.
   *
   * IMPORTANT: must be declared before `@Get(':slug')` — NestJS matches routes
   * in declaration order, and `:slug` would capture "cards" as a slug.
   */
  @Get('cards')
  @ApiOperation({
    summary: 'Hydrate product cards by ids',
    operationId: 'productControllerGetCards',
  })
  @ApiResponse({
    status: 200,
    description: 'Product cards for the requested ids (active only, request order)',
    type: ProductCardsResponseEnvelope,
  })
  async getCards(@Query() query: ProductCardsQueryDto): Promise<ProductCardsResponse> {
    return { data: await this.productService.getCardsByIds(query.ids) };
  }

  /**
   * GET /api/products/:slug
   *
   * Returns a product by slug with its category, variants, and images.
   * Public endpoint — no authentication required.
   */
  @Get(':slug')
  @ApiOperation({ summary: 'Get product by slug' })
  @ApiParam({ name: 'slug', description: 'Product URL slug' })
  @ApiResponse({
    status: 200,
    description: 'Product detail with relations',
    type: ProductDetailResponseEnvelope,
  })
  @ApiResponse({ status: 404, description: 'Product not found' })
  @ApiHeader({
    name: 'X-Preview-Token',
    required: false,
    description:
      'A signed preview token for THIS product (TASK-668) — serves it even while hidden, uncached',
  })
  async findBySlug(
    @Param('slug') slug: string,
    @Headers(PREVIEW_TOKEN_HEADER) previewToken: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ): Promise<ProductDetailResponse> {
    // A signed preview of exactly this product (TASK-668) bypasses the active-only
    // gate AND the Redis cache. Any other token — invalid, expired, revoked, or for
    // another product — falls through to the ordinary read, unchanged.
    const scope = await this.previewTokenService.validScope(previewToken);
    if (scope?.type === 'product' && scope.id) {
      const preview = await this.productService.findBySlugForPreview(slug, scope.id);
      if (preview) {
        markPreviewResponse(response);
        const { product, ...relations } = preview;
        return { data: product, ...relations };
      }
    }
    const { product, ...relations } = await this.productService.findBySlug(slug);
    return { data: product, ...relations };
  }

  /**
   * GET /api/products/admin/preview/:slug
   *
   * Returns the full product detail by slug INCLUDING deactivated products, so
   * admins can preview hidden products live before re-activating them (TASK-155).
   * Admin-only. Intended for the store-admin preview page; do NOT call from
   * public paths — the public `GET /products/:slug` hides deactivated products.
   *
   * IMPORTANT: this handler MUST be declared before `@Get('admin/:id')`. NestJS
   * matches routes in declaration order; if `admin/:id` came first it would
   * capture the literal string "preview" as `:id` and this route would be
   * unreachable.
   */
  @Get('admin/preview/:slug')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:read')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Preview a product by slug, including deactivated (admin)',
    operationId: 'productControllerPreviewProductBySlug',
  })
  @ApiParam({ name: 'slug', description: 'Product URL slug' })
  @ApiResponse({
    status: 200,
    description: 'Product detail (including deactivated products)',
    type: AdminProductPreviewResponseEnvelope,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized — missing or invalid token' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  @ApiResponse({ status: 404, description: 'Product not found' })
  async findPreviewBySlug(@Param('slug') slug: string): Promise<AdminProductPreviewResponse> {
    const { product, ...relations } = await this.productService.findBySlugForAdminPreview(slug);
    return { data: product, ...relations };
  }

  /**
   * GET /api/products/admin/:id
   *
   * Returns a single product by UUID. Admin-only endpoint.
   * Used to pre-populate the admin edit form (admin routes are ID-based, not
   * slug-based). A dedicated `admin/` prefix avoids colliding with the public
   * `GET /products/:slug` route.
   */
  @Get('admin/:id')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:read')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get product by ID (admin)', operationId: 'productControllerFindById' })
  @ApiParam({ name: 'id', description: 'Product UUID' })
  @ApiResponse({ status: 200, description: 'Product detail', type: ProductResponseEnvelope })
  @ApiResponse({ status: 404, description: 'Product not found' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async findById(@Param('id') id: string): Promise<ProductResponse> {
    const product = await this.productService.findById(id);

    return { data: product };
  }

  /**
   * GET /api/products/:id/publish-state
   *
   * The publish panel's server truth (TASK-2573): which blocking requirements the
   * SAVED product misses — the same rule activate, the bulk show and create / update
   * enforce — and which category, if any, hides it from the storefront anyway.
   * Not cached: the panel reads it right after the edits that change it.
   *
   * Two segments, the second literal, so neither `GET /:slug` (one segment) nor
   * `GET /admin/:id` (literal first segment) can capture it.
   */
  @Get(':id/publish-state')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:read')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Publish readiness of a product (admin)',
    operationId: 'productControllerPublishState',
  })
  @ApiParam({ name: 'id', description: 'Product UUID' })
  @ApiResponse({ status: 200, description: 'Publish state', type: ProductPublishStateResponse })
  @ApiResponse({ status: 403, description: 'Forbidden — products:read required' })
  @ApiResponse({ status: 404, description: 'Product not found (or deleted)' })
  async publishState(@Param('id') id: string): Promise<ProductPublishStateResponse> {
    return { data: await this.productService.getPublishState(id) };
  }

  /**
   * POST /api/products
   *
   * Creates a new product. Admin-only endpoint.
   * Slug is auto-generated from name if not provided.
   */
  @Post()
  @UseGuards(PermissionGuard)
  @RequirePermission('products:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Create a product (admin)' })
  @ApiResponse({ status: 201, description: 'Product created', type: ProductResponseEnvelope })
  @ApiResponse({
    status: 400,
    type: ProductNotReadyErrorBody,
    description:
      'Invalid input data, or PRODUCT_CATEGORY_GONE — categoryId names a deleted or missing ' +
      'category (TASK-1831), or ' +
      PRODUCT_NOT_READY_DESCRIPTION +
      ' — a product being created has no photo, so `isActive: true` is always refused',
  })
  @ApiResponse({
    status: 409,
    description:
      'PRODUCT_CATEGORY_BUSY — categories are being changed right now (a category delete ' +
      'holds the tree lock longer than a save may wait); nothing was written, retry. ' +
      'Also a plain 409 when the SKU is already taken',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async create(@Body() dto: CreateProductDto): Promise<ProductResponse> {
    const product = await this.productService.create(dto);

    return { data: product };
  }

  /**
   * PUT /api/products/:id
   *
   * Updates an existing product. Admin-only endpoint.
   * Only provided fields will be updated.
   */
  @Put(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Update a product (admin)' })
  @ApiParam({ name: 'id', description: 'Product UUID' })
  @ApiResponse({ status: 200, description: 'Product updated', type: ProductResponseEnvelope })
  @ApiResponse({
    status: 400,
    type: ProductNotReadyErrorBody,
    description:
      'Invalid input data, or PRODUCT_CATEGORY_GONE — categoryId names a deleted or missing ' +
      'category (TASK-1831), or ' +
      PRODUCT_NOT_READY_DESCRIPTION +
      ' — checked when `isActive: true` shows a hidden product, on the values after the write. ' +
      'Also a validation error for a missing or malformed expectedUpdatedAt (TASK-2537)',
  })
  @ApiResponse({ status: 404, description: 'Product not found' })
  @ApiResponse({
    status: 409,
    type: ProductSaveConflictErrorBody,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the product’s `updatedAt`: a ' +
      'colleague saved it or a bulk action changed it since the form loaded; nothing ' +
      'was written, reload and retry (TASK-2537). ' +
      'STOCK_CHANGED — `stock` was sent and the product no longer holds `expectedStock` (a ' +
      'sale, a cancel or a return moved it; those do not move `updatedAt`); nothing was ' +
      'written, `currentStock` is the stock now (TASK-2704). ' +
      'PRODUCT_CATEGORY_BUSY — categories are being changed right now (a category delete ' +
      'holds the tree lock longer than a save may wait); nothing was written, retry. ' +
      'Also a plain 409 when the slug or SKU is already taken',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async update(@Param('id') id: string, @Body() dto: UpdateProductDto): Promise<ProductResponse> {
    const { expectedUpdatedAt, ...input } = dto;
    const product = await this.productService.update(id, input, expectedUpdatedAt);

    return { data: product };
  }

  /**
   * PUT /api/products/group/:groupId/device-compat
   *
   * Bulk action (TASK-190): apply the same device-compatibility set to EVERY
   * position sharing `groupId`. Admin-only. Returns the count of positions
   * updated. Declared before `PUT /products/:id/device-compat` so the literal
   * `group` segment is never captured as an `:id`.
   */
  @Put('group/:groupId/device-compat')
  @UseGuards(PermissionGuard)
  @RequirePermission('devices:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Apply device compatibility to a whole group (admin)',
    operationId: 'productControllerUpdateGroupDeviceCompat',
  })
  @ApiParam({ name: 'groupId', description: 'Product group UUID' })
  @ApiResponse({
    status: 200,
    description: 'Compatibility applied to all group positions',
    type: GroupDeviceCompatResponseEnvelope,
  })
  @ApiResponse({
    status: 400,
    description: 'Unknown device model id(s), or a missing or malformed expectedVersion',
  })
  @ApiResponse({ status: 404, description: 'Product group not found or has no positions' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedVersion is no longer the group’s ' +
      '`groupDeviceCompatVersion`: a position’s compatibility, or the group’s membership, ' +
      'changed since the page loaded; nothing was written, reload and retry (TASK-2537)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async updateGroupDeviceCompat(
    @Param('groupId') groupId: string,
    @Body() dto: SetDeviceCompatDto,
  ): Promise<GroupDeviceCompatResponse> {
    const result = await this.productService.updateGroupDeviceCompat(
      groupId,
      dto.deviceModelIds,
      dto.expectedVersion,
    );
    return { data: result };
  }

  /**
   * PUT /api/products/:id/device-compat
   *
   * Replace a product position's device-compatibility set (TASK-190).
   * Admin-only. Unknown device model ids are rejected with a 400 before any
   * write.
   */
  @Put(':id/device-compat')
  @UseGuards(PermissionGuard)
  @RequirePermission('devices:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Set device compatibility for a product (admin)',
    operationId: 'productControllerUpdateDeviceCompat',
  })
  @ApiParam({ name: 'id', description: 'Product UUID' })
  @ApiResponse({ status: 200, description: 'Compatibility updated', type: ProductResponseEnvelope })
  @ApiResponse({
    status: 400,
    description: 'Unknown device model id(s), or a missing or malformed expectedVersion',
  })
  @ApiResponse({ status: 404, description: 'Product not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedVersion is no longer the product’s `deviceCompatVersion`: ' +
      'a colleague, a bulk compat action, a group apply or an import changed the set since the ' +
      'page loaded; nothing was written, reload and retry (TASK-2537)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async updateDeviceCompat(
    @Param('id') id: string,
    @Body() dto: SetDeviceCompatDto,
  ): Promise<ProductResponse> {
    const product = await this.productService.updateDeviceCompat(
      id,
      dto.deviceModelIds,
      dto.expectedVersion,
    );
    return { data: product };
  }

  /**
   * PUT /api/products/:id/specs
   *
   * Replaces a product's structured-spec values (TASK-191). Admin-only. The
   * body carries the full set — omitted definitions are cleared. Values are
   * validated against the product's effective definition set (own category +
   * ancestors) and against each definition's type before persisting.
   */
  @Put(':id/specs')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: "Replace a product's structured specs (admin)",
    operationId: 'updateProductSpecs',
  })
  @ApiParam({ name: 'id', description: 'Product UUID' })
  @ApiResponse({ status: 200, description: 'Specs updated', type: ProductResponseEnvelope })
  @ApiResponse({
    status: 400,
    description:
      'Invalid spec value or unknown definition, or a missing or malformed expectedVersion',
  })
  @ApiResponse({ status: 404, description: 'Product not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedVersion is no longer the product’s `specsVersion`: a ' +
      'colleague, a bulk colour or an import changed the specs since the page loaded; nothing ' +
      'was written, reload and retry (TASK-2537)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async updateSpecs(
    @Param('id') id: string,
    @Body() dto: UpdateProductSpecsDto,
  ): Promise<ProductResponse> {
    const product = await this.productService.updateSpecs(id, dto.specs, dto.expectedVersion);
    return { data: product };
  }

  /**
   * PATCH /api/products/status
   *
   * Bulk activate / deactivate (TASK-355). Writes `isActive` on exactly the
   * named products in one transaction — an unknown id aborts the whole batch —
   * and performs the same cache eviction and search-index sync the per-row
   * toggles do.
   *
   * DECLARED BEFORE the `:id` routes below. Today nothing would shadow it (there
   * is no single-segment `@Patch(':id')` on this controller), but that is an
   * accident of the current route list, not a guarantee: adding one later would
   * silently capture `status` as an id. The category controller declares its
   * `status` and `reorder` routes first for exactly this reason.
   *
   * Returns the number of rows written rather than the products themselves: the
   * panel refetches its page anyway, and echoing N full product entities back
   * would be a payload nobody reads.
   *
   * There is deliberately no bulk counterpart to `DELETE /:id`. Soft-deletion
   * mangles slug and sku and is not something to hand an operator behind a
   * checkbox column.
   *
   * `@RecordsOwnAudit()` (TASK-2573): a bulk show leaves unready products hidden, so
   * the request body — all the generic interceptor has — would log every asked id as
   * shown. The row records the ids actually written and the `skipped` ones instead,
   * under the same action key the interceptor derives.
   */
  @Patch('status')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:write')
  @RecordsOwnAudit()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Bulk activate / deactivate products (admin)',
    operationId: 'productControllerSetStatusMany',
  })
  @ApiResponse({
    status: 200,
    description:
      'Number of products updated, and — for a show — the products left hidden because ' +
      'they are not ready (`skipped`, TASK-2573). Nothing is written when none is ready',
    type: BulkProductStatusResponse,
  })
  @ApiResponse({ status: 400, description: 'Validation error — empty, oversized or non-UUID ids' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  @ApiResponse({ status: 404, description: 'Unknown product id — nothing was written' })
  async setStatusMany(
    @Body() dto: BulkProductStatusDto,
    @CurrentActor() actor: PermissionActor,
    @Req() request: Request,
  ): Promise<BulkProductStatusResponse> {
    const result = await this.productService.setStatusMany(dto.ids, dto.isActive);

    const skippedIds = new Set(result.skipped.map((product) => product.id));
    const entityType = entityTypeFromController(ProductController.name);
    await this.auditService.record({
      actorId: actor.id,
      actorEmail: actor.email,
      actorRole: actor.role,
      action: `${entityType}.${ProductController.prototype.setStatusMany.name}`,
      entityType,
      entityId: null,
      summary: `${request.method} ${request.originalUrl ?? request.url}`,
      diff: {
        ids: { to: dto.ids.filter((id) => !skippedIds.has(id)) },
        isActive: { to: dto.isActive },
        ...(result.skipped.length > 0 && {
          skipped: {
            // Joined: the audit sanitizer truncates arrays nested this deep.
            to: result.skipped.map(({ id, blockers }) => ({ id, blockers: blockers.join(', ') })),
          },
        }),
      },
      ip: request.ip ?? null,
      userAgent: request.headers['user-agent'] ?? null,
    });

    return { data: result };
  }

  /**
   * PATCH /api/products/group
   *
   * Bulk reassign the variant group (TASK-423). `groupId: null` takes the named
   * products out of whatever group they were in.
   *
   * This is the bulk action the product list was missing. Activate/deactivate
   * already existed; grouping is the operation nobody wants to do one product at
   * a time, because a variant group means nothing until EVERY position in it
   * points at the same group — so a colour family of nine used to cost nine full
   * form saves, with the family half-formed in between.
   *
   * DECLARED BEFORE the `:id` routes below, alongside `status`, for the reason the
   * category controller declares its own literal routes first: nothing shadows
   * `group` today, but adding a single-segment `@Patch(':id')` later would
   * silently capture it, and the failure would look like a malformed-UUID error.
   *
   * Note the unrelated `PUT group/:groupId/device-compat` above — two segments,
   * a different verb, and a different subject (that one writes compat onto a
   * group's members; this one writes membership).
   *
   * Returns the number of rows written rather than the products: the panel
   * refetches its page anyway.
   *
   * Still no bulk delete — see `status` above for why.
   */
  @Patch('group')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Bulk reassign products to a variant group (admin)',
    operationId: 'productControllerSetGroupMany',
  })
  @ApiResponse({
    status: 200,
    description: 'Number of products moved',
    type: BulkProductGroupResponse,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation error — empty, oversized, duplicated or non-UUID ids',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  @ApiResponse({
    status: 404,
    description: 'Unknown product id or unknown target group — nothing was written',
  })
  async setGroupMany(@Body() dto: BulkProductGroupDto): Promise<BulkProductGroupResponse> {
    const updatedCount = await this.productService.setGroupMany(dto.ids, dto.groupId);

    return { data: { updatedCount } };
  }

  /**
   * PATCH /api/products/color
   *
   * Bulk set — or with `color: null` clear — the colour of the named products
   * (TASK-487, owner decision B-10).
   *
   * Colour is the strongest facet in accessories and the one nobody ever fills
   * in, because it arrives as a VARIANT AXIS (edited one position at a time on
   * the product form) and never reached the structured spec the catalogue filter
   * actually reads. This endpoint writes both, atomically — see
   * `ProductService.setColorMany` for why writing only one is the bug this task
   * exists to fix.
   *
   * DECLARED BEFORE the `:id` routes below, alongside `status` and `group`, for
   * the reason the category controller declares its literal routes first:
   * nothing shadows `color` today, but adding a single-segment `@Patch(':id')`
   * later would silently capture it, and the failure would read as a malformed
   * UUID rather than as a routing mistake.
   *
   * Returns the number of rows written rather than the products: the panel
   * refetches its page anyway.
   */
  @Patch('color')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Bulk set or clear the colour of products (admin)',
    operationId: 'productControllerSetColorMany',
  })
  @ApiResponse({
    status: 200,
    description: 'Number of products recoloured',
    type: BulkProductColorResponse,
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation error — empty, oversized, duplicated or non-UUID ids, or a blank colour',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  @ApiResponse({ status: 404, description: 'Unknown product id — nothing was written' })
  async setColorMany(@Body() dto: BulkProductColorDto): Promise<BulkProductColorResponse> {
    const updatedCount = await this.productService.setColorMany(dto.ids, dto.color);

    return { data: { updatedCount } };
  }

  /**
   * PATCH /api/products/:id/deactivate
   *
   * Deactivates a product (sets isActive = false). Admin-only endpoint.
   */
  @Patch(':id/deactivate')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Deactivate a product (admin)' })
  @ApiParam({ name: 'id', description: 'Product UUID' })
  @ApiResponse({ status: 200, description: 'Product deactivated', type: ProductResponseEnvelope })
  @ApiResponse({ status: 400, description: 'Missing or malformed expectedUpdatedAt (TASK-2673)' })
  @ApiResponse({ status: 404, description: 'Product not found' })
  @ApiResponse({ status: 409, description: PRODUCT_ROW_STALE_DESCRIPTION })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async deactivate(
    @Param('id') id: string,
    @Body() dto: ExpectedUpdatedAtDto,
  ): Promise<ProductResponse> {
    const product = await this.productService.deactivate(id, dto.expectedUpdatedAt);

    return { data: product };
  }

  /**
   * PATCH /api/products/:id/activate
   *
   * Activates a product (sets isActive = true). Admin-only endpoint.
   */
  @Patch(':id/activate')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Activate a product (admin)' })
  @ApiParam({ name: 'id', description: 'Product UUID' })
  @ApiResponse({ status: 200, description: 'Product activated', type: ProductResponseEnvelope })
  @ApiResponse({
    status: 400,
    type: ProductNotReadyErrorBody,
    description:
      `${PRODUCT_NOT_READY_DESCRIPTION} Also: missing or malformed expectedUpdatedAt ` +
      '(TASK-2673). Readiness is judged on the stored product before the version, so a ' +
      'product that is not ready answers 400 even from a stale row.',
  })
  @ApiResponse({ status: 404, description: 'Product not found' })
  @ApiResponse({ status: 409, description: PRODUCT_ROW_STALE_DESCRIPTION })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async activate(
    @Param('id') id: string,
    @Body() dto: ExpectedUpdatedAtDto,
  ): Promise<ProductResponse> {
    const product = await this.productService.activate(id, dto.expectedUpdatedAt);

    return { data: product };
  }

  /**
   * DELETE /api/products/:id
   *
   * Soft-deletes a product (sets `deletedAt`, hides it from all reads, and
   * frees its slug/sku). Admin-only. The row is retained so historical order
   * items still resolve. Returns 204 No Content.
   */
  @Delete(':id')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:delete')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Delete a product (admin, soft-delete)', operationId: 'deleteProduct' })
  @ApiParam({ name: 'id', description: 'Product UUID' })
  @ApiResponse({ status: 204, description: 'Product deleted' })
  @ApiResponse({ status: 404, description: 'Product not found' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async remove(@Param('id') id: string): Promise<void> {
    await this.productService.delete(id);
  }

  /**
   * POST /api/products/:id/restore
   *
   * Restores a soft-deleted product (TASK-656) — the inverse of DELETE. It comes
   * back HIDDEN (`isActive = false`) on the slug and SKU it had before deletion;
   * the body may name a new `slug`/`sku` after a 409 said which one is taken.
   * Nothing is written on a 409 — the product stays deleted.
   *
   * Same permission as DELETE: whoever may delete a product may undo it, so there
   * is no separate key to grant.
   */
  @Post(':id/restore')
  @UseGuards(PermissionGuard)
  @RequirePermission('products:delete')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Restore a soft-deleted product, hidden (admin)',
    operationId: 'restoreProduct',
  })
  @ApiParam({ name: 'id', description: 'Product UUID' })
  @ApiBody({ type: RestoreProductDto, required: false })
  @ApiResponse({
    status: 200,
    description: 'Product restored, inactive (isActive = false)',
    type: ProductResponseEnvelope,
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation error (slug pattern, length caps); or PRODUCT_CATEGORY_GONE — the category ' +
      'the product was filed under is deleted, so it cannot come back (TASK-1831); the ' +
      'product stays deleted',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — needs products:delete' })
  @ApiResponse({ status: 404, description: 'No deleted product with this id' })
  @ApiResponse({
    status: 409,
    description:
      'PRODUCT_SLUG_CONFLICT, PRODUCT_SKU_CONFLICT or PRODUCT_SLUG_SKU_CONFLICT — a live ' +
      'product holds the slug / SKU / both; resend with a new value. PRODUCT_CATEGORY_BUSY ' +
      '— categories are being changed right now; retry. Nothing was written',
  })
  async restore(@Param('id') id: string, @Body() dto: RestoreProductDto): Promise<ProductResponse> {
    const product = await this.productService.restore(id, { slug: dto.slug, sku: dto.sku });

    return { data: product };
  }
}
