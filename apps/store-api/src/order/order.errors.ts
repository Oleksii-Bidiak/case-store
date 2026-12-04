import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { DeliveryMethod } from '@prisma/client';
import type { OrderStatus } from '@prisma/client';
import type { PayoutRefusal, ReceiptRefusal } from './order-money';
import type { ParcelRefusalDenial } from './parcel-refusal';
import type { ParcelReturnRefusal } from './parcel-return';
import type { PayOnDeliveryRefusal } from './pay-on-delivery';

/**
 * Stable, machine-readable error codes for order-lifecycle conflicts (TASK-332).
 *
 * Same shape and same reasoning as `common/reorder/reorder.errors.ts` (TASK-295):
 * the admin panel keys ONE set of localized (UA) messages off these strings, so
 * they must stay stable even when the human-readable message is reworded.
 *
 * They reach the client through the HTTP error envelope's `error` field — see
 * {@link HttpExceptionFilter}, which surfaces ONLY `resp.error` and
 * `resp.message` and silently discards any other property on the thrown body.
 * That is why the exceptions below are built as `{ error, message }` and not with
 * extra diagnostic fields: anything else would never reach the wire.
 */
export const OrderErrorCode = {
  /** The requested status is not reachable from the order's current status. */
  TRANSITION_INVALID: 'ORDER_TRANSITION_INVALID',
  /** The order changed after the client read it — a lost update (edge case E-11). */
  STALE: 'ORDER_STALE',
  /**
   * A delivery edit that would change the total while the buyer holds a live
   * LiqPay link (a PENDING attempt): the link is signed for the old amount, so
   * paying it would leave a debt or an overpayment (review R3, TASK-2373).
   */
  PAYMENT_IN_PROGRESS: 'ORDER_PAYMENT_IN_PROGRESS',
  /** A delivery edit (address, method, point, cost) once the order has shipped or closed. */
  DELIVERY_LOCKED: 'ORDER_DELIVERY_LOCKED',
  /**
   * «Live order + fully refunded money» (B-1 §1), refused from the ORDER
   * side: the order was asked to return to a live status while its payment
   * is recorded as fully REFUNDED (review of plan 180).
   *
   * A separate code because the repair is a different one. There the operator
   * closes the order and records the money; here there is nothing to record —
   * the money is already back with the customer, and the honest move is a new
   * order rather than reviving one the shop has settled.
   */
  REVIVE_REFUNDED_PAYMENT: 'ORDER_REVIVE_REFUNDED_PAYMENT',
  /**
   * A payout (or the reversal of a receipt) would leave more refunded than paid
   * (TASK-951, R2): the ceiling is `paid − refunded` across EVERY kind, read under
   * the order-row lock.
   */
  MONEY_REFUND_EXCEEDS_PAID: 'ORDER_MONEY_REFUND_EXCEEDS_PAID',
  /** The ledger entry cannot be reversed (сторно) — see `canReverse`. */
  MONEY_REVERSAL_REFUSED: 'ORDER_MONEY_REVERSAL_REFUSED',
  /** A malformed ledger write: non-integer/non-positive amount, missing reason. */
  MONEY_ENTRY_INVALID: 'ORDER_MONEY_ENTRY_INVALID',
  /**
   * A receipt of a kind this order's delivery does not admit (R2 A3, TASK-1807:
   * no «Гроші від НП» on a pickup) — or LIQPAY_PAYMENT, which only LiqPay writes.
   */
  MONEY_IN_KIND_NOT_ALLOWED: 'ORDER_MONEY_IN_KIND_NOT_ALLOWED',
  /** A receipt beyond what is owed, without a reason (R2 A3). */
  MONEY_OVERPAYMENT_REASON_REQUIRED: 'ORDER_MONEY_OVERPAYMENT_REASON_REQUIRED',
  /**
   * Money out WITHOUT a return (a cancelled order, an overpayment), with no
   * reason: nothing else in the journal says why it went (R2 pre-merge review).
   */
  MONEY_PAYOUT_REASON_REQUIRED: 'ORDER_MONEY_PAYOUT_REASON_REQUIRED',
  /** A payout on an order that holds no money (`paid − refunded = 0`) (R2 A3, TASK-2046). */
  MONEY_NOTHING_PAID: 'ORDER_MONEY_NOTHING_PAID',
  /** A payout without a return on a live order — cancel it first (R2 A3). */
  MONEY_ORDER_LIVE: 'ORDER_MONEY_ORDER_LIVE',
  /** A payout without a return on a shipped/delivered order — open a return (R2 A3). */
  MONEY_RETURN_REQUIRED: 'ORDER_MONEY_RETURN_REQUIRED',
  /** A payout for a return whose decision is not REFUND (R2 A3). */
  MONEY_RETURN_NOT_REFUND: 'ORDER_MONEY_RETURN_NOT_REFUND',
  /** A payout for a return whose goods are not back (not RECEIVED) (R2 A3). */
  MONEY_RETURN_NOT_RECEIVED: 'ORDER_MONEY_RETURN_NOT_RECEIVED',
  /** Only a live REQUESTED LiqPay refund can be voided (R2 A3, TASK-2337). */
  MONEY_VOID_REFUSED: 'ORDER_MONEY_VOID_REFUSED',
  /**
   * «Створити копію» with «Скасувати #старе» (TASK-2048), but the original left
   * the pre-shipment statuses after the operator opened the copy form (shipped
   * or cancelled in another tab): nothing is cancelled and no copy is made.
   */
  COPY_ORIGINAL_NOT_CANCELLABLE: 'ORDER_COPY_ORIGINAL_NOT_CANCELLABLE',
  /**
   * «Створити копію» that would cancel the original or take its money, made out
   * to a different customer (TASK-2048): the offset and the «замінено» letter
   * would reach someone who never paid. A new order is the way to change who buys.
   */
  COPY_CUSTOMER_CHANGED: 'ORDER_COPY_CUSTOMER_CHANGED',
  /**
   * A checkout whose cart lines changed between the read and the transaction:
   * a concurrent request (retry, double submit) already ordered them, or a line
   * was removed in another tab (TASK-2521).
   */
  CART_ALREADY_ORDERED: 'CART_ALREADY_ORDERED',
  /**
   * A checkout of an empty cart — typically a second tab submitting after the
   * first one already placed the order (TASK-2521).
   */
  CART_EMPTY: 'CART_EMPTY',
  /**
   * «Посилку повернуто на склад» (TASK-2575) on an order that is not CANCELLED, or
   * whose latest cancel came from a pre-shipment status (that cancel restocked it).
   */
  NOT_CANCELLED_AFTER_SHIPMENT: 'ORDER_NOT_CANCELLED_AFTER_SHIPMENT',
  /** The refused parcel's units were already credited back to stock (TASK-2575). */
  PARCEL_ALREADY_RETURNED: 'ORDER_PARCEL_ALREADY_RETURNED',
  /**
   * The order has a return that is not REJECTED (TASK-2575): resolving it can credit
   * the same units, so the parcel return is refused — the return is the way.
   */
  HAS_RETURN: 'ORDER_HAS_RETURN',
  /**
   * «Відмова / не забрав» (TASK-2050) on an order that is not SHIPPED: no parcel is
   * waiting for the buyer, so there is nothing to refuse.
   */
  NOT_SHIPPED: 'ORDER_NOT_SHIPPED',
  /**
   * A delivery edit that would change the total of an order the shop already
   * took money for, by an operator without `payments:correct` (TASK-2375): it
   * moves the balance — a debt appears or the shop ends up owing the buyer —
   * which is a money correction, not a delivery edit. 403, nothing written.
   */
  PRICE_CHANGE_FORBIDDEN: 'ORDER_PRICE_CHANGE_FORBIDDEN',
  /**
   * The same edit by an operator who may make it, but without
   * `confirmBalanceChange` (TASK-2375): the 409 carries `balanceChange` (see
   * {@link OrderBalanceChangeUnconfirmedException}) so the panel can name the
   * new balance before the operator agrees. Nothing written.
   */
  BALANCE_CHANGE_UNCONFIRMED: 'ORDER_BALANCE_CHANGE_UNCONFIRMED',
} as const;

