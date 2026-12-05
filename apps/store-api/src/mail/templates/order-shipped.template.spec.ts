import {
  buildOrderShippedEmail,
  novaPoshtaTrackingUrl,
  type OrderShippedParams,
} from './order-shipped.template';

const WAYBILL = '20450000000001';

const baseParams = (overrides: Partial<OrderShippedParams['order']> = {}): OrderShippedParams => ({
  customerName: 'Олена',
  order: {
    id: '550e8400-e29b-41d4-a716-446655440000',
    number: 10045,
    trackingNumber: WAYBILL,
    ...overrides,
  },
  orderStatusUrl: 'https://shop.test/orders/status',
});

/**
 * TASK-1987: NP's public page no longer fills in the query-parameter form; the number
 * has to be the path segment, digits only.
 */
describe('novaPoshtaTrackingUrl', () => {
  it('puts the waybill in the path', () => {
    expect(novaPoshtaTrackingUrl(WAYBILL)).toBe('https://novaposhta.ua/tracking/20450000000001');
  });

  it('keeps digits only, so an operator-typed number cannot leave the path', () => {
    expect(novaPoshtaTrackingUrl(' 2045 0000/../0000 01?x#y ')).toBe(
      'https://novaposhta.ua/tracking/20450000000001',
    );
  });

  it.each([['ТТН уточнюється'], ['<x>&"'], ['']])('gives no link for %p', (raw) => {
    expect(novaPoshtaTrackingUrl(raw)).toBeNull();
  });
});

describe('buildOrderShippedEmail', () => {
  it('names the order in the subject', () => {
    expect(buildOrderShippedEmail(baseParams()).subject).toBe('Замовлення #10045 відправлено');
  });

  it('falls back to the 8-character number for a row queued before TASK-2051', () => {
    const { subject, html, text } = buildOrderShippedEmail(baseParams({ number: undefined }));

    expect(subject).toBe('Замовлення #550E8400 відправлено');
    expect(html).toContain('#550E8400');
    expect(text).toContain('#550E8400');
  });

  // TASK-2649 E1: «відправлено Олена!» read as «sent to Olena».
  it('sets the buyer name off with a comma', () => {
    const { html, text } = buildOrderShippedEmail(baseParams());

    expect(html).toContain('Ваше замовлення відправлено, Олена!');
    expect(text.split('\n')[0]).toBe('Ваше замовлення відправлено, Олена!');
  });

  it('links the waybill to NP tracking in both the HTML and the text part', () => {
    const { html, text } = buildOrderShippedEmail(baseParams());

    expect(html).toContain('<strong>20450000000001</strong>');
    expect(html).toContain('href="https://novaposhta.ua/tracking/20450000000001"');
    expect(text).toContain('ТТН: 20450000000001');
    expect(text).toContain('Відстежити: https://novaposhta.ua/tracking/20450000000001');
  });

  it('normalises a pasted waybill to digits in the link but shows it as typed', () => {
    const { html, text } = buildOrderShippedEmail(
      baseParams({ trackingNumber: '2045 0000 0000 01' }),
    );

    expect(html).toContain('<strong>2045 0000 0000 01</strong>');
    expect(html).toContain('href="https://novaposhta.ua/tracking/20450000000001"');
    expect(text).toContain('Відстежити: https://novaposhta.ua/tracking/20450000000001');
  });

  it('shows a digit-less waybill but offers no tracking link for it', () => {
    const { html, text } = buildOrderShippedEmail(
      baseParams({ trackingNumber: 'ТТН уточнюється' }),
    );

    expect(html).toContain('<strong>ТТН уточнюється</strong>');
    expect(text).toContain('ТТН: ТТН уточнюється');
    for (const body of [html, text]) {
      expect(body).not.toContain('novaposhta.ua');
      expect(body).not.toContain('Відстежити');
    }
  });

  it('has no waybill block at all before the number is entered', () => {
    const { html, text } = buildOrderShippedEmail(baseParams({ trackingNumber: null }));

    for (const body of [html, text]) {
      expect(body).not.toContain('ТТН');
      expect(body).not.toContain('novaposhta.ua');
    }
    expect(text).toContain('Переглянути замовлення: https://shop.test/orders/status');
  });

  it('never builds the retired query-parameter link', () => {
    const { html, text } = buildOrderShippedEmail(baseParams());

    expect(html).not.toContain('novaposhta.ua/tracking/?');
    expect(text).not.toContain('novaposhta.ua/tracking/?');
  });

  it.each([['NOVA_POSHTA'], ['COURIER'], [null], [undefined]])(
    'keeps the parcel letter for delivery method %p',
    (deliveryMethod) => {
      const { subject, html } = buildOrderShippedEmail(baseParams({ deliveryMethod }));

      expect(subject).toBe('Замовлення #10045 відправлено');
      expect(html).toContain('Ваше замовлення відправлено');
    },
  );
});

/**
 * TASK-1883: a PICKUP order travels nowhere — the SHIPPED event means it is ready at
 * the point, and a letter saying «передано перевізнику» sends the buyer looking for a
 * parcel that does not exist.
 */
describe('buildOrderShippedEmail — pickup', () => {
  const pickup = () =>
    buildOrderShippedEmail(baseParams({ deliveryMethod: 'PICKUP', trackingNumber: WAYBILL }));

  it('says «готове до видачі» in the subject and the heading', () => {
    const { subject, html, text } = pickup();

    expect(subject).toBe('Замовлення #10045 готове до видачі');
    // TASK-2649 E1: the comma — without it the line read as «handed over to Olena».
    expect(html).toContain('Ваше замовлення готове до видачі, Олена!');
    expect(text.split('\n')[0]).toBe('Ваше замовлення готове до видачі, Олена!');
  });

  it('asks the buyer to bring the order number', () => {
    const { html, text } = pickup();

    expect(html).toContain('Візьміть із собою номер замовлення.');
    expect(text).toContain('Візьміть із собою номер замовлення.');
  });

  it('carries no waybill and no tracking link, even if one was typed in', () => {
    for (const body of [pickup().html, pickup().text]) {
      expect(body).not.toContain('ТТН');
      expect(body).not.toContain('novaposhta.ua');
      expect(body).not.toContain('Відстежити');
      expect(body).not.toContain('перевізнику');
      expect(body).not.toContain('відправлено');
    }
  });

  it('keeps the link to the order page', () => {
    const { html, text } = pickup();

    expect(html).toContain('href="https://shop.test/orders/status"');
    expect(text).toContain('Переглянути замовлення: https://shop.test/orders/status');
  });

  it('escapes the customer name in the HTML part', () => {
    const { html } = buildOrderShippedEmail({
      ...baseParams({ deliveryMethod: 'PICKUP' }),
      customerName: '<b>x</b>',
    });

    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).not.toContain('<b>x</b>');
  });
});
