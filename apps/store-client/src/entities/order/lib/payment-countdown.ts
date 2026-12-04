import type { OrderEntity } from "@/shared/api/generated/models";

const MINUTE_MS = 60_000;

/**
 * Whole minutes left on a stock reservation (TASK-217, TASK-471), rounded UP:
 * 22 min 10 s left reads «23 хв», and the last partial minute reads «1 хв»
 * rather than «0 хв» while the reservation still holds. `0` once the deadline
 * has passed, and for an order with no timed reservation at all (`null`) or a
 * deadline the browser cannot parse.
 */
export function reservationMinutesLeft(
  expiresAt: string | null | undefined,
  now: number,
): number {
  if (!expiresAt) return 0;
  const deadline = Date.parse(expiresAt);
  if (Number.isNaN(deadline)) return 0;
  const left = deadline - now;
  return left > 0 ? Math.ceil(left / MINUTE_MS) : 0;
}

type UnpaidFields = Pick<
  OrderEntity,
  "paymentMethod" | "paymentStatus" | "status"
>;

type AwaitingFields = UnpaidFields & Pick<OrderEntity, "reservationExpiresAt">;

/** The methods that hold stock on a reservation deadline (the API's rule). */
const TIMED_METHODS: readonly string[] = ["ONLINE", "INSTALLMENTS"];

/** Nothing paid yet: no answer from the bank, or a refused card. */
const UNPAID_STATUSES: readonly string[] = ["PENDING", "FAILED"];

/**
 * An order placed for card or instalment payment that has not been paid yet
 * and is still waiting for it (TASK-2082): no answer from the bank (PENDING) or
 * a refused card (FAILED), on an order nobody has moved past PENDING. The one
 * test behind the countdown, its clock and the «Оплатити» buttons.
 */
export function isUnpaidOnlineOrder(order: UnpaidFields): boolean {
  return (
    TIMED_METHODS.includes(order.paymentMethod) &&
    UNPAID_STATUSES.includes(order.paymentStatus) &&
    order.status === "PENDING"
  );
}

/**
 * Minutes left to pay an unpaid card or instalment order before its
 * reservation lapses — the «Очікує оплати · N хв» note and the «Оплатити»
 * button (TASK-217; instalments and a refused card since TASK-2082). `0` means
 * "not awaiting payment": a cash-on-delivery order, a paid one, an order an
 * operator already moved past PENDING, or a reservation whose deadline has
 * passed (the TTL worker cancels or releases it; the checkout endpoint would
 * refuse a new attempt anyway).
 */
export function awaitingPaymentMinutes(
  order: AwaitingFields,
  now: number,
): number {
  if (!isUnpaidOnlineOrder(order)) return 0;
  return reservationMinutesLeft(order.reservationExpiresAt, now);
}

/** How often an order page asks again once the payment deadline has passed. */
export const PAYMENT_LAPSE_POLL_MS = 20_000;

/**
 * A `refetchInterval` for an order page (TASK-2082): poll while an unpaid order
 * sits past its payment deadline. The server cancels it within a minute; until
 * the page hears that, the panel has no buttons and nothing new to say. `false`
 * for anything else — a running deadline, none at all, a settled order.
 */
export function paymentLapsePoll(
  order: AwaitingFields | null | undefined,
  now: number,
): number | false {
  if (!order?.reservationExpiresAt || !isUnpaidOnlineOrder(order)) {
    return false;
  }
  return reservationMinutesLeft(order.reservationExpiresAt, now) === 0
    ? PAYMENT_LAPSE_POLL_MS
    : false;
}