export type OrderErrorCode = (typeof OrderErrorCode)[keyof typeof OrderErrorCode];

/**
 * 409 for a move the state machine forbids.
 *
 * The message names both ends because the operator's next question is always
 * "from what?" — the admin table shows a status that may already be minutes old.
 */
export function invalidTransitionError(from: OrderStatus, to: OrderStatus): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.TRANSITION_INVALID,
    message: `Order status cannot move from ${from} to ${to}`,
  });
}

/**
 * 409 for reviving an order whose money is already back with the customer
 * (review of plan 180).
 *
 * The money ledger guards the pair «live order + fully refunded money» from the
 * payment side (a live order is cancelled before a payout, R2 A3). It was
 * reachable from the other side anyway: CANCELLED + REFUNDED is an everyday, legal state, and
 * `ORDER_TRANSITIONS[CANCELLED]` contains the pre-shipment statuses, so one
 * ordinary revive produced a PROCESSING order that will be picked and shipped
 * with every hryvnia recorded as returned.
 *
 * Worse, it was unrepairable: `PAYMENT_TRANSITIONS[REFUNDED]` is empty by
 * design, so the operator could not correct the payment label afterwards. A rule
 * enforced on one door is not a rule, so it is asked here too.
 */
export function reviveRefundedPaymentError(to: OrderStatus): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.REVIVE_REFUNDED_PAYMENT,
    message:
      `This order cannot become ${to}: its payment is recorded as fully REFUNDED. ` +
      'The money is back with the customer — create a new order instead.',
  });
}

