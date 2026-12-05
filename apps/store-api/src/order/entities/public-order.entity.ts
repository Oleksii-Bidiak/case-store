import { ApiProperty } from '@nestjs/swagger';
import { DeliveryMethod, OrderStatus, PaymentStatus, PaymentMethod } from '@prisma/client';
import { centsToString, toCents, toTwoDecimals } from '../../addon-service';
import type { ShippingAddressData } from '../order.types';

/**
 * The slice of an order the public lookup query actually reads (TASK-483).
 *
 * Declared here, beside the projection it feeds, rather than in `order.types.ts`
 * with the admin row shapes: this one is deliberately NARROW, and a shape that
 * lives next to the wide ones is a shape somebody widens by reflex.
 */
export interface PublicOrderRow {
  id: string;
  number: number;
  createdAt: Date;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod | null;
  /**
   * The order-level method column (TASK-642, NOT NULL in the schema). Optional
   * here only so fixtures written before TASK-1023 still type-check; absent
   * reads as the column default, NOVA_POSHTA.
   */
  deliveryMethod?: DeliveryMethod | null;
  subtotal: { toString(): string };
  discount: { toString(): string };
  shippingCost: { toString(): string };
  addonsTotal: { toString(): string } | null;
  total: { toString(): string };
  trackingNumber: string | null;
  /** Σ IN of the order money ledger, kopecks (R2). Optional only for old fixtures. */
  paidKop?: number;
  shippingAddress: unknown;
  items: Array<{
    quantity: number;
    price: { toString(): string };
    product: { name: string };
    addons: Array<{ name: string; price: { toString(): string } }>;
  }>;
}

/**
 * One purchased line, as a stranger holding the order number and the phone is
 * allowed to see it.
 */
export class PublicOrderItemEntity {
  @ApiProperty({ description: 'Product name at the time of purchase', example: 'Чохол MagSafe' })
  productName!: string;

  @ApiProperty({ description: 'Quantity ordered', example: 2 })
  quantity!: number;

  @ApiProperty({ description: 'Unit price as string', example: '299.00' })
  price!: string;

  @ApiProperty({ description: 'Line total as string (price × quantity)', example: '598.00' })
  lineTotal!: string;

  @ApiProperty({
    description: 'Add-on services bought with this line — frozen name/price snapshots',
    type: [String],
    example: ['Страхування від пошкоджень'],
  })
  addons!: string[];
}

/**
 * Where the parcel is going, reduced to what the buyer already knows and a
 * courier would read aloud anyway (TASK-483).
 *
 * City and Nova Poshta branch ONLY. `address1` — the street and flat number of a
 * courier delivery — is absent from this class entirely, which is the reason
 * this is a separate class rather than `ShippingAddressData` with a couple of
 * fields left unset: a field that is merely unassigned comes back the first time
 * somebody widens a `select`.
 *
 * TASK-1023 / TASK-1030 add the pickup point's name and address — the SHOP's
 * public address, not the buyer's, so it is safe here — and filled ONLY for a
 * PICKUP order: for every other method they are null, even if a snapshot were to
 * carry them. A courier / OTHER order still shows nothing but the city; the
 * street stays off this page (TASK-1030).
 */
export class PublicOrderDeliveryEntity {
  @ApiProperty({
    description: 'Destination city, or null when the order carries no address snapshot',
    type: String,
    nullable: true,
    example: 'Київ',
  })
  city!: string | null;

  @ApiProperty({
    description: 'Nova Poshta branch, or null for a courier delivery (the street is NEVER shown)',
    type: String,
    nullable: true,
    example: 'Відділення №12',
  })
  warehouse!: string | null;

  @ApiProperty({
    description: 'PICKUP only: the pickup point name as it was at checkout; null otherwise',
    type: String,
    nullable: true,
    example: 'Магазин на Хрещатику',
  })
  pickupPointName!: string | null;

  @ApiProperty({
    description:
      "PICKUP only: the pickup point (the shop's own) address as it was at checkout; null " +
      "otherwise — the buyer's street is never shown",
    type: String,
    nullable: true,
    example: 'вул. Хрещатик, 22',
  })
  pickupPointAddress!: string | null;

