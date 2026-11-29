import { ApiProperty } from '@nestjs/swagger';
import { AUDIT_REF_TYPES, type AuditRefType } from '../audit-refs';

/**
 * A record an audit row refers to, by name (TASK-2534) — the row's own entity and
 * every id in its `diff` that names something the panel can show.
 *
 * Resolved when the log is READ: the name is the record's name now, not at the
 * time of the action. `deleted` is true for a soft-deleted record (the name is
 * still there) and for one that is gone from the database (`name` is null).
 */
export class AuditRefEntity {
  @ApiProperty({ example: '3f2e9a10-55b1-4c6d-9e0f-1234567890ab' })
  id!: string;

  @ApiProperty({ enum: AUDIT_REF_TYPES, enumName: 'AuditRefType', example: 'productGroup' })
  type!: AuditRefType;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'Чохли MagSafe',
    description: 'Null when the record no longer exists',
  })
  name!: string | null;

  @ApiProperty({ example: false, description: 'Soft-deleted, or gone from the database' })
  deleted!: boolean;
}
