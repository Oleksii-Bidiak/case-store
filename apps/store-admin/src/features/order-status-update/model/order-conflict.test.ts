import { dict } from "@/shared/config";
import {
  ORDER_CONFLICT_CODE,
  isOrderConflict,
  isStaleWriteConflict,
  orderConflictMessage,
  offersCopy,
  orderWriteErrorMessage,
  requiresReload,
} from "./order-conflict";

/** Build the shape an Axios rejection presents to the caller. */
function rejection(status: number, error?: string) {
  return {
    response: {
      status,
      data: error === undefined ? {} : { error, message: "server prose" },
    },
  };
}

describe("orderConflictMessage (TASK-332)", () => {
  it("names the lost update for ORDER_STALE, and tells the operator to reload", () => {
    const error = rejection(409, ORDER_CONFLICT_CODE.STALE);

    expect(orderConflictMessage(error)).toBe(
      dict.orderStatus.conflict.ORDER_STALE,
    );
    // Edge case E-11: the operator's screen is behind the server, and the only
    // safe next move is to look at the current state.
    expect(requiresReload(error)).toBe(true);
  });

  it("explains a forbidden move for ORDER_TRANSITION_INVALID without demanding a reload", () => {
    const error = rejection(409, ORDER_CONFLICT_CODE.TRANSITION_INVALID);

    expect(orderConflictMessage(error)).toBe(
      dict.orderStatus.conflict.ORDER_TRANSITION_INVALID,
    );
    // The picker refetches its own options, so a page reload would be busywork.
    expect(requiresReload(error)).toBe(false);
  });

  it("names the settled money for ORDER_REVIVE_REFUNDED_PAYMENT and does not demand a reload", () => {
    const error = rejection(409, ORDER_CONFLICT_CODE.REVIVE_REFUNDED_PAYMENT);

    expect(orderConflictMessage(error)).toBe(
      dict.orderStatus.conflict.ORDER_REVIVE_REFUNDED_PAYMENT,
    );
    // Nothing is out of date here: the refusal is about what the order IS, so a
    // reload would show the same order and the same refusal (review of plan 180).
    expect(requiresReload(error)).toBe(false);
    // And it must name the only move that works, not a payment status the
    // operator cannot reach — PAYMENT_TRANSITIONS[REFUNDED] is empty.
    expect(orderConflictMessage(error)).toContain("нове замовлення");
  });

  // Review R3: the delivery edit's own refusals — neither is a stale screen.
  it.each([
    [ORDER_CONFLICT_CODE.PAYMENT_IN_PROGRESS, "ORDER_PAYMENT_IN_PROGRESS"],
    [ORDER_CONFLICT_CODE.DELIVERY_LOCKED, "ORDER_DELIVERY_LOCKED"],
  ] as const)("words %s and does not demand a reload", (code, key) => {
    const error = rejection(409, code);

    expect(orderConflictMessage(error)).toBe(dict.orderStatus.conflict[key]);
    expect(requiresReload(error)).toBe(false);
  });

  // TASK-2375: the server asks the operator to confirm a balance change — the
  // form answers it with a dialog; nothing on screen is out of date.
  it("does not demand a reload for an unconfirmed balance change", () => {
    expect(
      requiresReload(
        rejection(409, ORDER_CONFLICT_CODE.BALANCE_CHANGE_UNCONFIRMED),
      ),
    ).toBe(false);
  });

  // AD-ORD-51 (TASK-1966): reviving a cancelled order re-claims its promo slot
  // (TASK-771); `OrderRepository.reclaimRedemption` refuses with a DISCOUNT_*
  // 409 and the order stays CANCELLED. These used to fall into conflictUnknown —
  // «Замовлення змінилося… оновіть сторінку» — which was false, and reloading
  // showed the same order and the same refusal.
  it.each([
    [
      ORDER_CONFLICT_CODE.PROMO_EXHAUSTED,
      dict.orderStatus.conflict.DISCOUNT_MAX_REDEMPTIONS_REACHED,
    ],
    [
      ORDER_CONFLICT_CODE.PROMO_USER_LIMIT,
      dict.orderStatus.conflict.DISCOUNT_USER_LIMIT_REACHED,
    ],
    [
      ORDER_CONFLICT_CODE.PROMO_GONE,
      dict.orderStatus.conflict.DISCOUNT_NOT_FOUND,
    ],
  ])(
    "names the promo code refusing a revive (%s), without demanding a reload",
    (code, message) => {
      const error = rejection(409, code);

      expect(orderConflictMessage(error)).toBe(message);
      expect(orderConflictMessage(error)).not.toBe(
        dict.orderStatus.conflictUnknown,
      );
      // The order stays cancelled — the sentence says so.
      expect(message).toMatch(/лишається скасованим/);
      expect(message).toMatch(/[Пп]ромокод/);
      // Nothing is out of date: reloading shows the same refusal.
      expect(requiresReload(error)).toBe(false);
    },
  );

  it("still produces a conflict sentence for a 409 whose body carries no code", () => {
    const error = rejection(409);

    expect(orderConflictMessage(error)).toBe(dict.orderStatus.conflictUnknown);
    expect(requiresReload(error)).toBe(true);
  });

  it("produces a sentence for an unrecognised code rather than echoing the server", () => {
    const error = rejection(409, "ORDER_SOMETHING_NEW");

    expect(orderConflictMessage(error)).toBe(dict.orderStatus.conflictUnknown);
    // The English prose the backend sent must never reach an operator.
    expect(orderConflictMessage(error)).not.toContain("server prose");
  });

  it("returns null for failures that are not conflicts, so the caller falls back", () => {
    expect(orderConflictMessage(rejection(500))).toBeNull();
    expect(orderConflictMessage(rejection(403))).toBeNull();
    expect(orderConflictMessage(undefined)).toBeNull();
    expect(orderConflictMessage(null)).toBeNull();
    // A network failure has no `response` at all.
    expect(orderConflictMessage({})).toBeNull();
  });

  it("does NOT treat a coded 500 as a conflict — the status decides, the code only refines (TASK-622)", () => {
    // Every body carries `error`, so the code alone is no evidence of anything:
    // a 500 must fall back to the generic failure, not «оновіть сторінку».
    const error = rejection(500, ORDER_CONFLICT_CODE.STALE);
    expect(isOrderConflict(error)).toBe(false);
    expect(orderConflictMessage(error)).toBeNull();
    expect(requiresReload(error)).toBe(false);
  });

  it("does not read the exception name Nest puts in every body as a conflict (TASK-622)", () => {
    // The real 403 envelope from HttpExceptionFilter.
    expect(isOrderConflict(rejection(403, "Forbidden"))).toBe(false);
    expect(orderConflictMessage(rejection(403, "Forbidden"))).toBeNull();
    expect(orderConflictMessage(rejection(400, "Bad Request"))).toBeNull();
    expect(
      orderConflictMessage(rejection(500, "Internal Server Error")),
    ).toBeNull();
  });

  it("does not treat a plain 500 as a conflict", () => {
    expect(isOrderConflict(rejection(500))).toBe(false);
  });
});

