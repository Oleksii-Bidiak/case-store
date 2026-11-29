import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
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
import { DeviceService } from './device.service';
import {
  CreateDeviceBrandDto,
  UpdateDeviceBrandDto,
  CreateDeviceModelDto,
  UpdateDeviceModelDto,
  DeviceModelListQueryDto,
  DeviceBrandListQueryDto,
  ReorderDeviceBrandsDto,
} from './dto';
import { PermissionGuard, RequireAnyPermission, RequirePermission } from '../auth/permissions';
// The `auth/decorators` sub-barrel, NOT the `../auth` barrel: the barrel pulls the auth module in and the
// resulting require cycle leaves `CurrentUser` undefined at decorator-evaluation time.
import { CurrentUser } from '../auth/decorators';
import { DeviceBrandEntity, DeviceModelEntity } from './entities';

/** Envelope for a single device brand. */
class DeviceBrandResponseEnvelope {
  @ApiProperty({ type: DeviceBrandEntity })
  data!: DeviceBrandEntity;
}

/** Pagination metadata for the admin device-brand list (TASK-357). */
class AdminDeviceBrandPaginationMeta {
  @ApiProperty({ description: 'Total number of items matching the filters', example: 6 })
  total!: number;

  @ApiProperty({ description: 'Current page (1-based)', example: 1 })
  page!: number;

  @ApiProperty({ description: 'Items per page — equals `total` for an unpaginated read' })
  limit!: number;

  @ApiProperty({ description: 'Total number of pages', example: 1 })
  totalPages!: number;
}

/**
 * Envelope for the admin device-brand list (with model counts).
 *
 * Shared with the reorder route on purpose — the admin panel writes the reorder
 * response into the list query's cache, so the two must not drift.
 */
class AdminDeviceBrandListResponse {
  @ApiProperty({ type: [DeviceBrandEntity], description: 'Device brands with model counts' })
  data!: DeviceBrandEntity[];

  @ApiProperty({ type: AdminDeviceBrandPaginationMeta })
  meta!: AdminDeviceBrandPaginationMeta;
}

/** Envelope for a single device model. */
class DeviceModelResponseEnvelope {
  @ApiProperty({ type: DeviceModelEntity })
  data!: DeviceModelEntity;
}

/** Pagination metadata for the admin device-model list. */
class AdminDeviceModelPaginationMeta {
  @ApiProperty({ description: 'Total number of items', example: 42 })
  total!: number;

  @ApiProperty({ description: 'Current page (1-based)', example: 1 })
  page!: number;

  @ApiProperty({ description: 'Items per page', example: 50 })
  limit!: number;

  @ApiProperty({ description: 'Total number of pages', example: 1 })
  totalPages!: number;
}

/** Envelope for the paginated admin device-model list. */
class AdminDeviceModelListResponse {
  @ApiProperty({ type: [DeviceModelEntity], description: 'Device models for the current page' })
  data!: DeviceModelEntity[];

  @ApiProperty({ type: AdminDeviceModelPaginationMeta })
  meta!: AdminDeviceModelPaginationMeta;
}

/**
 * Admin device-taxonomy management (TASK-190). ADMIN role required for every
 * route. Covers full CRUD + an `isActive` toggle for both device brands and
 * device models.
 */
@ApiTags('Devices')
@ApiExtraModels(
  DeviceBrandEntity,
  DeviceModelEntity,
  DeviceBrandResponseEnvelope,
  AdminDeviceBrandPaginationMeta,
  AdminDeviceBrandListResponse,
  DeviceModelResponseEnvelope,
  AdminDeviceModelPaginationMeta,
  AdminDeviceModelListResponse,
)
@Controller('admin/devices')
@UseGuards(PermissionGuard)
@RequirePermission('devices:write')
@ApiBearerAuth('access-token')
export class AdminDeviceController {
  constructor(private readonly deviceService: DeviceService) {}

  // ─── Device brands ────────────────────────────────────────────────────────

  @Get('brands')
  @RequireAnyPermission('devices:read', 'devices:write')
  @ApiOperation({
    summary: 'List device brands with model counts, optional search + pagination (admin)',
    operationId: 'adminDeviceControllerFindBrands',
  })
  @ApiResponse({
    status: 200,
    description: 'Device brands (complete list when page/limit are omitted)',
    type: AdminDeviceBrandListResponse,
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async findBrands(@Query() query: DeviceBrandListQueryDto): Promise<AdminDeviceBrandListResponse> {
    const page = await this.deviceService.getBrandsWithCount(query);
    return { data: page.items, meta: page.meta };
  }

  /**
   * PATCH /api/admin/devices/brands/reorder (TASK-295)
   *
   * Rewrites the COMPLETE ordering of the device-brand list — the array index becomes
   * `sortOrder` — in one advisory-locked transaction, and returns the refreshed admin list.
   *
   * DECLARED BEFORE `brands/:id` — otherwise `reorder` is captured as an `:id`.
   */
  @Patch('brands/reorder')
  @HttpCode(200)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Reorder device brands (admin)',
    operationId: 'adminDeviceControllerReorderBrands',
  })
  @ApiResponse({
    status: 200,
    description: 'The refreshed admin device-brand list',
    type: AdminDeviceBrandListResponse,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation error (e.g. no `expectedIds`), or REORDER_DUPLICATE_ID',
  })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  @ApiResponse({ status: 404, description: 'REORDER_NOT_FOUND — an unknown device brand id' })
  @ApiResponse({
    status: 409,
    description:
      'REORDER_STALE — the list changed since this tab loaded it (`expectedIds` no longer matches: another tab reordered, added or removed an item); nothing is written — reload and retry',
  })
  async reorderBrands(
    @Body() dto: ReorderDeviceBrandsDto,
    @CurrentUser('id') adminUserId: string,
  ): Promise<AdminDeviceBrandListResponse> {
    const page = await this.deviceService.reorderBrands(dto, adminUserId);
    return { data: page.items, meta: page.meta };
  }