/**
 * 409 for a lost update: the order was modified between the client reading it and
 * submitting the change (two admins on one order — edge case E-11).
 *
 * The client's remedy is always the same: reload and decide again with the
 * current state in front of them. Retrying blindly is exactly what this prevents.
 */
export function staleOrderError(): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.STALE,
    message: 'This order changed since it was loaded — reload and retry',
  });
}

/**
 * 409 for a checkout whose cart lines are already gone (TASK-2521): another
 * request ordered them, or they were removed meanwhile. Nothing is created; the
 * storefront asks the shopper to check their orders or the cart.
 */
export function cartAlreadyOrderedError(): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.CART_ALREADY_ORDERED,
    message: 'This cart has already been turned into an order',
  });
}

/**
 * 400 for a checkout of an empty cart (TASK-2521). Coded, so the storefront can
 * tell a second tab (the order is likely placed already) from a generic refusal.
 */
export function cartEmptyError(): BadRequestException {
  return new BadRequestException({
    error: OrderErrorCode.CART_EMPTY,
    message: 'Cart is empty — add items before placing an order',
  });
}

/**
 * 409 for a delivery edit that would re-price an order with a live LiqPay
 * attempt (review R3, TASK-2373). The admin says to wait until the buyer pays
 * or the link expires; a contact or same-price edit is still let through.
 */
export function orderPaymentInProgressError(): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.PAYMENT_IN_PROGRESS,
    message:
      'The buyer has a live payment link for the current total — the delivery price cannot change until it is paid or expires',
  });
}

/**
 * 403 for a delivery edit that would re-price an order with money received,
 * asked by an operator without `payments:correct` (TASK-2375).
 */
export function orderPriceChangeForbiddenError(): ForbiddenException {
  return new ForbiddenException({
    error: OrderErrorCode.PRICE_CHANGE_FORBIDDEN,
    message:
      'Money has been received for this order — changing its delivery price requires the payments:correct permission',
  });
}

/** What a re-price of an order with money received does to it (TASK-2375), in kopecks. */
export interface OrderBalanceChange {
  totalBeforeKop: number;
  totalAfterKop: number;
  /** > 0 the buyer owes, < 0 the shop owes the buyer — as `deriveBalance` reads it. */
  balanceBeforeKop: number;
  balanceAfterKop: number;
}

/**
 * 409 for that re-price without `confirmBalanceChange` (TASK-2375). `balanceChange`
 * reaches the client because `HttpExceptionFilter` passes it through for an
 * instance of THIS class only — the same by-class terms as `lines`.
 */
export class OrderBalanceChangeUnconfirmedException extends HttpException {
  readonly balanceChange: OrderBalanceChange;

  constructor(balanceChange: OrderBalanceChange) {
    super(
      {
        error: OrderErrorCode.BALANCE_CHANGE_UNCONFIRMED,
        message:
          'Money has been received for this order — the new delivery price moves its balance; ' +
          'resend with confirmBalanceChange to apply it',
      },
      HttpStatus.CONFLICT,
    );
    this.balanceChange = balanceChange;
  }
}

/** 409 for a copy that would cancel an original no longer pre-shipment (TASK-2048). */
export function copyOriginalNotCancellableError(status: OrderStatus): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.COPY_ORIGINAL_NOT_CANCELLABLE,
    message: `The original order is ${status} now and can no longer be cancelled — reload and decide again`,
  });
}

/** 409 for a cancelling / money-moving copy made out to another customer (TASK-2048). */
export function copyCustomerChangedError(): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.COPY_CUSTOMER_CHANGED,
    message:
      'A copy that cancels the original or takes its money must keep the same customer — create a new order to sell to someone else',
  });
}

