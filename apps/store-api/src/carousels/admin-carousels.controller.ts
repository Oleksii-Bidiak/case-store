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
  HttpCode,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiProperty,
  ApiExtraModels,
} from '@nestjs/swagger';
import { ExpectedUpdatedAtDto } from '../common/concurrency';
import { CarouselService } from './carousels.service';
import {
  CreateCarouselDto,
  UpdateCarouselDto,
  AdminCarouselListQueryDto,
  SetCarouselItemsDto,
  ReorderCarouselsDto,
} from './dto';
import { PermissionGuard, RequireAnyPermission, RequirePermission } from '../auth/permissions';
import { CarouselEntity, CarouselItemEntity, CarouselItemProductEntity } from './entities';

/**
 * Pagination metadata for the admin carousel list (TASK-357).
 */
class AdminCarouselPaginationMeta {
  @ApiProperty({ description: 'Total number of items matching the filters', example: 4 })
  total!: number;

  @ApiProperty({ description: 'Current page (1-based)', example: 1 })
  page!: number;

  @ApiProperty({ description: 'Items per page — equals `total` for an unpaginated read' })
  limit!: number;

  @ApiProperty({ description: 'Total number of pages', example: 1 })
  totalPages!: number;
}

/**
 * Response envelope for an admin carousel list (published + drafts).
 */
class AdminCarouselListResponse {
  @ApiProperty({
    type: [CarouselEntity],
    description: 'Carousels (all statuses, optionally filtered)',
  })
  data!: CarouselEntity[];

  @ApiProperty({ type: AdminCarouselPaginationMeta })
  meta!: AdminCarouselPaginationMeta;
}

/**
 * Response envelope for a single carousel.
 */
class CarouselResponseEnvelope {
  @ApiProperty({ type: CarouselEntity })
  data!: CarouselEntity;
}

/**
 * Response envelope for a carousel's hand-picked item list.
 */
class CarouselItemListMeta {
  @ApiProperty({
    description:
      'The version of the item list (sha256 over product + position, TASK-2537). Send it ' +
      'back as `expectedVersion` to `PUT /admin/carousels/:id/items`; if the list changed ' +
      'since, that write is refused with 409 STALE_WRITE. Independent of the carousel’s ' +
      '`updatedAt`: saving the carousel form does not move it, and saving the items does ' +
      'not move the carousel’s.',
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    pattern: '^[a-f0-9]{64}$',
  })
  version!: string;
}

class CarouselItemListResponse {
  @ApiProperty({
    type: [CarouselItemEntity],
    description: 'Hand-picked items ordered by sort order, with product summaries',
  })
  data!: CarouselItemEntity[];

  @ApiProperty({ type: CarouselItemListMeta })
  meta!: CarouselItemListMeta;
}

/**
 * Controller for admin carousel management (ADMIN role required).
 *
 *   GET    /api/admin/carousels                — list all carousels (all statuses,
 *                                                optional ?status=)
 *   PATCH  /api/admin/carousels/reorder        — reorder the (single) carousel list
 *   GET    /api/admin/carousels/:id            — carousel by ID
 *   POST   /api/admin/carousels                — create
 *   PUT    /api/admin/carousels/:id            — full update
 *   PATCH  /api/admin/carousels/:id/publish    — set status = PUBLISHED
 *   PATCH  /api/admin/carousels/:id/unpublish  — set status = DRAFT
 *   DELETE /api/admin/carousels/:id            — hard delete (items cascade)
 *   GET    /api/admin/carousels/:id/items      — hand-picked items (MANUAL)
 *   PUT    /api/admin/carousels/:id/items      — full-replace hand-picked items
 */
@ApiTags('Carousels')
@ApiExtraModels(
  AdminCarouselListResponse,
  AdminCarouselPaginationMeta,
  CarouselEntity,
  CarouselResponseEnvelope,
  CarouselItemEntity,
  CarouselItemProductEntity,
  CarouselItemListMeta,
  CarouselItemListResponse,
)
@Controller('admin/carousels')
@UseGuards(PermissionGuard)
@RequirePermission('carousels:write')
export class AdminCarouselController {
  constructor(private readonly carouselService: CarouselService) {}

