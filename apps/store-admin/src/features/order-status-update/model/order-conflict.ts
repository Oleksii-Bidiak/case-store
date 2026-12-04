import { dict } from "@/shared/config";
import { apiErrorCode, apiErrorStatus } from "@/shared/lib";

/**
 * Decoding the 409s the order endpoints raise, into something an operator can
 * act on (TASK-332).
 *
 * The codes below mirror `apps/store-api/src/order/order.errors.ts`. They are
 * the contract — deliberately stable so the wording can be reworked without
 * touching the server — and the wording is ours. The client NEVER echoes a raw
 * backend message: those are English, written for a log, and one of them names
 * both ends of a transition an operator never asked about.
 *
 * Same discipline as `dict.reorderList.rejected` (TASK-295), for the same
 * reason: an unrecognised code must still produce a sentence, and that sentence
 * must not be blank.
 */
export const ORDER_CONFLICT_CODE = {
  /** The order changed after the client read it — a lost update (E-11). */
  STALE: "ORDER_STALE",
  /** The state machine forbids this move. */
  TRANSITION_INVALID: "ORDER_TRANSITION_INVALID",
  /**
   * The order cannot go back to a live status while its money is recorded as
   * fully returned (review of plan 180).
   */
  REVIVE_REFUNDED_PAYMENT: "ORDER_REVIVE_REFUNDED_PAYMENT",
  /** A delivery re-price under a live LiqPay link (review R3, TASK-2373). */
  PAYMENT_IN_PROGRESS: "ORDER_PAYMENT_IN_PROGRESS",
  /** A delivery edit after the order shipped or closed (review R3). */
  DELIVERY_LOCKED: "ORDER_DELIVERY_LOCKED",
  /**
   * A re-price of an order with money received, not yet confirmed (TASK-2375).
   * The body carries `balanceChange`; the address form asks the operator.
   */
  BALANCE_CHANGE_UNCONFIRMED: "ORDER_BALANCE_CHANGE_UNCONFIRMED",
  /*
   * AD-ORD-51 (TASK-1966) — reviving a cancelled order re-claims the promo slot
   * its cancel released (TASK-771). `OrderRepository.reclaimRedemption` refuses
   * with these `discount.errors.ts` codes as a 409, and the order stays
   * CANCELLED. The API offers no "revive without the code" yet (TASK-1982).
   */
  /** The code's `maxRedemptions` was used up by another order meanwhile. */
  PROMO_EXHAUSTED: "DISCOUNT_MAX_REDEMPTIONS_REACHED",
  /** The customer used the code up to its `perUserLimit` on another order. */
  PROMO_USER_LIMIT: "DISCOUNT_USER_LIMIT_REACHED",
  /** The code was deleted after the order was cancelled. */
  PROMO_GONE: "DISCOUNT_NOT_FOUND",
} as const;

/**
 * The 403 of a re-price of an order with money received by an operator without
 * `payments:correct` (TASK-2375) — answered with its own line, not the generic
 * «немає права»: the operator holds `orders:write`, only this edit is refused.
 */
export const ORDER_PRICE_CHANGE_FORBIDDEN = "ORDER_PRICE_CHANGE_FORBIDDEN";

export type OrderConflictCode =
  (typeof ORDER_CONFLICT_CODE)[keyof typeof ORDER_CONFLICT_CODE];

/**
 * The narrow shape we read off a rejected request.
 *
 * Structural rather than `AxiosError`: the only fields that matter are the
 * status and the coded body, and typing it this way keeps the helper a pure
 * function that a test can call with a literal.
 */
export interface ApiErrorLike {
  response?: {
    status?: number;
    data?: { error?: string; message?: string } | unknown;
  };
}

/**
 * True when the request was refused because the order moved under the operator
 * — either a forbidden transition or a lost update.
 *
 * Keyed off the HTTP status ALONE; the code only refines which conflict it was
 * (TASK-622). `HttpExceptionFilter` puts an `error` field in EVERY body — for an
 * uncoded exception it is the class name, `Forbidden` or `Internal Server
 * Error` — so "the body has a code" is true of any failure at all. Treating it
 * as evidence told an operator who had just lost `orders:write` that the order
 * had changed and to reload, which they did, forever. A 409 without a body (a
 * proxy swallowed it) is still a conflict.
 */
export function isOrderConflict(
  error: ApiErrorLike | null | undefined,
): boolean {
  return apiErrorStatus(error) === 409;
}

/**
 * True when an edit was refused as a lost update — the order moved since the
 * operator started typing (TASK-1972). The edit forms answer it with the
 * stale-draft review (the colleague's version next to the draft), not a toast.
 *
 * Only the CODED stale refusal: a 409 without a code is not provably a lost
 * update, and the other codes are refusals of what the order is, which no
 * side-by-side comparison would resolve.
 */
export function isStaleWriteConflict(
  error: ApiErrorLike | null | undefined,
): boolean {
  return (
    isOrderConflict(error) && apiErrorCode(error) === ORDER_CONFLICT_CODE.STALE
  );
}

/** The promo-code refusals of a revive (AD-ORD-51). */
const PROMO_CODES: readonly string[] = [
  ORDER_CONFLICT_CODE.PROMO_EXHAUSTED,
  ORDER_CONFLICT_CODE.PROMO_USER_LIMIT,
  ORDER_CONFLICT_CODE.PROMO_GONE,
];

/**
 * Whether the refusal is answered with «Створити копію» (TASK-2048, AD-ORD-96):
 * a revive the spent promo code blocks cannot be repaired, but a copy without
 * the code at today's prices can be placed.
 */