/** 409 for a delivery edit after the order left the pre-shipment statuses. */
export function orderDeliveryLockedError(): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.DELIVERY_LOCKED,
    message: 'The delivery can only be changed before the order ships',
  });
}

// ─── «Посилку повернуто на склад» (TASK-2575) ───────────────────────────────

/**
 * `OrderRepository.returnParcelToStock` refused, decided under the order-row lock.
 * A domain error, not an HTTP one: the service maps it ({@link parcelReturnHttpError}).
 * Nothing was written.
 */
export class ParcelReturnRefusedError extends Error {
  constructor(readonly reason: ParcelReturnRefusal | 'ORDER_NOT_FOUND') {
    super(`The parcel cannot be returned to stock: ${reason}`);
    this.name = 'ParcelReturnRefusedError';
  }
}

const PARCEL_RETURN_CONFLICTS: Record<
  ParcelReturnRefusal,
  { error: OrderErrorCode; message: string }
> = {
  NOT_CANCELLED_AFTER_SHIPMENT: {
    error: OrderErrorCode.NOT_CANCELLED_AFTER_SHIPMENT,
    message: 'Only an order cancelled after it shipped can have its parcel returned to stock',
  },
  ALREADY_RETURNED: {
    error: OrderErrorCode.PARCEL_ALREADY_RETURNED,
    message: 'This order’s parcel has already been returned to stock',
  },
  HAS_RETURN: {
    error: OrderErrorCode.HAS_RETURN,
    message: 'This order has a return request — receive the goods through the return instead',
  },
};

/** 404 for a missing order, else the 409 that names why the parcel return was refused. */
export function parcelReturnHttpError(
  error: ParcelReturnRefusedError,
): NotFoundException | ConflictException {
  if (error.reason === 'ORDER_NOT_FOUND') {
    return new NotFoundException('Order not found');
  }
  return new ConflictException(PARCEL_RETURN_CONFLICTS[error.reason]);
}

// ─── «Відмова / не забрав» (TASK-2050) ──────────────────────────────────────

const PARCEL_REFUSAL_CONFLICTS: Record<
  ParcelRefusalDenial,
  { error: OrderErrorCode; message: string }
> = {
  NOT_SHIPPED: {
    error: OrderErrorCode.NOT_SHIPPED,
    message: 'Only a shipped order can be marked as refused or not picked up',
  },
};

/** 409 that names why «Відмова / не забрав» was refused (`parcelRefusalDenial`). */
export function parcelRefusalDeniedError(denial: ParcelRefusalDenial): ConflictException {
  return new ConflictException(PARCEL_REFUSAL_CONFLICTS[denial]);
}

// ─── «Оплачу при отриманні» (TASK-2083) ─────────────────────────────────────

/**
 * Stable codes for a refused switch of an unpaid card order to cash on delivery.
 * Shopper-facing, like the delivery codes below: the storefront shows the
 * message as is, so each is one plain Ukrainian sentence.
 */
export const PayOnDeliveryErrorCode = {
  /** The order is not paid by card (already ON_DELIVERY, or a bank transfer). */
  NOT_ONLINE: 'PAY_ON_DELIVERY_NOT_ONLINE',
  /** Money already arrived on the order. */
  ALREADY_PAID: 'PAY_ON_DELIVERY_ALREADY_PAID',
  /** The reservation is gone: deadline passed, stock released, or the order is closed. */
  DEADLINE_PASSED: 'PAY_ON_DELIVERY_DEADLINE_PASSED',
} as const;

export type PayOnDeliveryErrorCode =
  (typeof PayOnDeliveryErrorCode)[keyof typeof PayOnDeliveryErrorCode];

/**
 * `OrderRepository.switchToPayOnDelivery` refused, decided under the order-row
 * lock. A domain error, not an HTTP one: the service maps it
 * ({@link payOnDeliveryHttpError}). Nothing was written.
 */
export class PayOnDeliveryRefusedError extends Error {
  constructor(readonly reason: PayOnDeliveryRefusal | 'ORDER_NOT_FOUND') {
    super(`The order cannot be switched to pay on delivery: ${reason}`);
    this.name = 'PayOnDeliveryRefusedError';
  }
}

const PAY_ON_DELIVERY_CONFLICTS: Record<
  Exclude<PayOnDeliveryRefusal, 'DELIVERY_NOT_ALLOWED'>,
  { error: PayOnDeliveryErrorCode; message: string }