  @Get()
  @RequireAnyPermission('carousels:read', 'carousels:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary:
      'List all carousels — all statuses, optional status filter, search and pagination (admin)',
  })
  @ApiResponse({
    status: 200,
    description: 'List of carousels (complete list when page/limit are omitted)',
    type: AdminCarouselListResponse,
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async findAll(@Query() query: AdminCarouselListQueryDto): Promise<AdminCarouselListResponse> {
    const page = await this.carouselService.findAllAdmin(query);
    return { data: page.items, meta: page.meta };
  }

  /**
   * PATCH /api/admin/carousels/reorder (TASK-428)
   *
   * Rewrites the COMPLETE ordering of the carousel list — the array index becomes
   * `sortOrder` — in one advisory-locked transaction, and returns the full refreshed admin
   * carousel list. One global list since TASK-660; the homepage order belongs to the
   * homepage blocks (`PATCH /api/admin/home-blocks/reorder`).
   *
   * DECLARED BEFORE the `:id` routes — otherwise `reorder` is captured as an `:id`.
   */
  @Patch('reorder')
  @HttpCode(200)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Reorder the carousel list (admin)',
    operationId: 'adminCarouselControllerReorder',
  })
  @ApiResponse({
    status: 200,
    description: 'The full refreshed admin carousel list',
    type: AdminCarouselListResponse,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation error (e.g. no `expectedIds`) or REORDER_DUPLICATE_ID',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  @ApiResponse({ status: 404, description: 'REORDER_NOT_FOUND — an id is not a carousel' })
  @ApiResponse({
    status: 409,
    description:
      'REORDER_STALE — the list changed since this tab loaded it (`expectedIds` no longer matches: another tab reordered, added or removed an item); nothing is written — reload and retry',
  })
  async reorder(@Body() dto: ReorderCarouselsDto): Promise<AdminCarouselListResponse> {
    const page = await this.carouselService.reorder(dto);
    return { data: page.items, meta: page.meta };
  }

  @Get(':id')
  @RequireAnyPermission('carousels:read', 'carousels:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get a carousel by ID (admin)' })
  @ApiParam({ name: 'id', description: 'Carousel UUID' })
  @ApiResponse({ status: 200, description: 'Carousel found', type: CarouselResponseEnvelope })
  @ApiResponse({ status: 404, description: 'Carousel not found' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async findById(@Param('id') id: string): Promise<CarouselResponseEnvelope> {
    const carousel = await this.carouselService.findByIdAdmin(id);

    return { data: carousel };
  }

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Create a carousel (admin)' })
  @ApiResponse({ status: 201, description: 'Carousel created', type: CarouselResponseEnvelope })
  @ApiResponse({ status: 400, description: 'Invalid input data' })
  @ApiResponse({ status: 404, description: 'Category not found (source = CATEGORY)' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async create(@Body() dto: CreateCarouselDto): Promise<CarouselResponseEnvelope> {
    const carousel = await this.carouselService.create(dto);

    return { data: carousel };
  }

  @Put(':id')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Update a carousel (admin)' })
  @ApiParam({ name: 'id', description: 'Carousel UUID' })
  @ApiResponse({ status: 200, description: 'Carousel updated', type: CarouselResponseEnvelope })
  @ApiResponse({
    status: 400,
    description:
      'Invalid input data, including a missing or malformed expectedUpdatedAt (TASK-2537)',
  })
  @ApiResponse({ status: 404, description: 'Carousel (or target category) not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the carousel’s `updatedAt`: a ' +
      'colleague saved or published it since the form loaded; nothing was written, reload ' +
      'and retry (TASK-2537). The item list is guarded separately (`PUT …/items`)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateCarouselDto,
  ): Promise<CarouselResponseEnvelope> {
    const { expectedUpdatedAt, ...input } = dto;
    const carousel = await this.carouselService.update(id, input, expectedUpdatedAt);

    return { data: carousel };
  }

  @Patch(':id/publish')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Publish a carousel (admin)' })
  @ApiParam({ name: 'id', description: 'Carousel UUID' })
  @ApiResponse({ status: 200, description: 'Carousel published', type: CarouselResponseEnvelope })
  @ApiResponse({ status: 400, description: 'Missing or malformed expectedUpdatedAt (TASK-2673)' })
  @ApiResponse({ status: 404, description: 'Carousel not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the carousel’s `updatedAt`: a ' +
      'colleague edited, published or unpublished it since the list loaded; nothing was ' +
      'written, reload the list and retry (TASK-2673)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async publish(
    @Param('id') id: string,
    @Body() dto: ExpectedUpdatedAtDto,
  ): Promise<CarouselResponseEnvelope> {
    const carousel = await this.carouselService.publish(id, dto.expectedUpdatedAt);

    return { data: carousel };
  }

  @Patch(':id/unpublish')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Unpublish a carousel (admin)' })
  @ApiParam({ name: 'id', description: 'Carousel UUID' })
  @ApiResponse({ status: 200, description: 'Carousel unpublished', type: CarouselResponseEnvelope })
  @ApiResponse({ status: 400, description: 'Missing or malformed expectedUpdatedAt (TASK-2673)' })
  @ApiResponse({ status: 404, description: 'Carousel not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the carousel’s `updatedAt`: a ' +
      'colleague edited, published or unpublished it since the list loaded; nothing was ' +
      'written, reload the list and retry (TASK-2673)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async unpublish(
    @Param('id') id: string,
    @Body() dto: ExpectedUpdatedAtDto,
  ): Promise<CarouselResponseEnvelope> {
    const carousel = await this.carouselService.unpublish(id, dto.expectedUpdatedAt);

    return { data: carousel };
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Delete a carousel (admin)' })
  @ApiParam({ name: 'id', description: 'Carousel UUID' })
  @ApiResponse({ status: 204, description: 'Carousel deleted (items cascade)' })
  @ApiResponse({ status: 404, description: 'Carousel not found' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async delete(@Param('id') id: string): Promise<void> {
    await this.carouselService.delete(id);
  }

  @Get(':id/items')
  @RequireAnyPermission('carousels:read', 'carousels:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: "Get a carousel's hand-picked items (admin)" })
  @ApiParam({ name: 'id', description: 'Carousel UUID' })
  @ApiResponse({ status: 200, description: 'Current items', type: CarouselItemListResponse })
  @ApiResponse({ status: 404, description: 'Carousel not found' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async getItems(@Param('id') id: string): Promise<CarouselItemListResponse> {
    const { items, version } = await this.carouselService.getItems(id);

    return { data: items, meta: { version } };
  }

  @Put(':id/items')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: "Full-replace a carousel's hand-picked items (admin)" })
  @ApiParam({ name: 'id', description: 'Carousel UUID' })
  @ApiResponse({
    status: 200,
    description: 'Replaced items, with the version this write produced',
    type: CarouselItemListResponse,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid input data, including a missing or malformed expectedVersion (TASK-2537)',
  })
  @ApiResponse({ status: 404, description: 'Carousel not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedVersion is no longer the list’s `meta.version`: a ' +
      'colleague replaced the items since the page loaded; nothing was written, reload and ' +
      'retry (TASK-2537)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async setItems(
    @Param('id') id: string,
    @Body() dto: SetCarouselItemsDto,
  ): Promise<CarouselItemListResponse> {
    const { expectedVersion, ...input } = dto;
    const { items, version } = await this.carouselService.setItems(id, input, expectedVersion);

    return { data: items, meta: { version } };
  }
}