  @Get('brands/:id')
  @RequireAnyPermission('devices:read', 'devices:write')
  @ApiOperation({ summary: 'Get device brand by ID (admin)' })
  @ApiParam({ name: 'id', description: 'Device brand UUID' })
  @ApiResponse({ status: 200, description: 'Device brand', type: DeviceBrandResponseEnvelope })
  @ApiResponse({ status: 404, description: 'Device brand not found' })
  async findBrandById(@Param('id') id: string): Promise<DeviceBrandResponseEnvelope> {
    return { data: await this.deviceService.findBrandById(id) };
  }

  @Post('brands')
  @ApiOperation({ summary: 'Create a device brand (admin)' })
  @ApiResponse({
    status: 201,
    description: 'Device brand created',
    type: DeviceBrandResponseEnvelope,
  })
  @ApiResponse({ status: 400, description: 'Invalid input data' })
  async createBrand(@Body() dto: CreateDeviceBrandDto): Promise<DeviceBrandResponseEnvelope> {
    return { data: await this.deviceService.createBrand(dto) };
  }

  @Put('brands/:id')
  @ApiOperation({ summary: 'Update a device brand (admin)' })
  @ApiParam({ name: 'id', description: 'Device brand UUID' })
  @ApiResponse({
    status: 200,
    description: 'Device brand updated',
    type: DeviceBrandResponseEnvelope,
  })
  @ApiResponse({
    status: 400,
    description:
      'Invalid input data, including a missing or malformed expectedUpdatedAt (TASK-2537)',
  })
  @ApiResponse({ status: 404, description: 'Device brand not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the device brand’s `updatedAt`: a ' +
      'colleague saved, toggled or reordered it since the form loaded; nothing was written, ' +
      'reload and retry (TASK-2537). Also DEVICE_BRAND_SLUG_CONFLICT when the slug is taken',
  })
  async updateBrand(
    @Param('id') id: string,
    @Body() dto: UpdateDeviceBrandDto,
  ): Promise<DeviceBrandResponseEnvelope> {
    const { expectedUpdatedAt, ...input } = dto;
    return { data: await this.deviceService.updateBrand(id, input, expectedUpdatedAt) };
  }

  @Patch('brands/:id/activate')
  @ApiOperation({ summary: 'Activate a device brand (admin)' })
  @ApiParam({ name: 'id', description: 'Device brand UUID' })
  @ApiResponse({
    status: 200,
    description: 'Device brand activated',
    type: DeviceBrandResponseEnvelope,
  })
  @ApiResponse({ status: 400, description: 'Missing or malformed expectedUpdatedAt (TASK-2673)' })
  @ApiResponse({ status: 404, description: 'Device brand not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the device brand’s `updatedAt`: a ' +
      'colleague edited or toggled it since the list loaded; nothing was written, reload ' +
      'the list and retry (TASK-2673)',
  })
  async activateBrand(
    @Param('id') id: string,
    @Body() dto: ExpectedUpdatedAtDto,
  ): Promise<DeviceBrandResponseEnvelope> {
    return { data: await this.deviceService.setBrandActive(id, true, dto.expectedUpdatedAt) };
  }

  @Patch('brands/:id/deactivate')
  @ApiOperation({ summary: 'Deactivate a device brand (admin)' })
  @ApiParam({ name: 'id', description: 'Device brand UUID' })
  @ApiResponse({
    status: 200,
    description: 'Device brand deactivated',
    type: DeviceBrandResponseEnvelope,
  })
  @ApiResponse({ status: 400, description: 'Missing or malformed expectedUpdatedAt (TASK-2673)' })
  @ApiResponse({ status: 404, description: 'Device brand not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the device brand’s `updatedAt`: a ' +
      'colleague edited or toggled it since the list loaded; nothing was written, reload ' +
      'the list and retry (TASK-2673)',
  })
  async deactivateBrand(
    @Param('id') id: string,
    @Body() dto: ExpectedUpdatedAtDto,
  ): Promise<DeviceBrandResponseEnvelope> {
    return { data: await this.deviceService.setBrandActive(id, false, dto.expectedUpdatedAt) };
  }

