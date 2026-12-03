import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Param,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  Delete,
} from '@nestjs/common';
import {
  ApiBody,
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiProperty,
  ApiExtraModels,
  getSchemaPath,
} from '@nestjs/swagger';
import { ExpectedUpdatedAtDto } from '../common/concurrency';
import { CategoryService } from './category.service';
import {
  CreateCategoryDto,
  UpdateCategoryDto,
  CategoryListQueryDto,
  ReorderCategoriesDto,
  BulkCategoryStatusDto,
  DeleteCategoryDto,
} from './dto';
import { PermissionGuard, RequireAnyPermission, RequirePermission } from '../auth/permissions';
// The `auth/decorators` sub-barrel, NOT the `../auth` barrel: the barrel pulls in `auth.module` →
// `auth.controller` → … → the `../category` barrel → this file, and that require cycle
// leaves `CurrentUser` undefined at decorator-evaluation time ("CurrentUser is not a
// function"). Anything on a module cycle's edge must bypass the barrels.
import { CurrentUser } from '../auth/decorators';
import {
  AdminCategoryDetailEntity,
  AdminCategoryTreeNodeEntity,
  CategoryDeletionImpactEntity,
  CategoryDeletionResultEntity,
  CategoryEntity,
  CategoryWithCountEntity,
} from './entities';

/**
 * Response envelope for a single category.
 *
 * Decorated class (not a bare interface) so Swagger emits a `{ data }` schema
 * matching the actual runtime payload, and Orval generates a typed client hook.
 */
class CategoryResponseEnvelope {
  @ApiProperty({ type: CategoryEntity })
  data!: CategoryEntity;
}

/**
 * Response envelope for the admin single-category read (TASK-654): the category plus
 * the `deletionImpact` preview the delete dialog shows. Additive over
 * {@link CategoryResponseEnvelope}, so existing consumers keep working.
 */
class AdminCategoryDetailResponseEnvelope {
  @ApiProperty({ type: AdminCategoryDetailEntity })
  data!: AdminCategoryDetailEntity;
}

/**
 * Response envelope for the category delete (TASK-1775): what the delete actually did —
 * the target id (incl. a target it created) and the real moved / switched counts.
 */
class CategoryDeletionResponseEnvelope {
  @ApiProperty({ type: CategoryDeletionResultEntity })
  data!: CategoryDeletionResultEntity;
}

/**
 * Pagination metadata for paginated admin category lists.
 */
class AdminCategoryPaginationMeta {
  @ApiProperty({ description: 'Total number of items', example: 12 })
  total!: number;

  @ApiProperty({ description: 'Current page (1-based)', example: 1 })
  page!: number;

  @ApiProperty({ description: 'Items per page', example: 20 })
  limit!: number;

  @ApiProperty({ description: 'Total number of pages', example: 1 })
  totalPages!: number;
}

/**
 * Response envelope for a paginated category list with product counts.
 *
 * Declared as a decorated class (not a bare interface) so Swagger can emit a
 * schema and Orval generates a typed client hook for `GET /api/admin/categories`.
 */
class AdminCategoryListResponse {
  @ApiProperty({
    type: [CategoryWithCountEntity],
    description: 'Categories with product counts for the current page',
  })
  data!: CategoryWithCountEntity[];

  @ApiProperty({ type: AdminCategoryPaginationMeta })
  meta!: AdminCategoryPaginationMeta;
}

/**
 * Response envelope for the FULL admin category tree (TASK-291, plan 158 §6).
 *
 * Returned by the batch reorder endpoint: the whole refreshed tree, re-read after the
 * write inside the same transaction, so the client resynchronises to server truth in one
 * round trip (rollback/resync is a single state replacement, not a diff).
 *
 * EXPORTED because `GET /api/categories/admin/tree` (`category.controller.ts`) returns the
 * exact same payload and must advertise the exact same Swagger schema — one schema name,
 * one generated Orval model, no drift between the read and the write route.
 */
export class AdminCategoryTreeResponse {
  @ApiProperty({
    type: [AdminCategoryTreeNodeEntity],
    description: 'Full admin category tree (all statuses, no depth cap)',
  })
  data!: AdminCategoryTreeNodeEntity[];
}

