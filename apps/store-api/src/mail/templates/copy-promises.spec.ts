import { buildEmailVerificationEmail } from './email-verification.template';
import { buildOrderConfirmationEmail } from './order-confirmation.template';
import { buildOrderPaymentExpiredEmail } from './order-payment-expired.template';
import { buildOrderReplacedEmail } from './order-replaced.template';

/**
 * TASK-2649: the first review of the letters found copy that promised what the
 * code does not do. Each case names the behaviour the corrected sentence rests on.
 */
const ID = '550e8400-e29b-41d4-a716-446655440000';

describe('letters promise only what the shop does (TASK-2649)', () => {
  // The copy credits the old payment to the new order (true, OFFSET_*), but the
  // excess is not refunded automatically — it stays on the old order as
  // «Винні покупцю» until a person refunds it.
  it('order replaced: a person gets in touch about the excess', () => {
    const { html, text } = buildOrderReplacedEmail({ oldOrderId: ID, newOrderId: ID });

    for (const body of [html, text]) {
      expect(body).toContain('оплату зараховано в нове');
      expect(body).toContain('звʼяжемося з вами й повернемо різницю');
    }
  });

  // Nobody calls: the buyer gets the «готове до видачі» letter (and Telegram).
  it('order confirmation, pickup: says we will write, not call', () => {
    const { html, text } = buildOrderConfirmationEmail({
      order: {
        id: ID,
        createdAt: new Date('2026-11-30T10:00:00Z'),
        items: [],
        subtotal: '0',
        discount: '0',
        shippingCost: '0',
        tax: '0',
        total: '0',
        deliveryMethod: 'PICKUP',
        shippingAddress: {
          firstName: 'Олег',
          lastName: 'Коваленко',
          address1: 'вул. Хрещатик, 22',
          city: 'Київ',
          deliveryMethod: 'PICKUP',
        },
      },
    });

    for (const body of [html, text]) {
      expect(body).toContain('Напишемо, коли замовлення буде готове до видачі.');
      expect(body).not.toContain('Зателефонуємо');
    }
  });

  // Neither order mail nor password reset is gated on a verified address.
  it('email verification: gives no false reason to confirm', () => {
    const { html, text } = buildEmailVerificationEmail({
      to: 'a@x.test',
      verifyUrl: 'https://x.test/v',
      expiresInHuman: '24 години',
    });

    for (const body of [html, text]) {
      expect(body).toContain('Підтвердьте, будь ласка, що ця адреса ваша');
      expect(body).not.toContain('статуси замовлень');
    }
  });

  // The button leads to the catalog; the cart is not restored.
  it('payment expired: the button is named for where it goes', () => {
    const { html, text } = buildOrderPaymentExpiredEmail({
      order: { id: ID, items: [] },
      reorderUrl: 'https://x.test/catalog',
    });

    expect(html).toContain('>До каталогу</a>');
    expect(text).toContain('До каталогу: https://x.test/catalog');
    for (const body of [html, text]) expect(body).not.toContain('Оформити знову');
  });
});
