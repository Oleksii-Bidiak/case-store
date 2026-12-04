import {
  awaitingPaymentMinutes,
  isUnpaidOnlineOrder,
  PAYMENT_LAPSE_POLL_MS,
  paymentLapsePoll,
  reservationMinutesLeft,
} from "./payment-countdown";

const NOW = Date.parse("2026-10-04T12:00:00.000Z");
const inMs = (ms: number) => new Date(NOW + ms).toISOString();

describe("reservationMinutesLeft (TASK-217)", () => {
  it("rounds a partial minute UP", () => {
    expect(reservationMinutesLeft(inMs(22 * 60_000 + 10_000), NOW)).toBe(23);
    expect(reservationMinutesLeft(inMs(23 * 60_000), NOW)).toBe(23);
    expect(reservationMinutesLeft(inMs(1), NOW)).toBe(1);
  });

  it("is 0 at and after the deadline", () => {
    expect(reservationMinutesLeft(inMs(0), NOW)).toBe(0);
    expect(reservationMinutesLeft(inMs(-60_000), NOW)).toBe(0);
  });

  it("is 0 without a timed reservation or with an unreadable one", () => {
    expect(reservationMinutesLeft(null, NOW)).toBe(0);
    expect(reservationMinutesLeft(undefined, NOW)).toBe(0);
    expect(reservationMinutesLeft("не дата", NOW)).toBe(0);
  });
});

describe("awaitingPaymentMinutes (TASK-217)", () => {
  const awaiting = {
    paymentMethod: "ONLINE",
    paymentStatus: "PENDING",
    status: "PENDING",
    reservationExpiresAt: inMs(10 * 60_000),
  } as const;

  it("counts down an unpaid online order that still holds its stock", () => {
    expect(awaitingPaymentMinutes(awaiting, NOW)).toBe(10);
  });

  // TASK-2082: an instalment order holds its goods on the same deadline, and a
  // refused card leaves the order payable until it — both count down.
  it("counts down an unpaid instalment order too", () => {
    expect(
      awaitingPaymentMinutes(
        { ...awaiting, paymentMethod: "INSTALLMENTS" },
        NOW,
      ),
    ).toBe(10);
  });

  it("counts down after a refused card (FAILED) until the deadline", () => {
    expect(
      awaitingPaymentMinutes({ ...awaiting, paymentStatus: "FAILED" }, NOW),
    ).toBe(10);
    expect(
      awaitingPaymentMinutes(
        { ...awaiting, paymentMethod: "INSTALLMENTS", paymentStatus: "FAILED" },
        NOW,
      ),
    ).toBe(10);
  });

  it.each([
    ["cash on delivery", { paymentMethod: "ON_DELIVERY" }],
    ["a bank transfer", { paymentMethod: "BANK_TRANSFER" }],
    ["a paid order", { paymentStatus: "PAID" }],
    ["a part-paid order", { paymentStatus: "PARTIALLY_PAID" }],
    ["an order already confirmed", { status: "CONFIRMED" }],
    ["a cancelled order", { status: "CANCELLED" }],
    ["no reservation", { reservationExpiresAt: null }],
    ["a lapsed reservation", { reservationExpiresAt: inMs(-1) }],
  ] as const)("is 0 for %s", (_label, override) => {
    expect(awaitingPaymentMinutes({ ...awaiting, ...override }, NOW)).toBe(0);
  });
});

describe("isUnpaidOnlineOrder (TASK-2082)", () => {
  const base = {
    paymentMethod: "ONLINE",
    paymentStatus: "PENDING",
    status: "PENDING",
  } as const;

  it.each([
    ["online, pending", {}],
    ["online, refused", { paymentStatus: "FAILED" }],
    ["instalments, pending", { paymentMethod: "INSTALLMENTS" }],
  ] as const)("is true for %s", (_label, override) => {
    expect(isUnpaidOnlineOrder({ ...base, ...override })).toBe(true);
  });

  it.each([
    ["cash on delivery", { paymentMethod: "ON_DELIVERY" }],
    ["a paid order", { paymentStatus: "PAID" }],
    ["a cancelled order", { status: "CANCELLED" }],
  ] as const)("is false for %s", (_label, override) => {
    expect(isUnpaidOnlineOrder({ ...base, ...override })).toBe(false);
  });
});

/**
 * Past the deadline the server cancels the order within a minute; the page
 * asks again until it sees that, so the panel's buttons are not replaced by
 * nothing at all (TASK-2082).
 */
describe("paymentLapsePoll (TASK-2082)", () => {
  const order = {
    paymentMethod: "ONLINE",
    paymentStatus: "FAILED",
    status: "PENDING",
    reservationExpiresAt: inMs(-1),
  } as const;

  it("polls an unpaid order whose deadline has just passed", () => {
    expect(paymentLapsePoll(order, NOW)).toBe(PAYMENT_LAPSE_POLL_MS);
  });

  it.each([
    ["a running deadline", { reservationExpiresAt: inMs(60_000) }],
    ["no deadline at all", { reservationExpiresAt: null }],
    ["a cancelled order", { status: "CANCELLED" }],
    ["cash on delivery", { paymentMethod: "ON_DELIVERY" }],
  ] as const)("does not poll with %s", (_label, override) => {
    expect(paymentLapsePoll({ ...order, ...override }, NOW)).toBe(false);
  });

  it("does not poll without an order", () => {
    expect(paymentLapsePoll(undefined, NOW)).toBe(false);
  });
});