> = {
  NOT_ONLINE: {
    error: PayOnDeliveryErrorCode.NOT_ONLINE,
    message: 'Оплату при отриманні можна обрати лише для замовлення з оплатою карткою',
  },
  ALREADY_PAID: {
    error: PayOnDeliveryErrorCode.ALREADY_PAID,
    message: 'За це замовлення вже внесено оплату — змінити спосіб оплати не можна',
  },
  DEADLINE_PASSED: {
    error: PayOnDeliveryErrorCode.DEADLINE_PASSED,
    message: 'Час на оплату цього замовлення минув або його скасовано',
  },
};

/**
 * 404 for a missing order, the existing 400 `DELIVERY_PAYMENT_NOT_ALLOWED` for a
 * delivery the matrix refuses, else the 409 that names why the switch was refused.
 */
export function payOnDeliveryHttpError(
  error: PayOnDeliveryRefusedError,
): NotFoundException | BadRequestException | ConflictException {
  if (error.reason === 'ORDER_NOT_FOUND') {
    return new NotFoundException('Order not found');
  }
  if (error.reason === 'DELIVERY_NOT_ALLOWED') {
    // The same code as checkout's refusal, worded for this action: the
    // delivery-specific messages of `deliveryPaymentNotAllowedError` tell the
    // shopper to pick cash on delivery, which is exactly what was refused.
    return new BadRequestException({
      error: DeliveryOrderErrorCode.PAYMENT_NOT_ALLOWED,
      message: 'Оплата при отриманні недоступна для цього способу доставки',
    });
  }
  return new ConflictException(PAY_ON_DELIVERY_CONFLICTS[error.reason]);
}

// ─── What a guest checkout needs an account for (TASK-2010) ─────────────────

/**
 * Stable codes for a GUEST checkout refused because the request needs an
 * account behind the order (B-12 тема 2, B-13 (ж)). The storefront can create
 * one in the same request (`contact.createAccount: true`), and keys its
 * auto-ticked «Створити акаунт» off these codes. Shopper-facing messages, like
 * the delivery codes below.
 */
export const CheckoutErrorCode = {
  /** A promo code is applied only to an order with an account behind it. */
  DISCOUNT_ACCOUNT_REQUIRED: 'DISCOUNT_ACCOUNT_REQUIRED',
  /** ONLINE / INSTALLMENTS can only be paid from an account. */
  PAYMENT_ACCOUNT_REQUIRED: 'PAYMENT_ACCOUNT_REQUIRED',
} as const;

export type CheckoutErrorCode = (typeof CheckoutErrorCode)[keyof typeof CheckoutErrorCode];

/** 400 — a guest's promo code without `contact.createAccount`. */
export function discountAccountRequiredError(): BadRequestException {
  return new BadRequestException({
    error: CheckoutErrorCode.DISCOUNT_ACCOUNT_REQUIRED,
    message: 'Промокод діє лише з акаунтом — позначте «Створити акаунт на цю пошту» або увійдіть',
  });
}

/** 400 — a guest's card payment without `contact.createAccount`. */
export function paymentAccountRequiredError(): BadRequestException {
  return new BadRequestException({
    error: CheckoutErrorCode.PAYMENT_ACCOUNT_REQUIRED,
    message:
      'Оплата карткою доступна лише з акаунтом — позначте «Створити акаунт на цю пошту» або ' +
      'оберіть оплату при отриманні',
  });
}

// ─── Delivery method at checkout (TASK-643) ─────────────────────────────────

/**
 * Stable codes for a checkout refused over its delivery method (TASK-643).
 *
 * Same envelope as the codes above (`{ error: code, message }`), but a different
 * audience: these reach the SHOPPER. The storefront shows the server's 400
 * message verbatim (`use-checkout.ts`), so every message below is one plain
 * Ukrainian sentence that says what to do next; the code is for the client to
 * key UI behaviour off (e.g. refetch `GET /api/delivery/methods`).
 */
export const DeliveryOrderErrorCode = {
  /** The method is switched off in the shop's delivery settings. */
  METHOD_UNAVAILABLE: 'DELIVERY_METHOD_UNAVAILABLE',
  /** The delivery × payment matrix forbids this pair (OTHER + ONLINE/INSTALLMENTS). */
  PAYMENT_NOT_ALLOWED: 'DELIVERY_PAYMENT_NOT_ALLOWED',
  /** NOVA_POSHTA was chosen explicitly but no NP city ref came with it. */
  NP_CITY_REQUIRED: 'DELIVERY_NP_CITY_REQUIRED',
  /** PICKUP was chosen without naming a point. */
  PICKUP_POINT_REQUIRED: 'DELIVERY_PICKUP_POINT_REQUIRED',
  /** The named pickup point does not exist or has been deactivated. */
  PICKUP_POINT_UNAVAILABLE: 'DELIVERY_PICKUP_POINT_UNAVAILABLE',
  /**
   * An operator-agreed shipping cost on a method that has its own price
   * (TASK-1019): only «Інша доставка» is quoted by hand.
   */
  SHIPPING_COST_NOT_ALLOWED: 'DELIVERY_SHIPPING_COST_NOT_ALLOWED',
} as const;

