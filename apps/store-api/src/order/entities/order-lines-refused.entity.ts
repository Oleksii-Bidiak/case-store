import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { RefusedOrderLineReason } from '../order.errors';

const REFUSED_LINE_REASONS: RefusedOrderLineReason[] = ['UNAVAILABLE', 'INSUFFICIENT_STOCK'];

/** The 400 half of the create-order Swagger descriptions (both doors). */
export const ORDER_LINES_REFUSED_400 =
  'PRODUCT_UNAVAILABLE / INSUFFICIENT_STOCK (TASK-2442) — lines withdrawn from sale or short ' +
  'of stock; `lines` lists every refused line (PRODUCT_UNAVAILABLE when any line is ' +
  'withdrawn), `message` is one Ukrainian sentence naming the products.';

/** The 409 half: the in-transaction decrement lost a race for the last units. */
export const ORDER_LINES_REFUSED_409 =
  'INSUFFICIENT_STOCK (TASK-2442) — a racing order took the last units while this one was ' +
  'being written; nothing was written, `lines` holds that one line without `available`.';

/** One line of an order refused over its lines (TASK-2442). */
export class RefusedOrderLineEntity {
  @ApiProperty({ description: 'The refused line’s product' })
  productId!: string;

  @ApiProperty({ description: 'The product’s name, as the refusal sentence names it' })
  name!: string;

  @ApiProperty({
    enum: REFUSED_LINE_REASONS,
    enumName: 'RefusedOrderLineReason',
    description: 'UNAVAILABLE — withdrawn from sale; INSUFFICIENT_STOCK — not enough on the shelf',
  })
  reason!: RefusedOrderLineReason;

  @ApiPropertyOptional({
    minimum: 0,
    description:
      'INSUFFICIENT_STOCK from the pre-check (400) only: how many units the shelf holds. Absent ' +
      'on the 409 race, where the stock is not read',
  })
  available?: number;
}

/**
 * The 400 / 409 body of an order refused over its lines (TASK-2442). `error` is
 * PRODUCT_UNAVAILABLE when any line is withdrawn from sale, else
 * INSUFFICIENT_STOCK; `message` is one Ukrainian sentence for the shopper.
 */
export class OrderLinesRefusedErrorBody {
  @ApiProperty({ example: 400 })
  statusCode!: number;

  @ApiProperty({ example: 'INSUFFICIENT_STOCK' })
  error!: string;

  @ApiProperty()
  message!: string;

  @ApiPropertyOptional({
    type: [RefusedOrderLineEntity],
    description:
      'Present for PRODUCT_UNAVAILABLE / INSUFFICIENT_STOCK only: every refused line (400), or ' +
      'the one line the race emptied (409)',
  })
  lines?: RefusedOrderLineEntity[];
}