  @ApiProperty({
    description:
      'True when the booked shipping cost is a placeholder the operator will quote (OTHER) — ' +
      'render "вартість уточнить оператор", never "0 ₴"',
    example: false,
  })
  shippingCostPending!: boolean;

  @ApiProperty({
    description:
      "NOVA_POSHTA only (TASK-2054): the carrier's estimate kept at checkout, a decimal " +
      'string. A reference, NOT part of the total — the recipient pays Nova Poshta at the ' +
      'branch. Render "≈ 95 ₴, оплата у відділенні" when the booked shipping cost is 0; null ' +
      'for other methods or when no estimate was available',
    type: String,
    nullable: true,
    example: '95.00',
  })
  npShippingEstimate!: string | null;
}

/**
 * Whether an order's shipping cost is still to be quoted by the operator
 * (TASK-647 / TASK-1030).
 *
 * The snapshot flag (TASK-643) is the primary signal, but a booked 0 is final
 * only for the methods whose 0 means something: PICKUP (always free), COURIER
 * (above the free threshold) and NOVA_POSHTA — the recipient pays the carrier
 * at the branch, so an NP order books 0 by design (owner decision B-13,
 * TASK-2054) and nothing is left to quote. For OTHER a 0 means the cost was
 * never computed: the order was taken by phone without a cost (TASK-1019), or
 * it is a free-text-city order the TASK-642 migration backfilled to OTHER.
 * Neither is free delivery (TASK-647 acceptance: no path shows a 0 where the
 * cost was not computed). A non-zero cost wins over everything: once there is
 * an amount, it has been quoted (the snapshot flag is never rewritten).
 * The order-confirmation letter applies the same rule (`shippingCostKind`).
 */
export function isShippingCostPending(
  method: DeliveryMethod,
  address: Pick<ShippingAddressData, 'shippingCostPending'> | null,
  shippingCost: { toString(): string },
): boolean {
  if (toCents(shippingCost) !== 0) return false;
  if (address?.shippingCostPending === true) return true;
  return method === DeliveryMethod.OTHER;
}

/**
 * PublicOrderEntity — what `POST /api/orders/lookup` answers with (TASK-483).
 *
 * ── A SEPARATE projection, not `OrderEntity` with fields hidden ───────────────
 * Owner's decision, B-5 §3. The difference matters at the moment somebody adds
 * an `include` to a query or a field to the entity: a hidden field comes back,
 * a field that was never declared cannot. So this class has no `id`, no
 * `guest` block, no `customer`, no `notes`, no `internalNotes`, no street
 * address — not "null", not "omitted on this path": absent.
 *
 * ── Why it is narrower than the emailed-token page ────────────────────────────
 * The line is drawn by the strength of the proof. A link from the confirmation
 * email proves possession of the INBOX, so `/orders/guest/:token` shows the
 * whole order. This form proves knowledge of two strings, one of which is a
 * phone number that relatives, colleagues and the courier all know. It may
 * therefore tell you how your parcel is doing; it may not tell you where the
 * buyer lives.
 *
 * What it shows: the number, the date, both statuses, the lines with quantities
 * and sums, the money, the delivery method, city + branch (or the pickup point),
 * whether the shipping cost is still to be quoted, and the waybill.
 */
export class PublicOrderEntity {
  @ApiProperty({
    description:
      'The order number as the buyer reads it (TASK-2051): the digits of the sequential ' +
      'number, without the "#". A string, as it was when it held the 8-character code',
    example: '10045',
  })
  number!: string;

  @ApiProperty({ description: 'When the order was placed', example: '2026-09-14T10:15:30.000Z' })
  createdAt!: Date;

  @ApiProperty({ description: 'Order status', enum: OrderStatus, example: OrderStatus.SHIPPED })
  status!: OrderStatus;

  @ApiProperty({
    description: 'Payment status',
    enum: PaymentStatus,
    example: PaymentStatus.PENDING,
  })
  paymentStatus!: PaymentStatus;

  @ApiProperty({
    description: 'How the buyer chose to pay',
    enum: PaymentMethod,
    example: PaymentMethod.ON_DELIVERY,
  })
  paymentMethod!: PaymentMethod;

