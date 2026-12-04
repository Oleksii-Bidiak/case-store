import { DeliveryMethod, OrderStatus, PaymentMethod, PaymentStatus } from '@prisma/client';
import { payOnDeliveryRefusal, type PayOnDeliveryFacts } from './pay-on-delivery';

/**
 * «Оплачу при отриманні» (TASK-2083) — when a customer may switch an unpaid card
 * order to cash on delivery. Pure: the clock is an argument.
 */
describe('payOnDeliveryRefusal', () => {
  const NOW = new Date('2026-12-04T12:00:00.000Z');
  const facts = (overrides: Partial<PayOnDeliveryFacts> = {}): PayOnDeliveryFacts => ({
    paymentMethod: PaymentMethod.ONLINE,
    paymentStatus: PaymentStatus.FAILED,
    paidKop: 0,
    status: OrderStatus.PENDING,
    restockedAt: null,
    reservationExpiresAt: new Date(NOW.getTime() + 60_000),
    deliveryMethod: DeliveryMethod.NOVA_POSHTA,
    ...overrides,
  });

  it.each([PaymentMethod.ONLINE, PaymentMethod.INSTALLMENTS])(
    'allows an unpaid %s order before its deadline',
    (paymentMethod) => {
      expect(payOnDeliveryRefusal(facts({ paymentMethod }), NOW)).toBeNull();
    },
  );

  it.each([PaymentStatus.PENDING, PaymentStatus.FAILED])(
    'allows it whether the payment is %s',
    (paymentStatus) => {
      expect(payOnDeliveryRefusal(facts({ paymentStatus }), NOW)).toBeNull();
    },
  );

  it.each([OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING])(
    'allows a %s order',
    (status) => {
      expect(payOnDeliveryRefusal(facts({ status }), NOW)).toBeNull();
    },
  );

  it.each([PaymentMethod.ON_DELIVERY, PaymentMethod.BANK_TRANSFER])(
    'refuses a %s order: NOT_ONLINE',
    (paymentMethod) => {
      expect(payOnDeliveryRefusal(facts({ paymentMethod }), NOW)).toBe('NOT_ONLINE');
    },
  );

  it('refuses an order with money on it: ALREADY_PAID', () => {
    expect(
      payOnDeliveryRefusal(facts({ paidKop: 1, paymentStatus: PaymentStatus.PARTIALLY_PAID }), NOW),
    ).toBe('ALREADY_PAID');
  });

  it.each([PaymentStatus.PAID, PaymentStatus.PARTIALLY_REFUNDED, PaymentStatus.REFUNDED])(
    'refuses a %s label even with no ledger money: ALREADY_PAID',
    (paymentStatus) => {
      expect(payOnDeliveryRefusal(facts({ paymentStatus }), NOW)).toBe('ALREADY_PAID');
    },
  );

  it('refuses at the deadline itself: DEADLINE_PASSED', () => {
    expect(payOnDeliveryRefusal(facts({ reservationExpiresAt: NOW }), NOW)).toBe('DEADLINE_PASSED');
  });

  it('refuses an order with no deadline (the hold was released): DEADLINE_PASSED', () => {
    expect(payOnDeliveryRefusal(facts({ reservationExpiresAt: null }), NOW)).toBe(
      'DEADLINE_PASSED',
    );
  });

  it('refuses an order whose stock was already given back: DEADLINE_PASSED', () => {
    expect(payOnDeliveryRefusal(facts({ restockedAt: new Date(NOW.getTime() - 1) }), NOW)).toBe(
      'DEADLINE_PASSED',
    );
  });

  it.each([
    OrderStatus.CANCELLED,
    OrderStatus.SHIPPED,
    OrderStatus.DELIVERED,
    OrderStatus.REFUNDED,
  ])('refuses a %s order: DEADLINE_PASSED', (status) => {
    expect(payOnDeliveryRefusal(facts({ status }), NOW)).toBe('DEADLINE_PASSED');
  });

  it('asks the delivery × payment matrix (every delivery admits ON_DELIVERY today)', () => {
    for (const deliveryMethod of Object.values(DeliveryMethod)) {
      expect(payOnDeliveryRefusal(facts({ deliveryMethod }), NOW)).toBeNull();
    }
  });
});
