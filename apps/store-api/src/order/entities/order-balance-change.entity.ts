import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** The 409 description of `PATCH /admin/orders/:orderId` for an unconfirmed re-price. */
export const ORDER_BALANCE_CHANGE_UNCONFIRMED_409 =
  'ORDER_BALANCE_CHANGE_UNCONFIRMED (TASK-2375) — the edit changes the total of an order with ' +
  'money received; `balanceChange` holds the totals and balances it would leave. Nothing was ' +
  'written: resend the same payload with confirmBalanceChange: true to apply it.';

/** What a re-price of an order with money received would do to it, in kopecks (TASK-2375). */
export class OrderBalanceChangeEntity {
  @ApiProperty({ description: 'The order total now, kopecks' })
  totalBeforeKop!: number;

  @ApiProperty({ description: 'The order total after the edit, kopecks' })
  totalAfterKop!: number;

  @ApiProperty({
    description: 'The balance now, kopecks: > 0 the buyer owes, < 0 the shop owes the buyer',
  })
  balanceBeforeKop!: number;

  @ApiProperty({
    description:
      'The balance after the edit, kopecks — what the money recompute will write: > 0 the ' +
      'buyer owes, < 0 the shop owes the buyer, 0 settled',
  })
  balanceAfterKop!: number;
}

/** The 409 body of an unconfirmed re-price of an order with money received (TASK-2375). */
export class OrderBalanceChangeErrorBody {
  @ApiProperty({ example: 409 })
  statusCode!: number;

  @ApiProperty({ example: 'ORDER_BALANCE_CHANGE_UNCONFIRMED' })
  error!: string;

  @ApiProperty()
  message!: string;

  @ApiPropertyOptional({
    type: OrderBalanceChangeEntity,
    description: 'Present for ORDER_BALANCE_CHANGE_UNCONFIRMED only',
  })
  balanceChange?: OrderBalanceChangeEntity;
}
