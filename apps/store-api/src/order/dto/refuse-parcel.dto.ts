import { ApiProperty } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { OrderRefusalReason } from '@prisma/client';

/** The longest operator remark on a refusal. */
export const REFUSAL_NOTE_MAX_LENGTH = 500;

/**
 * Body of `POST /api/admin/orders/:orderId/parcel-refused` — «Відмова / не забрав»
 * on a shipped order (TASK-2050).
 */
export class RefuseParcelDto {
  @ApiProperty({
    description:
      'Why the parcel never reached the buyer: REFUSED_AT_PICKUP — the buyer refused it; ' +
      'NOT_PICKED_UP — the buyer never came for it.',
    enum: OrderRefusalReason,
    enumName: 'OrderRefusalReason',
  })
  @IsEnum(OrderRefusalReason)
  reason!: OrderRefusalReason;

  @ApiProperty({
    description:
      'Operator-only remark on the refusal. NEVER returned on customer-facing order ' +
      'endpoints. Trimmed; a blank value is read as no remark.',
    required: false,
    maxLength: REFUSAL_NOTE_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(REFUSAL_NOTE_MAX_LENGTH)
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  })
  note?: string;

  /**
   * Optimistic-lock token, required — the same handling and the same reasoning as
   * `UpdateOrderStatusDto.expectedUpdatedAt` (TASK-332 / TASK-2537): an ISO string,
   * converted once by the controller.
   */
  @ApiProperty({
    description:
      "The order's `updatedAt` as the client last read it. If it is no longer current, " +
      'the request is rejected with 409 ORDER_STALE (another admin changed the order first).',
    format: 'date-time',
    example: '2026-07-28T10:15:30.000Z',
  })
  @IsNotEmpty()
  @IsDateString()
  expectedUpdatedAt!: string;
}
