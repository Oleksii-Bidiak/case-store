import { buildOrderConfirmationEmail, type MailTemplate } from './order-confirmation.template';
import { buildOrderPaymentExpiredEmail } from './order-payment-expired.template';
import { buildOrderReplacedEmail } from './order-replaced.template';
import { buildOrderShippedEmail } from './order-shipped.template';
import type { MailRenderOptions } from './mail-render-options';

/**
 * TASK-2647: four letters ask the buyer to «просто дайте відповідь на цей лист».
 * That sentence is only true when the message carries a Reply-To to a real mailbox,
 * so the builders render it only when told replies have somewhere to go — and the
 * default is to stay silent rather than promise a reply nobody reads.
 */
const PHRASE = 'відповідь на цей лист';
const ID = '550e8400-e29b-41d4-a716-446655440000';

const builders: Array<[string, (options?: MailRenderOptions) => MailTemplate]> = [
  [
    'order confirmation',
    (options) =>
      buildOrderConfirmationEmail(
        {
          order: {
            id: ID,
            createdAt: new Date('2026-11-30T10:00:00Z'),
            items: [{ productName: 'Case', quantity: 1, price: '10.00', lineTotal: '10.00' }],
            subtotal: '10.00',
            discount: '0.00',
            shippingCost: '0.00',
            tax: '0.00',
            total: '10.00',
            shippingAddress: null,
          },
        },
        options,
      ),
  ],
  [
    'order shipped',
    (options) =>
      buildOrderShippedEmail({ order: { id: ID, trackingNumber: '20450000000001' } }, options),
  ],
  [
    'order ready for pickup',
    (options) => buildOrderShippedEmail({ order: { id: ID, deliveryMethod: 'PICKUP' } }, options),
  ],
  [
    'payment expired',
    (options) =>
      buildOrderPaymentExpiredEmail(
        { order: { id: ID, items: [{ name: 'Case', quantity: 1 }] } },
        options,
      ),
  ],
  [
    'order replaced',
    (options) => buildOrderReplacedEmail({ oldOrderId: ID, newOrderId: ID }, options),
  ],
];

describe.each(builders)('%s — the «reply to this letter» sentence (TASK-2647)', (_name, build) => {
  it('is in the HTML and the text when replies have somewhere to go', () => {
    const { html, text } = build({ canReply: true });

    expect(html).toContain(PHRASE);
    expect(text).toContain(PHRASE);
  });

  it('is in neither part when they do not', () => {
    const { html, text } = build({ canReply: false });

    expect(html).not.toContain(PHRASE);
    expect(text).not.toContain(PHRASE);
  });

  it('is left out by default', () => {
    const { html, text } = build();

    expect(html).not.toContain(PHRASE);
    expect(text).not.toContain(PHRASE);
  });
});
