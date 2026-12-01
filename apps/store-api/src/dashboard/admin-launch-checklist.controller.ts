import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PermissionGuard, RequirePermission } from '../auth/permissions';
import { DashboardService } from './dashboard.service';
import {
  LaunchChecklistDto,
  LaunchChecklistResponse,
  LaunchChecklistStepsDto,
  SetLaunchChecklistHiddenDto,
} from './dto';

/**
 * The launch checklist «Запуск магазину» on the admin dashboard (TASK-2528).
 *
 *   GET /api/admin/dashboard/launch        — eight «done / not yet» steps + the hide flag
 *   PUT /api/admin/dashboard/launch/hidden — hide or show the card
 *
 * Owner and admins only, through the non-grantable `onboarding:launch` (an admin passes
 * it by level). A controller of its own rather than two more routes on
 * `DashboardController`: that class requires `analytics:read`, which a manager can hold,
 * and the checklist must never depend on a class-level key it does not share. It also
 * gives the hide switch its own audit name, `launchChecklist.setHidden`.
 */
@ApiTags('Admin Dashboard')
@ApiExtraModels(LaunchChecklistResponse, LaunchChecklistDto, LaunchChecklistStepsDto)
@Controller('admin/dashboard/launch')
export class AdminLaunchChecklistController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get()
  @UseGuards(PermissionGuard)
  @RequirePermission('onboarding:launch')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get the launch checklist (owner and admins)',
    operationId: 'adminLaunchChecklistControllerGet',
  })
  @ApiResponse({
    status: 200,
    description: 'The checklist: whether the card is hidden, and eight booleans',
    type: LaunchChecklistResponse,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden — owner or admin required' })
  async get(): Promise<LaunchChecklistResponse> {
    const data = await this.dashboardService.getLaunchChecklist();
    return { data };
  }

  @Put('hidden')
  @UseGuards(PermissionGuard)
  @RequirePermission('onboarding:launch')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Hide or show the launch checklist card (owner and admins)',
    operationId: 'adminLaunchChecklistControllerSetHidden',
  })
  @ApiResponse({
    status: 200,
    description: 'The checklist after the change — the same envelope as the GET',
    type: LaunchChecklistResponse,
  })
  @ApiResponse({ status: 400, description: '`hidden` is missing or not a boolean' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({ status: 403, description: 'Forbidden — owner or admin required' })
  async setHidden(@Body() dto: SetLaunchChecklistHiddenDto): Promise<LaunchChecklistResponse> {
    const data = await this.dashboardService.setLaunchChecklistHidden(dto.hidden);
    return { data };
  }
}