describe("orderWriteErrorMessage (TASK-622)", () => {
  it("names the missing grant for a 403 instead of «замовлення змінилося»", () => {
    const message = orderWriteErrorMessage(rejection(403, "Forbidden"));

    expect(message).toBe(dict.orderStatus.forbidden);
    expect(message).not.toBe(dict.orderStatus.conflictUnknown);
    // And a 403 is never a reload case: reloading does not grant the right.
    expect(requiresReload(rejection(403, "Forbidden"))).toBe(false);
  });

  it("passes a 409 through to the conflict sentence", () => {
    expect(
      orderWriteErrorMessage(rejection(409, ORDER_CONFLICT_CODE.STALE)),
    ).toBe(dict.orderStatus.conflict.ORDER_STALE);
  });

  it("returns null for a 500 and a 400, so the caller shows its generic copy", () => {
    expect(
      orderWriteErrorMessage(rejection(500, "Internal Server Error")),
    ).toBeNull();
    expect(orderWriteErrorMessage(rejection(400, "Bad Request"))).toBeNull();
    expect(orderWriteErrorMessage({})).toBeNull();
  });
});

/**
 * TASK-1972: a lost update on an edit form opens the stale-draft review; every
 * other refusal keeps its message. A 409 with no code at all (a proxy ate the
 * body) is not provably a lost update, so it is not reviewed either.
 */
describe("isStaleWriteConflict (TASK-1972)", () => {
  it("is true only for a 409 ORDER_STALE", () => {
    expect(
      isStaleWriteConflict(rejection(409, ORDER_CONFLICT_CODE.STALE)),
    ).toBe(true);
    expect(
      isStaleWriteConflict(
        rejection(409, ORDER_CONFLICT_CODE.TRANSITION_INVALID),
      ),
    ).toBe(false);
    expect(isStaleWriteConflict(rejection(409))).toBe(false);
    expect(isStaleWriteConflict(rejection(403, "Forbidden"))).toBe(false);
    expect(isStaleWriteConflict(null)).toBe(false);
  });
});

// TASK-2048 / AD-ORD-96: a spent promo code is answered with «Створити копію».
describe("offersCopy", () => {
  it.each([
    ORDER_CONFLICT_CODE.PROMO_EXHAUSTED,
    ORDER_CONFLICT_CODE.PROMO_USER_LIMIT,
    ORDER_CONFLICT_CODE.PROMO_GONE,
  ])("is true for the promo refusal %s", (code) => {
    expect(offersCopy(rejection(409, code))).toBe(true);
  });

  it.each([
    [409, ORDER_CONFLICT_CODE.STALE],
    [409, undefined],
    [400, ORDER_CONFLICT_CODE.PROMO_EXHAUSTED],
  ])("is false for %s %s", (status, code) => {
    expect(offersCopy(rejection(status, code))).toBe(false);
  });

  it("is false with no error", () => {
    expect(offersCopy(null)).toBe(false);
  });
});
