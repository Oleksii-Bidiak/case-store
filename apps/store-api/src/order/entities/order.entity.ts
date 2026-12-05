import { ApiProperty } from '@nestjs/swagger';
import {
  DeliveryMethod,
  OrderRefusalReason,
  OrderStatus,
  PaymentStatus,
  PaymentMethod,
} from '@prisma/client';
import { OrderItemEntity } from './order-item.entity';
import { OrderShippingAddressEntity } from './order-shipping-address.entity';
import { centsToString, toTwoDecimals } from '../../addon-service';
import type { OrderWithItems, ShippingAddressData } from '../order.types';

/**
 * Order-line ids whose product can no longer be supplied (TASK-470) — the
 * "Позиція недоступна" mark of owner decision B-1 §3.
 *
 * DERIVED at read time, like the other four marks of the catalogue: there is no
 * column, and deliberately so. Four conditions, any one of which is enough:
 *
 * 1. the catalogue row is a tombstone (`deletedAt != null`);
 * 2. it is unpublished (`isActive = false`);
 * 3. it is oversold (`stock < 0`) after an inventory correction;
 * 4. this order's stock hold was given back while the order is still expected
 *    to be fulfilled — `restockedAt` is set on a status other than CANCELLED /
 *    REFUNDED. Reachable only with ORDER_RESERVATION_EXPIRY=release (TASK-627):
 *    the TTL worker then returns an unpaid order's units and leaves the order
 *    open. The mark clears when the units are re-taken — by a late payment
 *    (if the stock is still there) or by the operator moving the order on
 *    (the revive path; 409 if it is gone). A payment that found the stock sold
 *    keeps the mark: the money is recorded and the operator decides. In the
 *    default `cancel` mode `restockedAt` is only ever set together with
 *    CANCELLED, so this condition never fires. CANCELLED and REFUNDED orders
 *    are excluded: their stock came back BECAUSE they ended, and flagging them
 *    would bury the actionable ones under every cancelled order in the shop.
 *
 * Returns `undefined` — not `[]` — when this read did not join the availability
 * columns (every customer-facing path). Absent means "not measured"; an empty
 * array would claim "measured, all fine", and the two must not look the same.
 *
 * Nothing here blocks anything: the mark is a signal for the operator, who
 * phones the customer and offers a choice (B-1 §3). No transition is refused and
 * no mail is sent.
 */
function findUnavailableItemIds(order: OrderWithItems): string[] | undefined {
  // `isActive` is a non-nullable column, so `undefined` can only mean the select
  // did not ask for it — the honest test for "was this measured".
  if (!order.items.some((item) => item.product.isActive !== undefined)) {
    return undefined;
  }

  // `!= null`, the one idiom for this column (TASK-828): `OrderService` and the
  // admin order detail read it the same way, and a select that did not ask for
  // the field must read as "not restocked", not as a lifted reservation.
  const reservationLifted =
    order.restockedAt != null &&
    order.status !== OrderStatus.CANCELLED &&
    order.status !== OrderStatus.REFUNDED;

  return order.items
    .filter(
      (item) =>
        reservationLifted ||
        item.product.deletedAt != null ||
        item.product.isActive === false ||
        (item.product.stock ?? 0) < 0,
    )
    .map((item) => item.id);
}

/**
 * Customer account data attached to an order on admin responses only.
 *
 * Populated from the joined `user` relation (see `ADMIN_ORDERS_INCLUDE`) so an
 * admin can see who placed an order (email + name). Never present on
 * customer-facing order responses — those queries do not join the user.
 */
export class OrderCustomerData {
  @ApiProperty({
    description: 'Customer account ID',
    example: '550e8400-e29b-41d4-a716-446655440001',
  })
  id!: string;

  @ApiProperty({ description: 'Customer account email', example: 'buyer@example.com' })
  email!: string;

  @ApiProperty({ description: 'First name', nullable: true, type: String, example: 'Ivan' })
  firstName!: string | null;