export type DeliveryOrderErrorCode =
  (typeof DeliveryOrderErrorCode)[keyof typeof DeliveryOrderErrorCode];

/** What each method is called on the storefront, for the messages below. */
const UNAVAILABLE_MESSAGE: Record<DeliveryMethod, string> = {
  NOVA_POSHTA: 'Доставка Новою Поштою зараз недоступна — оберіть інший спосіб доставки',
  PICKUP: 'Самовивіз зараз недоступний — оберіть інший спосіб доставки',
  COURIER: 'Кур’єрська доставка зараз недоступна — оберіть інший спосіб доставки',
  // Only an EXPLICIT OTHER reaches this since TASK-1097: the inferred one (a
  // city typed by hand while NP is down) is let through whatever the switch.
  OTHER: '«Інша доставка» зараз недоступна — оберіть інший спосіб доставки',
};

/**
 * 400 for a method the shop has switched off — explicit, or a derived
 * NOVA_POSHTA. A derived OTHER never gets here (TASK-1097).
 */
export function deliveryMethodUnavailableError(method: DeliveryMethod): BadRequestException {
  return new BadRequestException({
    error: DeliveryOrderErrorCode.METHOD_UNAVAILABLE,
    message: UNAVAILABLE_MESSAGE[method],
  });
}

/**
 * 400 for a delivery × payment pair the matrix forbids. Today only OTHER
 * restricts anything, and the reason is always the same: its shipping is quoted
 * later, so there is no final amount to pay online.
 */
export function deliveryPaymentNotAllowedError(method: DeliveryMethod): BadRequestException {
  return new BadRequestException({
    error: DeliveryOrderErrorCode.PAYMENT_NOT_ALLOWED,
    message:
      method === DeliveryMethod.OTHER
        ? 'Вартість такої доставки уточнить оператор, тому оплатити замовлення можна лише при ' +
          'отриманні — оберіть оплату при отриманні'
        : 'Обраний спосіб оплати недоступний для цього способу доставки — оберіть інший',
  });
}

/**
 * The same refusal on the OPERATOR's door — a phone order (TASK-1021). Same
 * code, so the admin panel keys the same behaviour off it, but worded for the
 * person taking the call: a phone order's method is read off its address, so
 * the two repairs are "take the money on delivery" or "pick an NP city".
 */
export function manualOrderDeliveryPaymentNotAllowedError(
  method: DeliveryMethod,
): BadRequestException {
  return new BadRequestException({
    error: DeliveryOrderErrorCode.PAYMENT_NOT_ALLOWED,
    message:
      method === DeliveryMethod.OTHER
        ? 'Для «Іншої доставки» онлайн-оплата й оплата частинами недоступні — оберіть оплату ' +
          'при отриманні чи переказ на рахунок ФОП, або інший спосіб доставки'
        : 'Обраний спосіб оплати недоступний для цього способу доставки — оберіть інший',
  });
}

/** 400 for an explicit NOVA_POSHTA that carries no NP city to price it by. */
export function deliveryNpCityRequiredError(): BadRequestException {
  return new BadRequestException({
    error: DeliveryOrderErrorCode.NP_CITY_REQUIRED,
    message: 'Оберіть місто зі списку Нової Пошти, щоб ми могли розрахувати доставку',
  });
}

/** 400 for PICKUP without a point. */
export function deliveryPickupPointRequiredError(): BadRequestException {
  return new BadRequestException({
    error: DeliveryOrderErrorCode.PICKUP_POINT_REQUIRED,
    message: 'Оберіть пункт самовивозу',
  });
}

/** 400 for an agreed shipping cost on anything but OTHER (TASK-1019). */
export function deliveryShippingCostNotAllowedError(): BadRequestException {
  return new BadRequestException({
    error: DeliveryOrderErrorCode.SHIPPING_COST_NOT_ALLOWED,
    message:
      'Вартість доставки вводиться вручну лише для «Іншої доставки» — для інших способів її ' +
      'визначає магазин',
  });
}

