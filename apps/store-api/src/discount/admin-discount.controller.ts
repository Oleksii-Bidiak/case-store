import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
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
import { ExpectedUpdatedAtQueryDto } from '../common/concurrency';
import { DiscountService } from './discount.service';
import { CreateDiscountDto, UpdateDiscountDto, DiscountListQueryDto } from './dto';
import { DiscountEntity } from './entities';
import { PermissionGuard, RequireAnyPermission, RequirePermission } from '../auth/permissions';

/** Response envelope for a single discount. */
class DiscountResponseEnvelope {
  @ApiProperty({ type: DiscountEntity })
  data!: DiscountEntity;
}

/** Pagination metadata for the admin discount list. */
class AdminDiscountPaginationMeta {
  @ApiProperty({ description: 'Total number of items', example: 12 })
  total!: number;

  @ApiProperty({ description: 'Current page (1-based)', example: 1 })
  page!: number;

  @ApiProperty({ description: 'Items per page', example: 20 })
  limit!: number;

  @ApiProperty({ description: 'Total number of pages', example: 1 })
  totalPages!: number;
}

/** Response envelope for a paginated discount list. */
class AdminDiscountListResponse {
  @ApiProperty({ type: [DiscountEntity], description: 'Discounts for the current page' })
  data!: DiscountEntity[];

  @ApiProperty({ type: AdminDiscountPaginationMeta })
  meta!: AdminDiscountPaginationMeta;
}

/**
 * Admin discount management (ADMIN role required).
 *
 *   GET    /api/admin/discounts        — paginated list (filter + search)
 *   POST   /api/admin/discounts        — create a code
 *   GET    /api/admin/discounts/:id    — get one
 *   PATCH  /api/admin/discounts/:id    — update
 *   DELETE /api/admin/discounts/:id    — soft-deactivate (`?expectedUpdatedAt=`, TASK-2673)
 */
@ApiTags('Discounts')
@ApiExtraModels(
  DiscountEntity,
  DiscountResponseEnvelope,
  AdminDiscountListResponse,
  AdminDiscountPaginationMeta,
)
@Controller('admin/discounts')
@UseGuards(PermissionGuard)
@RequirePermission('discounts:write')
export class AdminDiscountController {
  constructor(private readonly discountService: DiscountService) {}

  /** GET /api/admin/discounts — paginated list. */
  @Get()
  @RequireAnyPermission('discounts:read', 'discounts:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'List discounts (admin)', operationId: 'adminListDiscounts' })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of discounts',
    type: AdminDiscountListResponse,
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async list(@Query() query: DiscountListQueryDto): Promise<AdminDiscountListResponse> {
    const page = await this.discountService.list(query);
    return { data: page.items, meta: page.meta };
  }

  /** GET /api/admin/discounts/:id — get one. */
  @Get(':id')
  @RequireAnyPermission('discounts:read', 'discounts:write')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get a discount by id (admin)', operationId: 'adminGetDiscount' })
  @ApiParam({ name: 'id', description: 'Discount UUID' })
  @ApiResponse({ status: 200, description: 'Discount found', type: DiscountResponseEnvelope })
  @ApiResponse({ status: 404, description: 'Discount not found' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async getById(@Param('id') id: string): Promise<DiscountResponseEnvelope> {
    const discount = await this.discountService.getById(id);
    return { data: discount };
  }

  /** POST /api/admin/discounts — create a code. */
  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Create a discount (admin)', operationId: 'adminCreateDiscount' })
  @ApiResponse({ status: 201, description: 'Discount created', type: DiscountResponseEnvelope })
  @ApiResponse({ status: 400, description: 'Invalid input or duplicate code' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async create(@Body() dto: CreateDiscountDto): Promise<DiscountResponseEnvelope> {
    const discount = await this.discountService.create(dto);
    return { data: discount };
  }

  /** PATCH /api/admin/discounts/:id — update. */
  @Patch(':id')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Update a discount (admin)', operationId: 'adminUpdateDiscount' })
  @ApiParam({ name: 'id', description: 'Discount UUID' })
  @ApiResponse({ status: 200, description: 'Discount updated', type: DiscountResponseEnvelope })
  @ApiResponse({
    status: 400,
    description: 'Invalid input (including a missing expectedUpdatedAt) or duplicate code',
  })
  @ApiResponse({ status: 404, description: 'Discount not found' })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE (expectedUpdatedAt is no longer current — a colleague saved first; ' +
      'reload and retry, TASK-2537)',
  })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateDiscountDto,
  ): Promise<DiscountResponseEnvelope> {
    const discount = await this.discountService.update(id, dto);
    return { data: discount };
  }

  /** DELETE /api/admin/discounts/:id — soft-deactivate. */
  @Delete(':id')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Deactivate a discount (admin)',
    operationId: 'adminDeactivateDiscount',
  })
  @ApiParam({ name: 'id', description: 'Discount UUID' })
  @ApiResponse({
    status: 200,
    description: 'Discount deactivated — the discount as stored, with its new `updatedAt`',
    type: DiscountResponseEnvelope,
  })
  @ApiResponse({ status: 400, description: 'Missing or malformed expectedUpdatedAt (TASK-2673)' })
  @ApiResponse({ status: 404, description: 'Discount not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the discount’s `updatedAt`: a ' +
      'colleague edited or toggled it since the list loaded; nothing was written, reload ' +
      'the list and retry (TASK-2673)',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async deactivate(
    @Param('id') id: string,
    @Query() query: ExpectedUpdatedAtQueryDto,
  ): Promise<DiscountResponseEnvelope> {
    const discount = await this.discountService.deactivate(id, query.expectedUpdatedAt);
    return { data: discount };
  }
}