  @ApiProperty({ description: 'Last name', nullable: true, type: String, example: 'Petrenko' })
  lastName!: string | null;
}

/**
 * Contact details captured at guest checkout (TASK-338).
 *
 * Safe on customer-facing responses: a guest reaching their own order through the
 * emailed token is being shown the address they themselves typed. It carries no
 * account data because there is no account.
 */
export class OrderGuestData {
  /**
   * Null on an operator-created order (TASK-426): `ManualOrderContactDto` makes
   * the email optional because someone taking an order over the phone often has
   * a name and a number and nothing else, and demanding an address produced
   * invented ones. The RESPONSE contract has to admit what the REQUEST contract
   * already accepts — while it said `string`, an order placed with phone + name
   * came back identifying no customer at all.
   */
  @ApiProperty({
    description:
      'Email given at checkout, or null on an operator-created order where the customer had ' +
      'none (TASK-426)',
    type: String,
    nullable: true,
    example: 'olena@example.com',
  })
  email!: string | null;

  @ApiProperty({ description: 'Phone given at checkout', example: '+380501234567' })
  phone!: string;

  @ApiProperty({ description: 'Name given at checkout', example: 'Олена Шевченко' })
  name!: string;
}

/**
 * Domain entity representing an order.
 *
 * This is a clean domain entity — not a Prisma model. All `Decimal` money
 * fields are converted to strings (via `.toString()`) to avoid floating-point
 * precision issues in JSON serialization. Address JSON columns are surfaced as
 * typed {@link ShippingAddressData} objects.
 */
