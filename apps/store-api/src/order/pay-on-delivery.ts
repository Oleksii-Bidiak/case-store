import { OrderStatus, PaymentMethod, PaymentStatus, type DeliveryMethod } from '@prisma/client';
import { isPaymentAllowedForDelivery } from './delivery-payment-matrix';

/**
 * «Оплачу при отриманні» (TASK-2083) — the rule for when a customer may switch an
 * unpaid card order to cash on delivery.
 *
 * A card order holds its stock until a reservation deadline; a refused or
 * abandoned payment used to leave the customer one way out — pay by card again.
 * Before the deadline they may now say «I'll pay on receipt» instead. One rule,
 * enforced by the repository under the order-row lock (the reservation worker's
 * cancel takes the same lock, so the two can never both win). Pure, like
 * `parcel-return.ts`: the clock is an argument.
 */

export type PayOnDeliveryRefusal =
  /** Not a card order (ON_DELIVERY already, or a bank transfer). */
  | 'NOT_ONLINE'
  /** Money already arrived, in whole or in part — the method is history now. */
  | 'ALREADY_PAID'
  /**
   * The hold is gone: the deadline passed or was lifted, the stock was given
   * back, or the order left the payable statuses (cancelled, shipped, …).
   */
  | 'DEADLINE_PASSED'
  /** The delivery × payment matrix forbids ON_DELIVERY for this delivery. */
  | 'DELIVERY_NOT_ALLOWED';

export interface PayOnDeliveryFacts {
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  paidKop: number;
  status: OrderStatus;
  restockedAt: Date | null;
  reservationExpiresAt: Date | null;
  deliveryMethod: DeliveryMethod;
}

/** The methods that carry a reservation deadline — the ones a customer can switch from. */
const SWITCHABLE_METHODS: ReadonlySet<PaymentMethod> = new Set([
  PaymentMethod.ONLINE,
  PaymentMethod.INSTALLMENTS,
]);

/** Nothing paid yet: no answer, or a refused card. */
const UNPAID: ReadonlySet<PaymentStatus> = new Set([PaymentStatus.PENDING, PaymentStatus.FAILED]);

/** The statuses an order is still payable in (the same set as `PaymentService`). */
const PAYABLE: ReadonlySet<OrderStatus> = new Set([
  OrderStatus.PENDING,
  OrderStatus.CONFIRMED,
  OrderStatus.PROCESSING,
]);

/** Why the order may not be switched to pay on delivery at `now`, or null when it may. */
export function payOnDeliveryRefusal(
  facts: PayOnDeliveryFacts,
  now: Date,
): PayOnDeliveryRefusal | null {
  if (!SWITCHABLE_METHODS.has(facts.paymentMethod)) {
    return 'NOT_ONLINE';
  }
  if (facts.paidKop > 0 || !UNPAID.has(facts.paymentStatus)) {
    return 'ALREADY_PAID';
  }
  if (
    !PAYABLE.has(facts.status) ||
    facts.restockedAt !== null ||
    facts.reservationExpiresAt === null ||
    facts.reservationExpiresAt.getTime() <= now.getTime()
  ) {
    return 'DEADLINE_PASSED';
  }
  if (!isPaymentAllowedForDelivery(facts.deliveryMethod, PaymentMethod.ON_DELIVERY)) {
    return 'DELIVERY_NOT_ALLOWED';
  }
  return null;
}