export function offersCopy(error: ApiErrorLike | null | undefined): boolean {
  const code = apiErrorCode(error);
  return (
    isOrderConflict(error) && code !== undefined && PROMO_CODES.includes(code)
  );
}

/**
 * The words of the stale-draft review panel, for both order edit forms. Built
 * here, next to the rest of the conflict vocabulary, so the two forms cannot
 * drift into saying the same thing two ways.
 */
export const ORDER_STALE_REVIEW_LABELS = {
  title: dict.orderStatus.staleReviewTitle,
  diverging: dict.orderStatus.staleReviewDiverging,
  refreshed: dict.orderStatus.staleReviewRefreshed,
  theirs: dict.orderStatus.staleReviewTheirs,
  mine: dict.orderStatus.staleReviewMine,
  empty: dict.orderStatus.staleReviewEmpty,
  takeTheirs: dict.orderStatus.staleReviewTakeTheirs,
  keepMine: dict.orderStatus.staleReviewKeepMine,
  acknowledge: dict.orderStatus.staleReviewAcknowledge,
} as const;

/**
 * The Ukrainian sentence for a rejected status write, or `null` when the failure
 * was not a conflict at all (network, 500, 403) and the caller should fall back
 * to its generic message.
 *
 * A 409 whose code we do not recognise still gets a conflict sentence — the one
 * thing that is certainly true of any 409 here is that the operator's change did
 * not land and the screen is out of date.
 */
export function orderConflictMessage(
  error: ApiErrorLike | null | undefined,
): string | null {
  if (!isOrderConflict(error)) {
    return null;
  }

  const code = apiErrorCode(error);
  if (code === ORDER_CONFLICT_CODE.STALE) {
    return dict.orderStatus.conflict.ORDER_STALE;
  }
  if (code === ORDER_CONFLICT_CODE.TRANSITION_INVALID) {
    return dict.orderStatus.conflict.ORDER_TRANSITION_INVALID;
  }
  if (code === ORDER_CONFLICT_CODE.REVIVE_REFUNDED_PAYMENT) {
    return dict.orderStatus.conflict.ORDER_REVIVE_REFUNDED_PAYMENT;
  }
  if (code === ORDER_CONFLICT_CODE.PAYMENT_IN_PROGRESS) {
    return dict.orderStatus.conflict.ORDER_PAYMENT_IN_PROGRESS;
  }
  if (code === ORDER_CONFLICT_CODE.DELIVERY_LOCKED) {
    return dict.orderStatus.conflict.ORDER_DELIVERY_LOCKED;
  }
  if (code === ORDER_CONFLICT_CODE.PROMO_EXHAUSTED) {
    return dict.orderStatus.conflict.DISCOUNT_MAX_REDEMPTIONS_REACHED;
  }
  if (code === ORDER_CONFLICT_CODE.PROMO_USER_LIMIT) {
    return dict.orderStatus.conflict.DISCOUNT_USER_LIMIT_REACHED;
  }
  if (code === ORDER_CONFLICT_CODE.PROMO_GONE) {
    return dict.orderStatus.conflict.DISCOUNT_NOT_FOUND;
  }
  return dict.orderStatus.conflictUnknown;
}

/**
 * Whether the operator's screen is now definitely behind the server and the
 * honest instruction is "reload".
 *
 * True for STALE and for an uncoded 409. Deliberately FALSE for
 * TRANSITION_INVALID: that one is repaired by refetching the option list, which
 * the picker does automatically, so telling the operator to reload the page
 * would be busywork.
 *
 * FALSE for REVIVE_REFUNDED_PAYMENT too, and for a stronger reason: nothing is
 * out of date there. The refusal is about what the order IS, not about what the
 * screen knows, and reloading would show the operator the same order and the
 * same refusal (review of plan 180). The promo-code refusals of a revive
 * (AD-ORD-51) are the same kind: the code is spent, whatever the screen shows.
 */
const NO_RELOAD_CODES: readonly string[] = [
  ORDER_CONFLICT_CODE.TRANSITION_INVALID,
  ORDER_CONFLICT_CODE.REVIVE_REFUNDED_PAYMENT,
  ORDER_CONFLICT_CODE.PAYMENT_IN_PROGRESS,
  ORDER_CONFLICT_CODE.DELIVERY_LOCKED,
  ORDER_CONFLICT_CODE.BALANCE_CHANGE_UNCONFIRMED,
  ORDER_CONFLICT_CODE.PROMO_EXHAUSTED,
  ORDER_CONFLICT_CODE.PROMO_USER_LIMIT,
  ORDER_CONFLICT_CODE.PROMO_GONE,
];

export function requiresReload(
  error: ApiErrorLike | null | undefined,
): boolean {
  if (!isOrderConflict(error)) {
    return false;
  }
  const code = apiErrorCode(error);
  return code === undefined || !NO_RELOAD_CODES.includes(code);
}

/**
 * What an operator reads when an order write is refused: the conflict sentence
 * for a 409, «немає права» for a 403, `null` for anything else so the caller
 * falls back to its own generic copy (TASK-622).
 *
 * The 403 is named rather than folded into the generic failure because the two
 * have opposite remedies: "try again" is useless without the grant, and the
 * operator needs to know that asking the owner — not reloading — is the fix.
 */
export function orderWriteErrorMessage(
  error: ApiErrorLike | null | undefined,
): string | null {
  if (apiErrorStatus(error) === 403) {
    return dict.orderStatus.forbidden;
  }
  return orderConflictMessage(error);
}
