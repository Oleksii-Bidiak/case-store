import { Controller, Get, Post, Patch, Param, Body, Query, UseGuards } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiProperty,
  ApiExtraModels,
} from '@nestjs/swagger';
import { ProductGroupService } from './product-group.service';
import { CreateProductGroupDto, UpdateProductGroupDto, ProductGroupListQueryDto } from './dto';
import { PermissionGuard, RequirePermission } from '../auth/permissions';
import { ProductGroupSummaryEntity, ProductGroupDetailEntity } from './entities';

/**
 * Response envelope for a single product group (admin detail view).
 */
class ProductGroupResponseEnvelope {
  @ApiProperty({ type: ProductGroupDetailEntity })
  data!: ProductGroupDetailEntity;
}

/**
 * Pagination metadata for the product-group list (TASK-357).
 */
class ProductGroupPaginationMeta {
  @ApiProperty({ description: 'Total number of items matching the filters', example: 5 })
  total!: number;

  @ApiProperty({ description: 'Current page (1-based)', example: 1 })
  page!: number;

  @ApiProperty({ description: 'Items per page — equals `total` for an unpaginated read' })
  limit!: number;

  @ApiProperty({ description: 'Total number of pages', example: 1 })
  totalPages!: number;
}

/**
 * Response envelope for the product group list.
 */
class ProductGroupListResponse {
  @ApiProperty({ type: [ProductGroupSummaryEntity] })
  data!: ProductGroupSummaryEntity[];

  @ApiProperty({ type: ProductGroupPaginationMeta })
  meta!: ProductGroupPaginationMeta;
}

/**
 * Admin product-group management (TASK-142).
 *
 *   GET   /api/product-groups        — List groups (axes + position counts)
 *   GET   /api/product-groups/:id    — Get a group with axes and positions
 *   POST  /api/product-groups        — Create a group
 *   PATCH /api/product-groups/:id    — Update a group (name / axes / active)
 *
 * All endpoints require the ADMIN role.
 */
@ApiTags('Product Groups')
@ApiExtraModels(
  ProductGroupSummaryEntity,
  ProductGroupDetailEntity,
  ProductGroupResponseEnvelope,
  ProductGroupPaginationMeta,
  ProductGroupListResponse,
)
@Controller('product-groups')
@UseGuards(PermissionGuard)
@RequirePermission('products:read')
export class ProductGroupController {
  constructor(private readonly service: ProductGroupService) {}

  @Get()
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'List product groups, optional search + pagination (admin)' })
  @ApiResponse({
    status: 200,
    description: 'List of product groups (complete list when page/limit are omitted)',
    type: ProductGroupListResponse,
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async findAll(@Query() query: ProductGroupListQueryDto): Promise<ProductGroupListResponse> {
    const page = await this.service.findAll(query);
    return { data: page.items, meta: page.meta };
  }

  @Get(':id')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get a product group with axes and positions (admin)' })
  @ApiParam({ name: 'id', description: 'Product group UUID' })
  @ApiResponse({
    status: 200,
    description: 'Product group found',
    type: ProductGroupResponseEnvelope,
  })
  @ApiResponse({ status: 404, description: 'Product group not found' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async findById(@Param('id') id: string): Promise<ProductGroupResponseEnvelope> {
    const data = await this.service.findById(id);
    return { data };
  }

  @Post()
  @RequirePermission('products:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Create a product group (admin)' })
  @ApiResponse({
    status: 201,
    description: 'Product group created',
    type: ProductGroupResponseEnvelope,
  })
  @ApiResponse({ status: 400, description: 'Invalid input data' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async create(@Body() dto: CreateProductGroupDto): Promise<ProductGroupResponseEnvelope> {
    const data = await this.service.create(dto);
    return { data };
  }

  @Patch(':id')
  @RequirePermission('products:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Update a product group (admin)' })
  @ApiParam({ name: 'id', description: 'Product group UUID' })
  @ApiResponse({
    status: 200,
    description: 'Product group updated',
    type: ProductGroupResponseEnvelope,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid input data, or a missing or malformed expectedUpdatedAt',
  })
  @ApiResponse({ status: 404, description: 'Product group not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the group’s `updatedAt`: a ' +
      'colleague saved its name, flag or axes since the form loaded; nothing was written, ' +
      'reload and retry (TASK-2537)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateProductGroupDto,
  ): Promise<ProductGroupResponseEnvelope> {
    const data = await this.service.update(id, dto);
    return { data };
  }
}