/** 400 for a pickup point that is gone or deactivated. */
export function deliveryPickupPointUnavailableError(): BadRequestException {
  return new BadRequestException({
    error: DeliveryOrderErrorCode.PICKUP_POINT_UNAVAILABLE,
    message: 'Обраний пункт самовивозу більше недоступний — оберіть інший',
  });
}

// ─── Order lines refused at checkout (TASK-2442) ────────────────────────────

/**
 * Stable codes for an order refused over its LINES: a product withdrawn from
 * sale, or not enough of it on the shelf (names fixed by B-13 / TASK-2087).
 *
 * Same envelope and same audience as the `DELIVERY_*` codes above — the
 * storefront shows the message verbatim, so it is one plain Ukrainian sentence
 * that names the product and says what to do. The structured detail rides in
 * `lines` (see {@link OrderLinesRefusedException}); clients key per-line UI off
 * that, never off the sentence.
 *
 * Code rule when lines fail for different reasons: any UNAVAILABLE line makes
 * the whole refusal PRODUCT_UNAVAILABLE (the cart must lose a line, not just a
 * quantity); otherwise INSUFFICIENT_STOCK.
 */
export const CheckoutLineErrorCode = {
  /** A line's product (or its category chain) is no longer on sale. */
  PRODUCT_UNAVAILABLE: 'PRODUCT_UNAVAILABLE',
  /** A line asks for more than the shelf holds. */
  INSUFFICIENT_STOCK: 'INSUFFICIENT_STOCK',
} as const;

export type CheckoutLineErrorCode =
  (typeof CheckoutLineErrorCode)[keyof typeof CheckoutLineErrorCode];

/** Why one line was refused. */
export type RefusedOrderLineReason = 'UNAVAILABLE' | 'INSUFFICIENT_STOCK';

/**
 * One refused line. `available` is the stock the pre-check saw; it is absent
 * when the shortfall was found by the in-transaction decrement (a race), where
 * the number is not read.
 */
export interface RefusedOrderLine {
  productId: string;
  name: string;
  reason: RefusedOrderLineReason;
  available?: number;
}

function refusedLinePhrase(line: RefusedOrderLine): string {
  if (line.reason === 'UNAVAILABLE') {
    return `«${line.name}» — не продається`;
  }
  return line.available
    ? `«${line.name}» — лише ${line.available} шт.`
    : `«${line.name}» — закінчився`;
}

/** The shopper-facing sentence for a set of refused lines (at least one). */
export function refusedLinesMessage(lines: readonly RefusedOrderLine[]): string {
  if (lines.length > 1) {
    return (
      `Змінилась наявність товарів у кошику (${lines.map(refusedLinePhrase).join(', ')}) — ` +
      'перегляньте кошик'
    );
  }
  const [line] = lines;
  if (line.reason === 'UNAVAILABLE') {
    return `Товар «${line.name}» більше не продається — приберіть його з кошика`;
  }
  if (line.available) {
    return `Товару «${line.name}» лишилось лише ${line.available} шт. — зменште кількість`;
  }
  return `Товар «${line.name}» щойно закінчився — приберіть його з кошика`;
}

/**
 * The refusal of an order over its lines (TASK-2442): 400 from the pre-check
 * (every failing line at once), 409 from the stock decrement inside the
 * transaction (a racing order took the last units). `lines` reaches the client
 * because `HttpExceptionFilter` passes it through for an instance of THIS class
 * only — the same by-class terms as `blockers` and `currentStock`.
 */
export class OrderLinesRefusedException extends HttpException {
  readonly lines: readonly RefusedOrderLine[];

  constructor(
    lines: readonly RefusedOrderLine[],
    status: HttpStatus.BAD_REQUEST | HttpStatus.CONFLICT = HttpStatus.BAD_REQUEST,
  ) {
    super(
      {
        error: lines.some((line) => line.reason === 'UNAVAILABLE')
          ? CheckoutLineErrorCode.PRODUCT_UNAVAILABLE
          : CheckoutLineErrorCode.INSUFFICIENT_STOCK,
        message: refusedLinesMessage(lines),
      },
      status,
    );
    this.lines = lines;
  }
}

/** 409 for the stock decrement that found the shelf emptied by a racing order. */
export function stockTakenByRaceError(productId: string, name: string): OrderLinesRefusedException {
  return new OrderLinesRefusedException(
    [{ productId, name, reason: 'INSUFFICIENT_STOCK' }],
    HttpStatus.CONFLICT,
  );
}