  @ApiProperty({
    description: 'How the order ships (TASK-1030)',
    enum: DeliveryMethod,
    enumName: 'DeliveryMethod',
    example: DeliveryMethod.NOVA_POSHTA,
  })
  deliveryMethod!: DeliveryMethod;

  @ApiProperty({ description: 'Purchased lines', type: [PublicOrderItemEntity] })
  items!: PublicOrderItemEntity[];

  @ApiProperty({ description: 'Sum of the lines as string', example: '598.00' })
  subtotal!: string;

  @ApiProperty({ description: 'Discount applied as string', example: '0.00' })
  discount!: string;

  @ApiProperty({ description: 'Shipping cost as string', example: '70.00' })
  shippingCost!: string;

  @ApiProperty({ description: 'Sum of the add-on snapshots as string', example: '0.00' })
  addonsTotal!: string;

  @ApiProperty({ description: 'Grand total as string', example: '668.00' })
  total!: string;

  @ApiProperty({
    description: 'Grand total in integer kopecks — the Y of «Сплачено X з Y» next to paidKop (R2).',
    example: 66800,
  })
  totalKop!: number;

  @ApiProperty({
    description:
      'Money received for this order so far, integer kopecks (R2, TASK-2047) — the X of ' +
      '«Сплачено X з Y» on a PARTIALLY_PAID order. The ledger entries are never exposed.',
    example: 0,
  })
  paidKop!: number;

  @ApiProperty({ description: 'Delivery destination', type: () => PublicOrderDeliveryEntity })
  delivery!: PublicOrderDeliveryEntity;

  @ApiProperty({
    description: 'Nova Poshta waybill (ТТН), or null while the parcel has not been handed over',
    type: String,
    nullable: true,
    example: '20450000000001',
  })
  trackingNumber!: string | null;

  /**
   * Build the public projection from the narrow row the lookup repository reads.
   *
   * Money is summed in integer cents, like everywhere else in this codebase:
   * three lines of 33.33 must add up to 99.99 and not to 99.99000000000001.
   */
  static fromRow(row: PublicOrderRow): PublicOrderEntity {
    const address = (row.shippingAddress as ShippingAddressData | null) ?? null;

    const entity = new PublicOrderEntity();
    entity.number = String(row.number);
    entity.createdAt = row.createdAt;
    entity.status = row.status;
    entity.paymentStatus = row.paymentStatus;
    entity.paymentMethod = row.paymentMethod ?? PaymentMethod.ON_DELIVERY;
    // The column default, as in OrderEntity — absent only on old fixtures.
    const deliveryMethod = row.deliveryMethod ?? DeliveryMethod.NOVA_POSHTA;
    entity.deliveryMethod = deliveryMethod;
    entity.items = row.items.map((item) => ({
      productName: item.product.name,
      quantity: item.quantity,
      price: toTwoDecimals(item.price),
      lineTotal: centsToString(toCents(item.price) * item.quantity),
      addons: item.addons.map((addon) => addon.name),
    }));
    entity.subtotal = toTwoDecimals(row.subtotal);
    entity.discount = toTwoDecimals(row.discount);
    entity.shippingCost = toTwoDecimals(row.shippingCost);
    entity.addonsTotal = toTwoDecimals(row.addonsTotal ?? '0');
    entity.total = toTwoDecimals(row.total);
    entity.totalKop = toCents(row.total);
    entity.paidKop = row.paidKop ?? 0;
    // Picked field by field, never spread: anything not named here — the
    // street above all — cannot reach this page (TASK-1030).
    const isPickup = deliveryMethod === DeliveryMethod.PICKUP;
    entity.delivery = {
      city: address?.city ?? null,
      warehouse: address?.npWarehouseName ?? null,
      pickupPointName: isPickup ? (address?.pickupPointName ?? null) : null,
      pickupPointAddress: isPickup ? (address?.pickupPointAddress ?? null) : null,
      shippingCostPending: isShippingCostPending(deliveryMethod, address, row.shippingCost),
      npShippingEstimate:
        deliveryMethod === DeliveryMethod.NOVA_POSHTA
          ? (address?.npShippingEstimate ?? null)
          : null,
    };
    entity.trackingNumber = row.trackingNumber ?? null;
    return entity;
  }
}