export class OrderEntity {
  @ApiProperty({
    description: 'Order unique identifier',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  id!: string;

  @ApiProperty({
    description:
      'The human order number, printed as «#10045» (TASK-2051). Sequential from 10001; the ' +
      'id stays the key in every URL.',
    type: 'integer',
    example: 10045,
  })
  number!: number;

  @ApiProperty({
    description:
      'Owning user ID, or null for a guest order (TASK-338). A null `userId` always comes ' +
      'with a `guest` block; the reverse does not hold — an order placed as a guest and ' +
      'later claimed by a registering account carries both, and keeps its contact snapshot.',
    type: String,
    nullable: true,
    example: '550e8400-e29b-41d4-a716-446655440001',
  })
  userId!: string | null;

  @ApiProperty({
    description:
      'Contact details captured at guest checkout (TASK-338); absent on account orders. ' +
      'Kept as a snapshot of what was actually typed, even after an account later claims ' +
      'the order.',
    type: () => OrderGuestData,
    required: false,
    nullable: true,
  })
  guest?: OrderGuestData;

  @ApiProperty({ description: 'Order status', enum: OrderStatus, example: OrderStatus.PENDING })
  status!: OrderStatus;

  @ApiProperty({
    description: 'Payment status',
    enum: PaymentStatus,
    example: PaymentStatus.PENDING,
  })
  paymentStatus!: PaymentStatus;

  /**
   * How the shopper chose to pay (TASK-330).
   *
   * Exposed because both frontends were reduced to guessing without it: the
   * storefront could not tell "just paid by card, confirmation pending" from
   * "cash on delivery, PENDING until delivery" and had to keep a forgeable hint
   * in sessionStorage, and the admin payment card could not name the method at
   * all. `paymentStatus` says whether money moved; this says how it was meant to.
   */
  @ApiProperty({
    description: 'How the shopper chose to pay',
    enum: PaymentMethod,
    example: PaymentMethod.ON_DELIVERY,
  })
  paymentMethod!: PaymentMethod;

  /**
   * How the order ships (TASK-642). Exposed first for the payment handoff: it
   * must ask the delivery × payment matrix before opening an online payment,
   * and it only ever sees this entity (M184A review).
   */
  @ApiProperty({
    description: 'How the order ships',
    enum: DeliveryMethod,
    example: DeliveryMethod.NOVA_POSHTA,
  })
  deliveryMethod!: DeliveryMethod;

  /** When money actually settled (TASK-330); null while unpaid. */
  @ApiProperty({
    description: 'When the payment settled; null while unpaid',
    type: String,
    format: 'date-time',
    nullable: true,
  })
  paidAt!: string | null;

  /**
   * Deadline on an unpaid ONLINE order's stock reservation (TASK-330), or null
   * when the order never held one.
   *
   * Surfaced by TASK-471 because two of the five derived marks of B-1 are
   * unreadable without it: «Очікує оплати · N хв» is `ONLINE` + `PENDING` +
   * this deadline still in the future, and «Резерв сплив» is the same triple
   * once it has passed. The column has existed since TASK-330; it simply never
   * left the database, so both frontends could show that an order was unpaid
   * but not whether its stock was still being held — which is the whole
   * difference between "ring them now" and "it is gone".
   *
   * Still zero migrations and zero new state: the marks are computed from this
   * plus `paymentMethod` and `paymentStatus`, exactly as the owner decided
   * (B-1 §4 — no new `OrderStatus` member).
   */
  @ApiProperty({
    description:
      "Deadline on an unpaid ONLINE order's stock reservation (TASK-330); null when the " +
      'order holds no timed reservation. The «Очікує оплати · N хв» / «Резерв сплив» marks ' +
      'are derived from it (TASK-471).',
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-01-01T00:30:00.000Z',
  })
  reservationExpiresAt!: string | null;

  @ApiProperty({ description: 'Sum of all line totals as string', example: '149.97' })
  subtotal!: string;

  @ApiProperty({ description: 'Discount applied as string', example: '0.00' })
  discount!: string;

  @ApiProperty({
    description: 'Promo code applied to the order (TASK-079), or null',
    nullable: true,
    type: String,
    example: 'SUMMER10',
  })
  discountCode!: string | null;

  @ApiProperty({ description: 'Shipping cost as string', example: '0.00' })
  shippingCost!: string;

  @ApiProperty({ description: 'Tax as string', example: '0.00' })
  tax!: string;

  @ApiProperty({
    description:
      'Sum of the frozen add-on-service snapshots across all lines (TASK-174). Like `shippingCost`, it is NEVER part of the discount base: `total = subtotal + shippingCost + addonsTotal - discount`, with `discount` clamped against `subtotal` alone.',
    example: '499.00',
  })
  addonsTotal!: string;

  @ApiProperty({ description: 'Grand total as string', example: '149.97' })
  total!: string;

  /**
   * How much of this order's money has gone back (TASK-472) — the X of the
   * "Повернуто X з Y" label. Since R2 A4 it is the ledger's {@link refundedKop}
   * as hryvnias (Σ OUT, net of reversals, voided ignored), kept for the admin
   * panel until it reads the kopeck fields (R2 B2).
   *
   * Absent — not `'0.00'` — on reads that did not join the returns (every
   * customer-facing path), as before.
   */
  @ApiProperty({
    description:
      'Total refunded on this order, as a string ("X" of "Повернуто X з Y"). Since R2 the ' +
      'ledger total `refundedKop` in hryvnias; present on admin responses only.',
    type: String,
    required: false,
    example: '499.00',
  })
  refundedTotal?: string;

  @ApiProperty({
    description:
      'Money received for this order, integer kopecks — Σ IN of the order money ledger, ' +
      'net of reversals (R2, TASK-2047).',
    example: 177000,
  })
  paidKop!: number;

  @ApiProperty({
    description:
      'Money sent back, integer kopecks — Σ OUT of the ledger, net of reversals, voided ' +
      'ignored; a LiqPay refund counts from the moment it is requested.',
    example: 0,
  })
  refundedKop!: number;

  @ApiProperty({
    description:
      'The part of refundedKop that went on to a copy as «Залік» (OFFSET_TO_ORDER, TASK-2048), ' +
      'not back to the customer — integer kopecks. refundedKop − offsetOutKop is what the ' +
      'customer actually got back.',
    example: 0,
  })
  offsetOutKop!: number;

  @ApiProperty({
    description:
      "Σ «До повернення» of the order's REFUND-decided returns, integer kopecks: the part " +
      'of the total the customer no longer owes for goods that came back.',
    example: 0,
  })
  returnCreditKop!: number;

  @ApiProperty({
    description:
      'What is still owed, integer kopecks: > 0 the customer owes the shop («Борг»), < 0 ' +
      'the shop owes the customer («Винні покупцю»). Nothing is due on a CANCELLED order.',
    example: 0,
  })
  balanceKop!: number;

  @ApiProperty({
    description:
      'A CANCELLED order whose money (some or all) went back — «Скасовано · кошти ' +
      'повернено» (TASK-1970). A cancelled order never becomes REFUNDED.',
    example: false,
  })
  refundedAfterCancel!: boolean;

  /**
   * Which of this order's lines can no longer be supplied (TASK-470) — see
   * {@link findUnavailableItemIds} for the four conditions and why the answer is
   * computed rather than stored.
   *
   * An array of `OrderItem.id`, not of product ids: the same product can sit on
   * an order twice through different lines, and the mark belongs to the line the
   * operator is looking at.
   *
   * Absent — not `[]` — on reads that did not join the catalogue's availability
   * columns (every customer-facing path).
   */
  @ApiProperty({
    description:
      'Ids of the order lines whose product is no longer orderable — deleted, unpublished, ' +
      'oversold, or holding a reservation the TTL worker has released (TASK-470). Derived at ' +
      'read time; present on admin responses only, and absent (never empty) elsewhere.',
    type: [String],
    required: false,
    example: ['550e8400-e29b-41d4-a716-446655440002'],
  })
  unavailableItemIds?: string[];

  /**
   * Pickup point the order was placed for (TASK-642), or null — for every
   * non-pickup order, and for a pickup order whose point was later deleted
   * (`onDelete: SetNull`). The point's name/address/hours as they were at
   * checkout live in the `shippingAddress` snapshot, which survives the
   * deletion; this id is only the live link (TASK-1023).
   */
  @ApiProperty({
    description:
      'Pickup point id for a PICKUP order (TASK-642); null otherwise, and null once the point ' +
      'is deleted — the point details as they were at checkout stay in `shippingAddress`.',
    type: String,
    nullable: true,
    example: null,
  })
  pickupPointId!: string | null;

  /**
   * Typed as the stored snapshot, documented by {@link OrderShippingAddressEntity}
   * (TASK-1023). The runtime value is the JSON column unchanged — old orders
   * keep the keys they were written with, so every delivery field is optional.
   */
  @ApiProperty({
    description:
      'Shipping address snapshot, including the delivery snapshot written at checkout ' +
      '(TASK-643): method, carrier, pickup point details, `shippingCostPending`',
    nullable: true,
    type: () => OrderShippingAddressEntity,
  })
  shippingAddress!: ShippingAddressData | null;

  @ApiProperty({
    description:
      'Billing address snapshot (falls back to shipping address, and may then carry the same ' +
      'delivery snapshot fields — TASK-1022)',
    nullable: true,
    type: () => OrderShippingAddressEntity,
  })
  billingAddress!: ShippingAddressData | null;

  @ApiProperty({
    description: 'Customer notes',
    type: String,
    nullable: true,
    example: 'Leave at the door',
  })
  notes!: string | null;

  @ApiProperty({ description: 'Order line items', type: [OrderItemEntity] })
  items!: OrderItemEntity[];

  @ApiProperty({
    description: 'Customer account data — present only on admin order responses',
    type: () => OrderCustomerData,
    required: false,
    nullable: true,
  })
  customer?: OrderCustomerData;

  @ApiProperty({
    description:
      'When reserved stock was auto-returned to inventory on cancellation (TASK-228), ' +
      'or null while the order still holds stock / was never restocked. Set once when a ' +
      'pre-shipment order is cancelled and cleared back to null if the order is revived. ' +
      'With ORDER_RESERVATION_EXPIRY=release (TASK-627) it is also set on a LIVE unpaid ' +
      'order whose reservation deadline passed (stock returned, order kept open) and ' +
      'cleared when a payment or the operator re-reserves the stock.',
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2024-01-01T00:00:00.000Z',
  })
  restockedAt!: Date | null;

  @ApiProperty({ description: 'Creation timestamp', example: '2024-01-01T00:00:00.000Z' })
  createdAt!: Date;

  @ApiProperty({ description: 'Last update timestamp', example: '2024-01-01T00:00:00.000Z' })
  updatedAt!: Date;

  @ApiProperty({
    description:
      'Nova Poshta waybill (ТТН) entered by the operator (TASK-335), or null. Shown to the ' +
      'customer so they can track the parcel.',
    type: String,
    nullable: true,
    example: '20450000000001',
  })
  trackingNumber!: string | null;

  @ApiProperty({
    description:
      'Operator-only notes (TASK-336). Present ONLY on admin responses — distinct from ' +
      '`notes`, which is what the customer typed and is shown back to them.',
    type: String,
    required: false,
    nullable: true,
  })
  internalNotes?: string | null;

  @ApiProperty({
    description:
      'TASK-2048 «Створити копію»: the order this one is a copy of («Копія #старе»), or null',
    type: String,
    nullable: true,
    format: 'uuid',
  })
  copiedFromId!: string | null;

  @ApiProperty({
    description:
      'TASK-2051: the human number of `copiedFromId`, or null when this is not a copy. ' +
      'Admin reads only — absent elsewhere.',
    type: 'integer',
    nullable: true,
    required: false,
    example: 10045,
  })
  copiedFromNumber?: number | null;

  @ApiProperty({
    description:
      'TASK-2048: the copies made of this order, oldest first («Замінено на #нове» / «Копії»). ' +
      'Admin reads only — absent elsewhere.',
    type: [String],
    required: false,
  })
  copyIds?: string[];

  @ApiProperty({
    description:
      'TASK-2051: the human numbers of `copyIds`, in the same order. Admin reads only — ' +
      'absent elsewhere.',
    type: 'array',
    items: { type: 'integer' },
    required: false,
    example: [10046],
  })
  copyNumbers?: number[];

  @ApiProperty({
    description:
      'TASK-2048: the copy whose «Скасувати #старе — замінено» cancelled this order ' +
      '(«Замінено на»), or null — a copy of an order cancelled earlier replaced nothing. ' +
      'Admin reads only — absent elsewhere.',
    type: String,
    nullable: true,
    required: false,
    format: 'uuid',
  })
  replacedById?: string | null;

  @ApiProperty({
    description:
      'TASK-2051: the human number of `replacedById`, or null. Admin reads only — absent ' +
      'elsewhere.',
    type: 'integer',
    nullable: true,
    required: false,
    example: 10046,
  })
  replacedByNumber?: number | null;

  @ApiProperty({
    description:
      'TASK-2575 «Посилку повернуто на склад»: whether the refused parcel of this order may ' +
      'be returned to stock now — CANCELLED after it shipped, not yet restocked, no return ' +
      'that is not REJECTED. Admin order detail only — absent elsewhere.',
    type: Boolean,
    required: false,
  })
  canReturnParcel?: boolean;

  @ApiProperty({
    description:
      'TASK-2050 «Відмова / не забрав»: why the shipped parcel never reached the buyer, or ' +
      'null when the order is not a refused parcel. Cleared when the order leaves CANCELLED. ' +
      'Admin responses only — absent elsewhere.',
    enum: OrderRefusalReason,
    enumName: 'OrderRefusalReason',
    required: false,
    nullable: true,
  })
  refusalReason?: OrderRefusalReason | null;

  @ApiProperty({
    description:
      "TASK-2050: the operator's remark on the refusal, or null. Operator-only, like " +
      '`internalNotes` — present ONLY on admin responses.',
    type: String,
    required: false,
    nullable: true,
  })
  refusalNote?: string | null;

  @ApiProperty({
    description:
      'TASK-2050: the refused parcel is on its way back — the order is CANCELLED with a ' +
      '`refusalReason` and its units are not returned to stock yet (`restockedAt` is null). ' +
      'Admin responses only — absent elsewhere.',
    type: Boolean,
    required: false,
  })
  parcelReturning?: boolean;

  /**
   * Create an OrderEntity from a repository order. Converts all Decimal money
   * fields to strings and maps each line into an {@link OrderItemEntity}.
   *
   * `includeInternal` is OPT-IN, and defaults to off, because the read paths that
   * feed customer responses select the whole order row — `internalNotes` is
   * sitting right there in the object. Making the caller ask for it means the
   * failure mode of a forgotten flag is "the admin misses a field", not "the
   * buyer reads the fraud note about themselves" (TASK-336). The parcel refusal
   * (TASK-2050) rides the same switch: `refusalNote` is an operator's remark too,
   * and the storefront has no use for the reason or the «parcel returning» mark.
   */
  static fromPrisma(
    order: OrderWithItems,
    options: { includeInternal?: boolean } = {},
  ): OrderEntity {
    const entity = new OrderEntity();
    entity.id = order.id;
    entity.number = order.number;
    entity.userId = order.userId;
    entity.status = order.status;
    entity.paymentStatus = order.paymentStatus;
    // `?? ON_DELIVERY` mirrors the column default so a fixture predating TASK-330
    // reads as what it actually was, rather than as undefined.
    entity.paymentMethod = order.paymentMethod ?? PaymentMethod.ON_DELIVERY;
    // Same reasoning: the column default, for fixtures predating TASK-642.
    entity.deliveryMethod = order.deliveryMethod ?? DeliveryMethod.NOVA_POSHTA;
    // TASK-1023: every order read uses `include`, which carries all scalar
    // columns, so the id is on the row at runtime. `OrderWithItems` does not
    // declare it, and fixtures predating TASK-642 lack it — absent reads as
    // "no pickup point", same as null.
    entity.pickupPointId =
      (order as OrderWithItems & { pickupPointId?: string | null }).pickupPointId ?? null;
    entity.paidAt = order.paidAt ? order.paidAt.toISOString() : null;
    // TASK-471: `?? null` because the column is optional on `OrderWithItems` —
    // fixtures predating TASK-330 simply do not carry it, and "no reservation"
    // is the correct reading of both null and absent.
    entity.reservationExpiresAt = order.reservationExpiresAt
      ? order.reservationExpiresAt.toISOString()
      : null;
    entity.subtotal = order.subtotal.toString();
    entity.discount = order.discount.toString();
    entity.discountCode = order.discountCode ?? null;
    entity.shippingCost = order.shippingCost.toString();
    entity.tax = order.tax.toString();
    entity.addonsTotal = toTwoDecimals(order.addonsTotal ?? '0');
    entity.total = order.total.toString();
    entity.shippingAddress = (order.shippingAddress as ShippingAddressData | null) ?? null;
    entity.billingAddress = (order.billingAddress as ShippingAddressData | null) ?? null;
    entity.notes = order.notes;
    entity.items = order.items.map((item) => OrderItemEntity.fromPrisma(item));
    // Only set on admin reads, which join the `user` relation. Customer-facing
    // reads omit it, so `customer` stays absent from those responses (TASK-125).
    if (order.user) {
      entity.customer = {
        id: order.user.id,
        email: order.user.email,
        firstName: order.user.firstName,
        lastName: order.user.lastName,
      };
    }
    // TASK-338: a guest order has no user row, so the contact block IS the
    // customer record.
    //
    // The condition is "this is a guest order", NOT "this order has a guest
    // email". It was the latter until TASK-426 made the email optional on an
    // operator-created order — and an order taken over the phone with a name and
    // a number then came back with `userId: null`, `customer: undefined` AND
    // `guest: undefined`, identifying nobody. Both admin screens read exactly
    // these two fields, so the phone the operator had just typed was invisible on
    // the list and on the detail page alike; the CSV export, which reads the raw
    // row instead, was the only place it survived.
    //
    // Any ONE of the three contact fields is enough: each of them is more than
    // the nothing the alternative renders.
    //
    // Deliberately NOT also gated on `!order.user`. `user` is joined on admin
    // reads only, so gating on it would make the same order answer differently
    // depending on which query loaded it — and an order a registering account
    // later claimed (`claimGuestOrders` sets `userId` and KEEPS the guest columns
    // on purpose) would lose the snapshot of what the buyer actually typed, on
    // exactly the admin screens that exist to look it up. `customer` already wins
    // the display in both UIs when both are present.
    if (order.guestEmail || order.guestPhone || order.guestName) {
      entity.guest = {
        email: order.guestEmail ?? null,
        phone: order.guestPhone ?? '',
        name: order.guestName ?? '',
      };
    }
    // R2 A4 (TASK-2047): the ledger totals, integer kopecks. `?? 0` only for
    // fixtures that predate the columns (NOT NULL DEFAULT 0 in the schema).
    entity.paidKop = order.paidKop ?? 0;
    entity.refundedKop = order.refundedKop ?? 0;
    entity.offsetOutKop = order.offsetOutKop ?? 0;
    entity.returnCreditKop = order.returnCreditKop ?? 0;
    entity.balanceKop = order.balanceKop ?? 0;
    // TASK-1970: a cancelled order whose money went back stays CANCELLED. Money
    // that moved on to a copy (TASK-2048) did not go back to the customer.
    entity.refundedAfterCancel =
      order.status === OrderStatus.CANCELLED && entity.refundedKop - entity.offsetOutKop > 0;
    // TASK-472: only when this read actually joined the returns (admin) — an
    // unmeasured customer read must not report a zero.
    if (order.returns) {
      entity.refundedTotal = centsToString(entity.refundedKop);
    }
    // TASK-470: undefined when this read did not join the availability columns —
    // see the helper for why an empty array would be a different claim.
    const unavailableItemIds = findUnavailableItemIds(order);
    if (unavailableItemIds) {
      entity.unavailableItemIds = unavailableItemIds;
    }
    entity.restockedAt = order.restockedAt;
    // TASK-2048: the copy links. `copies` only on reads that joined them.
    entity.copiedFromId = order.copiedFromId ?? null;
    // TASK-2051: only on reads that joined the original (admin).
    if (order.copiedFrom !== undefined) {
      entity.copiedFromNumber = order.copiedFrom?.number ?? null;
    }
    if (order.copies) {
      entity.copyIds = order.copies.map((copy) => copy.id);
      entity.copyNumbers = order.copies.map((copy) => copy.number);
      // The cancel and the copy share one transaction, so the replacing copy is
      // the first one created at or after that cancel row; copies made before
      // it (no cancel) and after it (of a cancelled order) are plain copies.
      const cancelledAt = order.statusHistory?.[0]?.changedAt;
      const replacer = cancelledAt
        ? order.copies.find(
            (copy) => copy.createdAt && copy.createdAt.getTime() >= cancelledAt.getTime(),
          )
        : undefined;
      entity.replacedById = replacer?.id ?? null;
      entity.replacedByNumber = replacer?.number ?? null;
    }
    entity.trackingNumber = order.trackingNumber ?? null;
    // TASK-336: opt-in, never automatic — see the docblock above.
    if (options.includeInternal) {
      entity.internalNotes = order.internalNotes ?? null;
      // TASK-2050: same opt-in — the remark is the operator's.
      entity.refusalReason = order.refusalReason ?? null;
      entity.refusalNote = order.refusalNote ?? null;
      entity.parcelReturning =
        order.status === OrderStatus.CANCELLED &&
        entity.refusalReason !== null &&
        order.restockedAt == null;
    }
    entity.createdAt = order.createdAt;
    entity.updatedAt = order.updatedAt;
    return entity;
  }
}