/**
 * 409 for a payout above what is still held (TASK-951, R2). `availableKop` is
 * `paid − refunded` read under the order-row lock, across every kind of entry.
 */
export function moneyRefundExceedsPaidError(
  requestedKop: number,
  availableKop: number,
): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.MONEY_REFUND_EXCEEDS_PAID,
    message: `Cannot pay out ${requestedKop} kop: only ${availableKop} kop paid and not yet refunded`,
  });
}

/** 409 for a ledger entry that may not be reversed (R2, `canReverse`). */
export function moneyReversalRefusedError(reason: string): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.MONEY_REVERSAL_REFUSED,
    message: `This money entry cannot be reversed: ${reason}`,
  });
}

/** 400 for a malformed ledger write (R2). */
export function moneyEntryInvalidError(message: string): BadRequestException {
  return new BadRequestException({ error: OrderErrorCode.MONEY_ENTRY_INVALID, message });
}

/** 400 for money out without a return and without a reason (R2 pre-merge review). */
export function moneyPayoutReasonRequiredError(): BadRequestException {
  return new BadRequestException({
    error: OrderErrorCode.MONEY_PAYOUT_REASON_REQUIRED,
    message: 'Money going back without a return needs a reason',
  });
}

/** 400 for a receipt the operator may not record as asked (R2 A3, `assessReceipt`). */
export function moneyReceiptRefusedError(refusal: ReceiptRefusal): BadRequestException {
  return refusal === 'IN_KIND_NOT_ALLOWED'
    ? new BadRequestException({
        error: OrderErrorCode.MONEY_IN_KIND_NOT_ALLOWED,
        message: "This kind of receipt does not fit the order's delivery method",
      })
    : new BadRequestException({
        error: OrderErrorCode.MONEY_OVERPAYMENT_REASON_REQUIRED,
        message: 'This receipt is more than the order still owes — say why',
      });
}

const PAYOUT_REFUSAL: Readonly<
  Record<Exclude<PayoutRefusal, 'EXCEEDS'>, [OrderErrorCode, string]>
> = {
  NOTHING_PAID: [
    OrderErrorCode.MONEY_NOTHING_PAID,
    'Nothing was paid on this order (or it was all paid back) — there is no money to return',
  ],
  ORDER_LIVE: [
    OrderErrorCode.MONEY_ORDER_LIVE,
    'The order is still live — cancel it first, then pay the money back',
  ],
  RETURN_REQUIRED: [
    OrderErrorCode.MONEY_RETURN_REQUIRED,
    'Money for shipped goods goes back through a return — open one for the returned lines',
  ],
  RETURN_NOT_REFUND: [
    OrderErrorCode.MONEY_RETURN_NOT_REFUND,
    'Money goes back only on a return decided as a refund',
  ],
  RETURN_NOT_RECEIVED: [
    OrderErrorCode.MONEY_RETURN_NOT_RECEIVED,
    'The returned goods are not received yet — mark them received first',
  ],
};

/**
 * 409 for a payout the money rules refuse (R2 A3, `assessPayout`). Over the
 * ceiling it is the TASK-951 code, with the ceiling in the message.
 */
export function moneyPayoutRefusedError(
  refusal: PayoutRefusal,
  requestedKop: number,
  availableKop: number,
): ConflictException {
  if (refusal === 'EXCEEDS') {
    return moneyRefundExceedsPaidError(requestedKop, availableKop);
  }
  const [error, message] = PAYOUT_REFUSAL[refusal];
  return new ConflictException({ error, message });
}

/** 409 for voiding anything but a live REQUESTED LiqPay refund (R2 A3, TASK-2337). */
export function moneyVoidRefusedError(): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.MONEY_VOID_REFUSED,
    message: 'Only a LiqPay refund still awaiting confirmation can be voided',
  });
}

/**
 * 409 for reversing a receipt the payouts already made depend on (R2): without
 * it more would stand refunded than paid. Same code as a payout over the ceiling
 * — the repair is the same (reverse the payout first).
 */
export function moneyReceiptReversalBelowRefundedError(
  receiptKop: number,
  refundedKop: number,
): ConflictException {
  return new ConflictException({
    error: OrderErrorCode.MONEY_REFUND_EXCEEDS_PAID,
    message:
      `Cannot reverse a ${receiptKop} kop receipt: ${refundedKop} kop already paid back ` +
      'would exceed what is left paid. Reverse the payout first.',
  });
}