/**
 * Controller for admin category management endpoints.
 *
 * Admin endpoints (ADMIN role required):
 *   GET    /admin/categories                  — List all categories with product counts
 *   PATCH  /admin/categories/reorder          — Batch reorder / reparent (tree)
 *   GET    /admin/categories/:id              — Get category by ID (`categories:write`
 *                                               or `categories:delete`, TASK-655)
 *   POST   /admin/categories                  — Create a new category
 *   PUT    /admin/categories/:id              — Update a category
 *   PATCH  /admin/categories/:id/deactivate   — Deactivate a category
 *   PATCH  /admin/categories/:id/activate     — Activate a category
 *   DELETE /admin/categories/:id              — Delete a subtree, moving its products
 *                                               (`categories:delete`, TASK-654)
 */
@ApiTags('Categories')
@ApiExtraModels(
  AdminCategoryListResponse,
  AdminCategoryPaginationMeta,
  CategoryWithCountEntity,
  CategoryResponseEnvelope,
  AdminCategoryTreeResponse,
  AdminCategoryTreeNodeEntity,
  AdminCategoryDetailResponseEnvelope,
  AdminCategoryDetailEntity,
  CategoryDeletionImpactEntity,
  CategoryDeletionResponseEnvelope,
  CategoryDeletionResultEntity,
  DeleteCategoryDto,
)
@Controller('admin/categories')
@UseGuards(PermissionGuard)
@RequirePermission('categories:write')
export class AdminCategoryController {
  constructor(private readonly categoryService: CategoryService) {}