  // ─── Device models ────────────────────────────────────────────────────────

  @Get('models')
  @RequireAnyPermission('devices:read', 'devices:write')
  @ApiOperation({
    summary: 'List device models (admin, paginated)',
    operationId: 'adminDeviceControllerFindModels',
  })
  @ApiResponse({ status: 200, description: 'Device models', type: AdminDeviceModelListResponse })
  @ApiResponse({ status: 403, description: 'Forbidden — admin access required' })
  async findModels(@Query() query: DeviceModelListQueryDto): Promise<AdminDeviceModelListResponse> {
    const page = await this.deviceService.getModelsPaginated(query);
    return { data: page.items, meta: page.meta };
  }

  @Get('models/:id')
  @RequireAnyPermission('devices:read', 'devices:write')
  @ApiOperation({ summary: 'Get device model by ID (admin)' })
  @ApiParam({ name: 'id', description: 'Device model UUID' })
  @ApiResponse({ status: 200, description: 'Device model', type: DeviceModelResponseEnvelope })
  @ApiResponse({ status: 404, description: 'Device model not found' })
  async findModelById(@Param('id') id: string): Promise<DeviceModelResponseEnvelope> {
    return { data: await this.deviceService.findModelById(id) };
  }

  @Post('models')
  @ApiOperation({ summary: 'Create a device model (admin)' })
  @ApiResponse({
    status: 201,
    description: 'Device model created',
    type: DeviceModelResponseEnvelope,
  })
  @ApiResponse({ status: 400, description: 'Invalid input data' })
  @ApiResponse({ status: 404, description: 'Device brand not found' })
  async createModel(@Body() dto: CreateDeviceModelDto): Promise<DeviceModelResponseEnvelope> {
    return { data: await this.deviceService.createModel(dto) };
  }

  @Put('models/:id')
  @ApiOperation({ summary: 'Update a device model (admin)' })
  @ApiParam({ name: 'id', description: 'Device model UUID' })
  @ApiResponse({
    status: 200,
    description: 'Device model updated',
    type: DeviceModelResponseEnvelope,
  })
  @ApiResponse({
    status: 400,
    description:
      'Invalid input data, including a missing or malformed expectedUpdatedAt (TASK-2537)',
  })
  @ApiResponse({ status: 404, description: 'Device model (or the new device brand) not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the device model’s `updatedAt`: a ' +
      'colleague saved or toggled it since the form loaded; nothing was written (no slug ' +
      'redirect either), reload and retry (TASK-2537). Also DEVICE_MODEL_SLUG_CONFLICT when ' +
      'the slug is taken',
  })
  async updateModel(
    @Param('id') id: string,
    @Body() dto: UpdateDeviceModelDto,
  ): Promise<DeviceModelResponseEnvelope> {
    const { expectedUpdatedAt, ...input } = dto;
    return { data: await this.deviceService.updateModel(id, input, expectedUpdatedAt) };
  }

  @Patch('models/:id/activate')
  @ApiOperation({ summary: 'Activate a device model (admin)' })
  @ApiParam({ name: 'id', description: 'Device model UUID' })
  @ApiResponse({
    status: 200,
    description: 'Device model activated',
    type: DeviceModelResponseEnvelope,
  })
  @ApiResponse({ status: 400, description: 'Missing or malformed expectedUpdatedAt (TASK-2673)' })
  @ApiResponse({ status: 404, description: 'Device model not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the device model’s `updatedAt`: a ' +
      'colleague edited or toggled it since the list loaded; nothing was written, reload ' +
      'the list and retry (TASK-2673)',
  })
  async activateModel(
    @Param('id') id: string,
    @Body() dto: ExpectedUpdatedAtDto,
  ): Promise<DeviceModelResponseEnvelope> {
    return { data: await this.deviceService.setModelActive(id, true, dto.expectedUpdatedAt) };
  }

  @Patch('models/:id/deactivate')
  @ApiOperation({ summary: 'Deactivate a device model (admin)' })
  @ApiParam({ name: 'id', description: 'Device model UUID' })
  @ApiResponse({
    status: 200,
    description: 'Device model deactivated',
    type: DeviceModelResponseEnvelope,
  })
  @ApiResponse({ status: 400, description: 'Missing or malformed expectedUpdatedAt (TASK-2673)' })
  @ApiResponse({ status: 404, description: 'Device model not found' })
  @ApiResponse({
    status: 409,
    description:
      'error: STALE_WRITE — expectedUpdatedAt is no longer the device model’s `updatedAt`: a ' +
      'colleague edited or toggled it since the list loaded; nothing was written, reload ' +
      'the list and retry (TASK-2673)',
  })
  async deactivateModel(
    @Param('id') id: string,
    @Body() dto: ExpectedUpdatedAtDto,
  ): Promise<DeviceModelResponseEnvelope> {
    return { data: await this.deviceService.setModelActive(id, false, dto.expectedUpdatedAt) };
  }
}
