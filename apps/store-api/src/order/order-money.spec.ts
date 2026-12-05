import {
  DeliveryMethod,
  MoneyDirection,
  MoneyEntryKind,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from '@prisma/client';
import {
  IN_KINDS,
  OUT_KINDS,
  allocateReturnCredit,
  allowedInKinds,
  canReverse,
  deriveBalance,
  derivePaymentStatus,
  directionOf,
  ledgerTotals,
  offsetAmountKop,
  replacementOffsetKop,
  offsetOutTotal,
  providerRefundAvailableKop,
  reversalDraft,
  unitsCreditKop,
} from './order-money';

/**
 * TASK-2047 / TASK-2046 / TASK-951 — the derived rules of the order money ledger
 * (R2 "payment from one place", plan §1). Pure: every number is integer kopecks.
 */
describe('order-money', () => {
  describe('derivePaymentStatus', () => {
    const TOTAL = 100_000;

    it.each<[string, number, number, boolean, PaymentStatus]>([
      ['nothing paid', 0, 0, false, PaymentStatus.PENDING],
      ['nothing paid, last attempt failed', 0, 0, true, PaymentStatus.FAILED],
      ['part paid', 40_000, 0, false, PaymentStatus.PARTIALLY_PAID],
      [
        'part paid, a later attempt failed — still part paid',
        40_000,
        0,
        true,
        PaymentStatus.PARTIALLY_PAID,
      ],
      ['paid exactly', TOTAL, 0, false, PaymentStatus.PAID],
      ['overpaid', TOTAL + 1, 0, false, PaymentStatus.PAID],
      ['paid then a failed attempt — still paid', TOTAL, 0, true, PaymentStatus.PAID],
      ['all paid money back', TOTAL, TOTAL, false, PaymentStatus.REFUNDED],
      ['part paid, all of it back', 40_000, 40_000, false, PaymentStatus.REFUNDED],
      ['some money back', TOTAL, 1, false, PaymentStatus.PARTIALLY_REFUNDED],
      ['part paid, some back', 40_000, 10_000, false, PaymentStatus.PARTIALLY_REFUNDED],
    ])('%s → %s', (_label, paidKop, refundedKop, lastAttemptFailed, expected) => {
      expect(
        derivePaymentStatus({
          totalKop: TOTAL,
          paidKop,
          refundedKop,
          lastAttemptFailed,
          paymentMethod: PaymentMethod.ONLINE,
        }),
      ).toBe(expected);
    });

    it('a zero-total order with nothing paid stays PENDING, not PAID', () => {
      expect(
        derivePaymentStatus({
          totalKop: 0,
          paidKop: 0,
          refundedKop: 0,
          lastAttemptFailed: false,
          paymentMethod: PaymentMethod.ONLINE,
        }),
      ).toBe(PaymentStatus.PENDING);
    });
  });

  describe('derivePaymentStatus — a failed attempt counts only on a card order (TASK-2083)', () => {
    const unpaid = { totalKop: 100_000, paidKop: 0, refundedKop: 0, lastAttemptFailed: true };

    it.each([PaymentMethod.ONLINE, PaymentMethod.INSTALLMENTS])(
      'a %s order whose last attempt failed is FAILED',
      (paymentMethod) => {
        expect(derivePaymentStatus({ ...unpaid, paymentMethod })).toBe(PaymentStatus.FAILED);
      },
    );

    it.each([PaymentMethod.ON_DELIVERY, PaymentMethod.BANK_TRANSFER])(
      'a %s order whose last attempt failed is still PENDING — it is paid another way',
      (paymentMethod) => {
        expect(derivePaymentStatus({ ...unpaid, paymentMethod })).toBe(PaymentStatus.PENDING);
      },
    );
  });

  describe('derivePaymentStatus — a legacy refund label with no amount (TASK-2047 A2)', () => {
    const base = {
      totalKop: 100_000,
      paidKop: 100_000,
      lastAttemptFailed: false,
      paymentMethod: PaymentMethod.ONLINE,
    };

    it.each([PaymentStatus.PARTIALLY_REFUNDED, PaymentStatus.REFUNDED])(
      'keeps %s while no money has gone out on the ledger',
      (label) => {
        expect(derivePaymentStatus({ ...base, refundedKop: 0, legacyRefundLabel: label })).toBe(
          label,
        );
      },
    );

    it('derives as usual once a refund is on the ledger', () => {
      expect(
        derivePaymentStatus({
          ...base,
          refundedKop: 100_000,
          legacyRefundLabel: PaymentStatus.PARTIALLY_REFUNDED,
        }),
      ).toBe(PaymentStatus.REFUNDED);
    });

    it('ignores a label that is not a refund label', () => {
      expect(
        derivePaymentStatus({ ...base, refundedKop: 0, legacyRefundLabel: PaymentStatus.PAID }),
      ).toBe(PaymentStatus.PAID);
    });
  });

  describe('providerRefundAvailableKop', () => {
    it('is what is left on the attempt when the order has more headroom', () => {
      expect(
        providerRefundAvailableKop({
          paymentInKop: 100_000,
          paymentRefundedKop: 60_000,
          orderPaidKop: 150_000,
          orderRefundedKop: 60_000,
        }),
      ).toBe(40_000);
    });

    it('is capped by the order ceiling (paid − refunded across every kind)', () => {
      expect(
        providerRefundAvailableKop({
          paymentInKop: 100_000,
          paymentRefundedKop: 0,
          orderPaidKop: 100_000,
          orderRefundedKop: 70_000,
        }),
      ).toBe(30_000);
    });

    it('never goes below zero', () => {
      expect(
        providerRefundAvailableKop({
          paymentInKop: 0,
          paymentRefundedKop: 0,
          orderPaidKop: 0,
          orderRefundedKop: 0,
        }),
      ).toBe(0);
    });
  });

  describe('deriveBalance', () => {
    it('total − returnCredit − paid + refunded on a live order', () => {
      expect(
        deriveBalance({
          totalKop: 100_000,
          returnCreditKop: 30_000,
          paidKop: 50_000,
          refundedKop: 10_000,
          orderStatus: OrderStatus.DELIVERED,
        }),
      ).toBe(100_000 - 30_000 - 50_000 + 10_000);
    });

    it('is negative when the shop owes the customer', () => {
      expect(
        deriveBalance({
          totalKop: 100_000,
          returnCreditKop: 40_000,
          paidKop: 100_000,
          refundedKop: 0,
          orderStatus: OrderStatus.DELIVERED,
        }),
      ).toBe(-40_000);
    });

    // REFUNDED (derived since TASK-1969) has its own rule — order-money-refunded.spec.ts.
    it.each([OrderStatus.CANCELLED])(
      'a %s order owes nothing for goods: unpaid → 0, paid → the shop owes it all back',
      (orderStatus) => {
        expect(
          deriveBalance({
            totalKop: 100_000,
            returnCreditKop: 0,
            paidKop: 0,
            refundedKop: 0,
            orderStatus,
          }),
        ).toBe(0);
        expect(
          deriveBalance({
            totalKop: 100_000,
            returnCreditKop: 0,
            paidKop: 100_000,
            refundedKop: 25_000,
            orderStatus,
          }),
        ).toBe(-75_000);
      },
    );
  });

  describe('allocateReturnCredit', () => {
    it('without a discount every line keeps its gross value', () => {
      expect(allocateReturnCredit([{ grossKop: 1_000 }, { grossKop: 2_550 }], 0)).toEqual([
        1_000, 2_550,
      ]);
    });

    it('splits the discount proportionally when it divides evenly', () => {
      expect(allocateReturnCredit([{ grossKop: 10_000 }, { grossKop: 30_000 }], 4_000)).toEqual([
        9_000, 27_000,
      ]);
    });

    it('hands the leftover kopecks to the largest remainders, ties to the earlier line', () => {
      // 100 kop over three equal lines: 33.33 each → floors 33, one kopeck left over.
      const credits = allocateReturnCredit(
        [{ grossKop: 1_000 }, { grossKop: 1_000 }, { grossKop: 1_000 }],
        100,
      );
      expect(credits).toEqual([966, 967, 967]);
    });

    it.each([
      [[{ grossKop: 333 }, { grossKop: 667 }, { grossKop: 1 }], 101],
      [[{ grossKop: 19_999 }, { grossKop: 7 }, { grossKop: 12_345 }, { grossKop: 50_000 }], 9_999],
      [[{ grossKop: 1 }, { grossKop: 1 }, { grossKop: 1 }], 2],
      [[{ grossKop: 89_900_000 }, { grossKop: 49_900_000 }], 13_333_337],
    ])('Σ credits = Σ gross − discount exactly (%j, %i)', (lines, discountKop) => {
      const credits = allocateReturnCredit(lines, discountKop);
      const gross = lines.reduce((sum, line) => sum + line.grossKop, 0);
      expect(credits.reduce((sum, c) => sum + c, 0)).toBe(gross - discountKop);
      credits.forEach((credit, i) => {
        expect(Number.isInteger(credit)).toBe(true);
        expect(credit).toBeGreaterThanOrEqual(0);
        expect(credit).toBeLessThanOrEqual(lines[i].grossKop);
      });
    });

    it('clamps a discount larger than the goods to the goods', () => {
      expect(allocateReturnCredit([{ grossKop: 500 }, { grossKop: 500 }], 5_000)).toEqual([0, 0]);
    });

    it('returns an empty list for no lines', () => {
      expect(allocateReturnCredit([], 100)).toEqual([]);
    });

    it('refuses a non-integer amount', () => {
      expect(() => allocateReturnCredit([{ grossKop: 10.5 }], 0)).toThrow();
      expect(() => allocateReturnCredit([{ grossKop: 10 }], 0.5)).toThrow();
    });
  });

  describe('unitsCreditKop', () => {
    it('returning every unit gives the whole line credit', () => {
      expect(unitsCreditKop(1_001, 3, 0, 3)).toBe(1_001);
    });

    it('partial returns telescope: their sum is the line credit, never more', () => {
      const line = 1_001;
      const first = unitsCreditKop(line, 3, 0, 1);
      const second = unitsCreditKop(line, 3, 1, 1);
      const third = unitsCreditKop(line, 3, 2, 1);
      expect([first, second, third]).toEqual([333, 334, 334]);
      expect(first + second + third).toBe(line);
    });

    it('caps units beyond the bought quantity', () => {
      expect(unitsCreditKop(900, 2, 2, 1)).toBe(0);
      expect(unitsCreditKop(900, 2, 1, 5)).toBe(450);
    });
  });

  describe('allowedInKinds', () => {
    const DELIVERY_KIND: Record<DeliveryMethod, MoneyEntryKind | null> = {
      NOVA_POSHTA: MoneyEntryKind.COD_NOVA_POSHTA,
      PICKUP: MoneyEntryKind.PAID_AT_POINT,
      COURIER: MoneyEntryKind.PAID_TO_COURIER,
      OTHER: null,
    };

    const cases = Object.values(PaymentMethod).flatMap((payment) =>
      Object.values(DeliveryMethod).map((delivery) => [payment, delivery] as const),
    );

    it.each(cases)(
      '%s × %s: the delivery kind plus a bank transfer, never LiqPay',
      (payment, delivery) => {
        const kinds = allowedInKinds(payment, delivery);
        const expected = [DELIVERY_KIND[delivery], MoneyEntryKind.BANK_TRANSFER].filter(
          (kind): kind is MoneyEntryKind => kind !== null,
        );
        expect([...kinds].sort()).toEqual([...expected].sort());
        expect(kinds).not.toContain(MoneyEntryKind.LIQPAY_PAYMENT);
        kinds.forEach((kind) => expect(directionOf(kind)).toBe(MoneyDirection.IN));
      },
    );

    it('lists the bank transfer first when that is how the customer chose to pay', () => {
      expect(allowedInKinds(PaymentMethod.BANK_TRANSFER, DeliveryMethod.PICKUP)[0]).toBe(
        MoneyEntryKind.BANK_TRANSFER,
      );
      expect(allowedInKinds(PaymentMethod.ON_DELIVERY, DeliveryMethod.PICKUP)[0]).toBe(
        MoneyEntryKind.PAID_AT_POINT,
      );
    });
  });

  describe('directionOf', () => {
    it('every kind belongs to exactly one direction', () => {
      expect([...IN_KINDS, ...OUT_KINDS].sort()).toEqual(Object.values(MoneyEntryKind).sort());
      IN_KINDS.forEach((kind) => expect(directionOf(kind)).toBe(MoneyDirection.IN));
      OUT_KINDS.forEach((kind) => expect(directionOf(kind)).toBe(MoneyDirection.OUT));
    });
  });

  describe('offsetOutTotal (TASK-2048)', () => {
    const out = (kind: MoneyEntryKind, amountKop: number, over: object = {}) => ({
      direction: MoneyDirection.OUT,
      kind,
      amountKop,
      reversalOfId: null,
      voidedAt: null,
      ...over,
    });

    it('counts only the «Залік» to a copy, not money sent back to the customer', () => {
      expect(
        offsetOutTotal([
          out(MoneyEntryKind.OFFSET_TO_ORDER, 30_000),
          out(MoneyEntryKind.CASH_REFUND, 70_000),
        ]),
      ).toBe(30_000);
    });

    it('nets reversals and ignores voided rows', () => {
      expect(
        offsetOutTotal([
          out(MoneyEntryKind.OFFSET_TO_ORDER, 30_000),
          out(MoneyEntryKind.OFFSET_TO_ORDER, 10_000, { reversalOfId: 'x' }),
          out(MoneyEntryKind.OFFSET_TO_ORDER, 5_000, { voidedAt: new Date() }),
        ]),
      ).toBe(20_000);
    });

    it('is zero on a ledger without offsets', () => {
      expect(offsetOutTotal([])).toBe(0);
    });
  });

  describe('ledgerTotals', () => {
    const entry = (
      over: Partial<{
        id: string;
        direction: MoneyDirection;
        amountKop: number;
        reversalOfId: string | null;
        voidedAt: Date | null;
      }>,
    ) => ({
      id: 'e',
      direction: MoneyDirection.IN,
      amountKop: 0,
      reversalOfId: null,
      voidedAt: null,
      ...over,
    });

    it('sums each direction, net of its reversals, ignoring voided rows', () => {
      expect(
        ledgerTotals([
          entry({ id: 'a', amountKop: 50_000 }),
          entry({ id: 'b', amountKop: 20_000 }),
          entry({ id: 'c', amountKop: 20_000, reversalOfId: 'b' }),
          entry({ id: 'd', direction: MoneyDirection.OUT, amountKop: 10_000 }),
          entry({
            id: 'e',
            direction: MoneyDirection.OUT,
            amountKop: 7_000,
            voidedAt: new Date(),
          }),
        ]),
      ).toEqual({ paidKop: 50_000, refundedKop: 10_000 });
    });

    it('an empty ledger is zero both ways', () => {
      expect(ledgerTotals([])).toEqual({ paidKop: 0, refundedKop: 0 });
    });
  });

  describe('canReverse / reversalDraft', () => {
    const manual = {
      id: 'in-1',
      direction: MoneyDirection.IN,
      kind: MoneyEntryKind.COD_NOVA_POSHTA,
      amountKop: 12_345,
      reversalOfId: null,
      voidedAt: null,
      reversed: false,
    };

    it('a manual entry can be reversed', () => {
      expect(canReverse(manual)).toEqual({ ok: true });
    });

    it('never a reversal of a reversal', () => {
      expect(canReverse({ ...manual, reversalOfId: 'other' })).toEqual({
        ok: false,
        reason: 'REVERSAL_OF_REVERSAL',
      });
    });

    it.each([MoneyEntryKind.LIQPAY_PAYMENT, MoneyEntryKind.LIQPAY_REFUND])(
      'never a LiqPay entry (%s) — the provider owns it',
      (kind) => {
        expect(canReverse({ ...manual, kind })).toEqual({ ok: false, reason: 'PROVIDER_ENTRY' });
      },
    );

    it('never a voided entry — it moved no money', () => {
      expect(canReverse({ ...manual, voidedAt: new Date() })).toEqual({
        ok: false,
        reason: 'VOIDED',
      });
    });

    it('never twice', () => {
      expect(canReverse({ ...manual, reversed: true })).toEqual({
        ok: false,
        reason: 'ALREADY_REVERSED',
      });
    });

    it('the draft mirrors the original: same direction, kind and amount', () => {
      expect(reversalDraft(manual)).toEqual({
        direction: MoneyDirection.IN,
        kind: MoneyEntryKind.COD_NOVA_POSHTA,
        amountKop: 12_345,
        reversalOfId: 'in-1',
      });
    });
  });

  // TASK-2048: «Створити копію» moves what the customer already paid to the copy
  // as a pair of «Залік» rows — OUT on the original, IN on the copy.
  describe('offset kinds (TASK-2048)', () => {
    it('the original gives the money (OUT), the copy receives it (IN)', () => {
      expect(directionOf(MoneyEntryKind.OFFSET_TO_ORDER)).toBe(MoneyDirection.OUT);
      expect(directionOf(MoneyEntryKind.OFFSET_FROM_ORDER)).toBe(MoneyDirection.IN);
    });

    it('an operator is never offered an offset as a receipt kind', () => {
      for (const method of Object.values(PaymentMethod)) {
        for (const delivery of Object.values(DeliveryMethod)) {
          expect(allowedInKinds(method, delivery)).not.toContain(MoneyEntryKind.OFFSET_FROM_ORDER);
        }
      }
    });

    it.each([MoneyEntryKind.OFFSET_TO_ORDER, MoneyEntryKind.OFFSET_FROM_ORDER])(
      'an offset row (%s) is never reversed on its own — its twin is on the other order',
      (kind) => {
        expect(
          canReverse({
            id: 'off-1',
            direction: directionOf(kind),
            kind,
            amountKop: 10_000,
            reversalOfId: null,
            voidedAt: null,
            reversed: false,
          }),
        ).toEqual({ ok: false, reason: 'OFFSET_ENTRY' });
      },
    );

    describe('offsetAmountKop', () => {
      it.each<[string, number, number, number, number]>([
        ['all of it when the copy costs more', 50_000, 0, 80_000, 50_000],
        ['the copy total when it costs less — the rest stays owed back', 80_000, 0, 50_000, 50_000],
        ['net of what already went back', 80_000, 30_000, 100_000, 50_000],
        ['nothing when nothing is held', 40_000, 40_000, 100_000, 0],
        ['nothing when nothing was paid', 0, 0, 100_000, 0],
        ['nothing for a free copy', 40_000, 0, 0, 0],
      ])('%s', (_label, paidKop, refundedKop, copyTotalKop, expected) => {
        expect(offsetAmountKop({ paidKop, refundedKop, copyTotalKop })).toBe(expected);
      });

      it('refuses anything but integer kopecks', () => {
        expect(() => offsetAmountKop({ paidKop: 1.5, refundedKop: 0, copyTotalKop: 10 })).toThrow(
          RangeError,
        );
      });
    });

    // TASK-2049: a replacement order is paid with what the return still owes —
    // but only with money the original actually holds.
    describe('replacementOffsetKop (TASK-2049)', () => {
      it.each<[string, number, number, number, number, number]>([
        ['the whole credit on a paid original', 40_000, 0, 100_000, 0, 40_000],
        [
          'the credit less what was already paid out on the return',
          40_000,
          15_000,
          100_000,
          15_000,
          25_000,
        ],
        ['nothing on an unpaid original', 40_000, 0, 0, 0, 0],
        ['only what the original still holds when it was part-paid', 40_000, 0, 30_000, 0, 30_000],
        ['net of what the original already gave back', 40_000, 0, 100_000, 70_000, 30_000],
        ['nothing once the credit was paid out in full', 40_000, 40_000, 100_000, 40_000, 0],
        ['never negative when payouts exceed a lowered credit', 10_000, 15_000, 100_000, 15_000, 0],
        ['nothing for a credit lowered to zero', 0, 0, 100_000, 0, 0],
      ])('%s', (_label, creditKop, paidOutKop, paidKop, refundedKop, expected) => {
        expect(replacementOffsetKop({ creditKop, paidOutKop, paidKop, refundedKop })).toBe(
          expected,
        );
      });

      it('refuses anything but integer kopecks', () => {
        expect(() =>
          replacementOffsetKop({ creditKop: 1.5, paidOutKop: 0, paidKop: 10, refundedKop: 0 }),
        ).toThrow(RangeError);
      });
    });
  });
});