  /**
   * PATCH /api/admin/categories/reorder
   *
   * Batch reorder / reparent of the category tree — the ONLY writer of `sortOrder`
   * (TASK-291, plan 158 §3.4). Each group carries the COMPLETE, FINAL child list of one
   * parent bucket; the array index becomes `sortOrder`. Applied in ONE advisory-locked
   * transaction; returns the full refreshed admin tree.
   *
   * DECLARED BEFORE the `:id` routes — otherwise `reorder` is captured as an `:id`.
   */
  @Patch('reorder')
  @HttpCode(200)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Batch reorder / reparent categories (admin)',
    operationId: 'adminCategoryControllerReorder',
  })
  @ApiResponse({
    status: 200,
    description: 'The full refreshed admin category tree',
    schema: { $ref: getSchemaPath(AdminCategoryTreeResponse) },
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation error or a rejected move (cycle / max depth / self-parent / duplicate id)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  @ApiResponse({ status: 404, description: 'Unknown category or parent id' })
  @ApiResponse({
    status: 409,
    description: 'CATEGORY_TREE_STALE — another admin changed the tree first',
  })
  async reorder(
    @Body() dto: ReorderCategoriesDto,
    @CurrentUser('id') adminUserId: string,
  ): Promise<AdminCategoryTreeResponse> {
    return { data: await this.categoryService.reorderTree(dto, adminUserId) };
  }

  /**
   * PATCH /api/admin/categories/status
   *
   * Bulk activate / deactivate (TASK-293). Writes `isActive` on exactly the named ids —
   * descendants keep their own flag, though a hidden parent hides its whole branch
   * (TASK-1032) — in one transaction, and returns the full refreshed admin tree so the
   * panel resyncs in a single round-trip (as `reorder` does).
   *
   * DECLARED BEFORE the `:id` routes, for the same reason `reorder` is — otherwise
   * `status` is captured as an `:id`.
   */
  @Patch('status')
  @HttpCode(200)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Bulk activate / deactivate categories (admin)',
    operationId: 'adminCategoryControllerSetStatusMany',
  })
  @ApiResponse({
    status: 200,
    description: 'The full refreshed admin category tree',
    schema: { $ref: getSchemaPath(AdminCategoryTreeResponse) },
  })
  @ApiResponse({ status: 400, description: 'Validation error — empty, oversized or non-UUID ids' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  @ApiResponse({ status: 404, description: 'Unknown category id' })
  async setStatusMany(
    @Body() dto: BulkCategoryStatusDto,
    @CurrentUser('id') adminUserId: string,
  ): Promise<AdminCategoryTreeResponse> {
    return { data: await this.categoryService.setStatusMany(dto.ids, dto.isActive, adminUserId) };
  }

  /**
   * GET /api/admin/categories
   *
   * Returns a paginated list of all categories with product counts.
   * Supports filtering by active status, parent, and text search.
   * Admin-only endpoint.
   */
  @Get()
  @RequireAnyPermission('categories:read', 'categories:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'List all categories with product counts (admin)' })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of categories with product counts',
    type: AdminCategoryListResponse,
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async findAllWithProductCount(
    @Query() query: CategoryListQueryDto,
  ): Promise<AdminCategoryListResponse> {
    const page = await this.categoryService.findAllWithProductCount(query);
    return { data: page.items, meta: page.meta };
  }

  /**
   * GET /api/admin/categories/:id
   *
   * Returns a category by ID.
   *
   * Opened by `categories:write` OR `categories:delete` (TASK-655): the card carries
   * `deletionImpact` and the delete dialog lives on it, so a manager trusted to delete
   * but not to edit must still be able to read it. Reading is all this grants — every
   * write route keeps its own key. `categories:read` (TASK-666) opens it too: the
   * read-only «look, do not touch» role.
   */
  @Get(':id')
  @RequireAnyPermission('categories:read', 'categories:write', 'categories:delete')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get category by ID (admin)' })
  @ApiParam({ name: 'id', description: 'Category UUID' })
  @ApiResponse({
    status: 200,
    description: 'Category found, with the preview of what deleting it would touch',
    type: AdminCategoryDetailResponseEnvelope,
  })
  @ApiResponse({ status: 404, description: 'Category not found' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — needs categories:read, categories:write or categories:delete',
  })
  async findById(@Param('id') id: string): Promise<AdminCategoryDetailResponseEnvelope> {
    const category = await this.categoryService.findByIdForAdmin(id);

    return { data: category };
  }

  /**
   * DELETE /api/admin/categories/:id
   *
   * Deletes a category AND its whole subtree (tombstones — decision B-2 of plan 178),
   * after moving every product and carousel filed in it into ONE target outside the
   * subtree, all in one transaction. Products are never deleted or deactivated. The
   * body names the target: `moveToId` (an existing category) XOR `moveToNew` (create
   * one — which additionally needs `categories:write`, checked by the service because
   * it depends on the body). An empty body (TASK-655) deletes a truly empty category
   * with no target at all.
   *
   * Answers 200 with what the delete did (TASK-1775): the target id — including the id
   * of a target `moveToNew` created — and the real moved / switched counts, counted in
   * the delete's own transaction. It used to be a bodiless 204.
   *
   * Its own permission (TASK-654): the route-level `categories:delete` REPLACES the
   * class-level `categories:write` (see `PermissionGuard.resolveRequirement`).
   */
  @Delete(':id')
  @RequirePermission('categories:delete')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Delete a category subtree, moving its products (admin)',
    operationId: 'adminCategoryControllerDelete',
  })
  @ApiParam({ name: 'id', description: 'Category UUID' })
  @ApiBody({ type: DeleteCategoryDto })
  @ApiResponse({
    status: 200,
    description:
      'Category subtree deleted, products moved (or a truly empty category deleted). The body ' +
      'reports the target (null for a target-less delete) and the real moved / switched counts',
    type: CategoryDeletionResponseEnvelope,
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation error; CATEGORY_MOVE_TARGET_REQUIRED (both modes, or neither mode for a ' +
      'category that is not truly empty — it has a subcategory, a product incl. a ' +
      'soft-deleted one, or a carousel); ' +
      'CATEGORY_MOVE_TARGET_IN_SUBTREE (the target or its parent is inside the subtree)',
  })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — needs categories:delete (and categories:write for moveToNew)',
  })
  @ApiResponse({
    status: 404,
    description: 'Category not found, or CATEGORY_MOVE_TARGET_NOT_FOUND',
  })
  @ApiResponse({
    status: 409,
    description:
      'CATEGORY_SLUG_CONFLICT (the new target slug is taken), CATEGORY_TREE_STALE ' +
      '(the subtree changed concurrently, or the branch — its subcategories, products or ' +
      'the carousels pointing into it (TASK-2612) — ' +
      'changed since the dialog read it: expectedBranchVersion no longer matches; reload ' +
      'and retry, nothing changed) or CATEGORY_MOVE_TARGET_HIDDEN ' +
      '(the moveToId target is hidden itself or under a hidden ancestor and ' +
      'allowHiddenTarget was not true — nothing changed)',
  })
  async delete(
    @Param('id') id: string,
    @Body() dto: DeleteCategoryDto,
    @CurrentUser('id') adminUserId: string,
  ): Promise<CategoryDeletionResponseEnvelope> {
    const result = await this.categoryService.delete(id, dto, adminUserId);

    return { data: CategoryDeletionResultEntity.fromResult(result) };
  }

  /**
   * POST /api/admin/categories
   *
   * Creates a new category. Admin-only endpoint.
   * Slug is auto-generated from name if not provided.
   */
  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Create a category (admin)' })
  @ApiResponse({ status: 201, description: 'Category created', type: CategoryResponseEnvelope })
  @ApiResponse({ status: 400, description: 'Invalid input data' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async create(@Body() dto: CreateCategoryDto): Promise<CategoryResponseEnvelope> {
    const category = await this.categoryService.create(dto);

    return { data: category };
  }

  /**
   * PUT /api/admin/categories/:id
   *
   * Updates an existing category. Admin-only endpoint.
   * Only provided fields will be updated.
   */
  @Put(':id')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Update a category (admin)' })
  @ApiParam({ name: 'id', description: 'Category UUID' })
  @ApiResponse({ status: 200, description: 'Category updated', type: CategoryResponseEnvelope })
  @ApiResponse({
    status: 400,
    description:
      'Invalid input data, including a missing or malformed expectedUpdatedAt (TASK-2537)',
  })
  @ApiResponse({ status: 404, description: 'Category not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the category’s `updatedAt`: a ' +
      'colleague saved, toggled or moved it since the form loaded; nothing was written, ' +
      'reload and retry (TASK-2537). Also SLUG_CONFLICT when the slug is already taken',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateCategoryDto,
    @CurrentUser('id') adminUserId: string,
  ): Promise<CategoryResponseEnvelope> {
    const { expectedUpdatedAt, ...input } = dto;
    const category = await this.categoryService.update(id, input, expectedUpdatedAt, adminUserId);

    return { data: category };
  }

  /**
   * PATCH /api/admin/categories/:id/deactivate
   *
   * Deactivates a category (sets isActive = false). Admin-only endpoint.
   */
  @Patch(':id/deactivate')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Deactivate a category (admin)' })
  @ApiParam({ name: 'id', description: 'Category UUID' })
  @ApiResponse({ status: 200, description: 'Category deactivated', type: CategoryResponseEnvelope })
  @ApiResponse({ status: 400, description: 'Missing or malformed expectedUpdatedAt (TASK-2673)' })
  @ApiResponse({ status: 404, description: 'Category not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the category’s `updatedAt`: a ' +
      'colleague edited or toggled it since the list loaded; nothing was written, reload ' +
      'the list and retry (TASK-2673)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async deactivate(
    @Param('id') id: string,
    @Body() dto: ExpectedUpdatedAtDto,
    @CurrentUser('id') adminUserId: string,
  ): Promise<CategoryResponseEnvelope> {
    const category = await this.categoryService.deactivate(id, dto.expectedUpdatedAt, adminUserId);

    return { data: category };
  }

  /**
   * PATCH /api/admin/categories/:id/activate
   *
   * Activates a category (sets isActive = true). Admin-only endpoint.
   */
  @Patch(':id/activate')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Activate a category (admin)' })
  @ApiParam({ name: 'id', description: 'Category UUID' })
  @ApiResponse({ status: 200, description: 'Category activated', type: CategoryResponseEnvelope })
  @ApiResponse({ status: 400, description: 'Missing or malformed expectedUpdatedAt (TASK-2673)' })
  @ApiResponse({ status: 404, description: 'Category not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the category’s `updatedAt`: a ' +
      'colleague edited or toggled it since the list loaded; nothing was written, reload ' +
      'the list and retry (TASK-2673)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async activate(
    @Param('id') id: string,
    @Body() dto: ExpectedUpdatedAtDto,
    @CurrentUser('id') adminUserId: string,
  ): Promise<CategoryResponseEnvelope> {
    const category = await this.categoryService.activate(id, dto.expectedUpdatedAt, adminUserId);

    return { data: category };
  }
}
