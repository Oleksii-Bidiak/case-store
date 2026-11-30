import { IsBoolean } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IsExpectedUpdatedAt } from '../../common/concurrency';

/**
 * DTO for toggling an add-on service's active status (admin-only, TASK-174).
 *
 * Deactivating withdraws the service from every resolved set immediately —
 * template membership and product deltas alike — without touching carts or
 * orders that already reference it (a cart re-validates on its next read; an
 * order is a frozen snapshot).
 */
export class UpdateAddonServiceStatusDto {
  @ApiProperty({ description: 'New active status for the add-on service', example: false })
  @IsBoolean({ message: 'isActive must be true or false' })
  isActive!: boolean;

  /**
   * TASK-2673: REQUIRED — the `updatedAt` the list row was loaded with. A toggle from a
   * stale row is refused (409 STALE_WRITE) instead of silently undoing a colleague's edit.
   */
  @IsExpectedUpdatedAt()
  expectedUpdatedAt!: string;
}
