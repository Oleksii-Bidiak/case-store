import { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';
import type { PinoLogger } from 'nestjs-pino';
import { MailService } from './mail.service';
import type { OrderEntity } from '../order/entities';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

const createTransportMock = createTransport as jest.MockedFunction<typeof createTransport>;

// ─── Fixtures ────────────────────────────────────────────────────────────────

const order = {
  id: 'order-uuid-1234-abcd',
  createdAt: new Date('2026-06-11T12:00:00.000Z'),
  items: [
    {
      productName: 'iPhone 15 Pro Case',
      variantName: 'Black',
      quantity: 2,
      price: '29.99',
      lineTotal: '59.98',
    },
  ],
  subtotal: '59.98',
  discount: '0.00',
  shippingCost: '0.00',
  tax: '0.00',
  total: '59.98',
  shippingAddress: null,
} as unknown as OrderEntity;

/** ConfigService stub backed by a plain key→value map. */
function makeConfig(values: Record<string, unknown>): ConfigService {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

/** No-op PinoLogger stub. */
function makeLogger(): PinoLogger {
  return {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
    setContext: jest.fn(),
  } as unknown as PinoLogger;
}

const enabledConfig = (): Record<string, unknown> => ({
  MAIL_ENABLED: 'true',
  MAIL_FROM: 'CaseStore <no-reply@example.com>',
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: 587,
  SMTP_SECURE: 'false',
  SMTP_USER: 'user',
  SMTP_PASS: 'pass',
});

describe('MailService', () => {
  let sendMail: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    sendMail = jest.fn().mockResolvedValue({ messageId: 'abc' });
    createTransportMock.mockReturnValue({ sendMail } as never);
  });

  describe('when MAIL_ENABLED is "true"', () => {
    it('creates a transport and sends a message with the correct to/subject/html', async () => {
      const service = new MailService(makeConfig(enabledConfig()), makeLogger());

      await service.sendOrderConfirmation({
        to: 'customer@example.com',
        order,
        customerName: 'Olena',
      });

      expect(createTransportMock).toHaveBeenCalledTimes(1);
      expect(sendMail).toHaveBeenCalledTimes(1);

      const message = sendMail.mock.calls[0][0];
      expect(message.to).toBe('customer@example.com');
      expect(message.from).toBe('CaseStore <no-reply@example.com>');
      expect(message.subject).toContain('ORDER-UU'); // first 8 chars, uppercased
      expect(typeof message.html).toBe('string');
      expect(message.html.length).toBeGreaterThan(0);
      expect(message.html).toContain('iPhone 15 Pro Case');
      // Money is Intl-formatted like the storefront (TASK-801).
      expect(message.text).toContain('59,98 ₴');
    });

    it('passes SMTP auth credentials to the transport', async () => {
      const service = new MailService(makeConfig(enabledConfig()), makeLogger());

      await service.sendOrderConfirmation({ to: 'c@example.com', order });

      expect(createTransportMock).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'smtp.example.com',
          port: 587,
          secure: false,
          auth: { user: 'user', pass: 'pass' },
        }),
      );
    });

    // TASK-2523: nodemailer's own defaults (120 s / 30 s / 600 s) let a hung
    // SMTP server pin the outbox worker. The socket has its own, longer bound:
    // a timeout after DATA is ambiguous and the outbox retry would send twice.
    it('bounds connection and greeting with SMTP_TIMEOUT_MS, the socket with SMTP_SOCKET_TIMEOUT_MS', async () => {
      const config = makeConfig({
        ...enabledConfig(),
        SMTP_TIMEOUT_MS: 2500,
        SMTP_SOCKET_TIMEOUT_MS: 45000,
      });
      const service = new MailService(config, makeLogger());

      await service.sendOrderConfirmation({ to: 'c@example.com', order });

      expect(createTransportMock).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionTimeout: 2500,
          greetingTimeout: 2500,
          socketTimeout: 45000,
        }),
      );
    });

    it('defaults connection/greeting to 10000 ms and the socket to 60000 ms when unset', async () => {
      const service = new MailService(makeConfig(enabledConfig()), makeLogger());

      await service.sendOrderConfirmation({ to: 'c@example.com', order });

      expect(createTransportMock).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionTimeout: 10000,
          greetingTimeout: 10000,
          socketTimeout: 60000,
        }),
      );
    });

    it('does not throw when sending succeeds', async () => {
      const service = new MailService(makeConfig(enabledConfig()), makeLogger());

      await expect(
        service.sendOrderConfirmation({ to: 'c@example.com', order }),
      ).resolves.toBeUndefined();
    });
  });

  describe('when MAIL_ENABLED is not "true"', () => {
    it('does not create a transport or send anything', async () => {
      const service = new MailService(makeConfig({ MAIL_ENABLED: 'false' }), makeLogger());

      await service.sendOrderConfirmation({ to: 'c@example.com', order });

      expect(createTransportMock).not.toHaveBeenCalled();
      expect(sendMail).not.toHaveBeenCalled();
    });

    it('resolves without throwing (no-op)', async () => {
      const service = new MailService(makeConfig({}), makeLogger());

      await expect(
        service.sendOrderConfirmation({ to: 'c@example.com', order }),
      ).resolves.toBeUndefined();
      expect(sendMail).not.toHaveBeenCalled();
    });

    it('logs the skip at info level (visible at default LOG_LEVEL), not debug', async () => {
      const logger = makeLogger();
      const service = new MailService(makeConfig({ MAIL_ENABLED: 'false' }), logger);

      await service.sendOrderConfirmation({ to: 'c@example.com', order });

      expect(logger.info).toHaveBeenCalledTimes(1);
      expect(logger.info).toHaveBeenCalledWith(
        'Mail disabled — skipping order confirmation to c@example.com',
      );
      expect(logger.debug).not.toHaveBeenCalled();
    });
  });

  // TASK-647: the letter names the delivery method from the order column.
  describe('toOrderConfirmationPayload', () => {
    it('carries the order-level delivery method into the outbox payload', () => {
      const payload = MailService.toOrderConfirmationPayload({
        to: 'c@example.com',
        order: { ...order, deliveryMethod: 'PICKUP' } as OrderEntity,
      });

      expect(payload.order.deliveryMethod).toBe('PICKUP');
    });

    // TASK-2054: a Nova Poshta letter says what is paid at the branch — the
    // order and the delivery (cash on delivery) or the delivery alone.
    it('carries the payment method into the outbox payload', () => {
      const payload = MailService.toOrderConfirmationPayload({
        to: 'c@example.com',
        order: { ...order, paymentMethod: 'ON_DELIVERY' } as OrderEntity,
      });

      expect(payload.order.paymentMethod).toBe('ON_DELIVERY');
    });
  });
});

/**
 * TASK-2647: the letters are sent from `no-reply@…`, a subdomain without MX, so a
 * reply to them is lost. `MAIL_REPLY_TO` routes replies to a real mailbox; without
 * it no header is set and no letter asks the buyer to reply.
 */
describe('MailService — Reply-To (TASK-2647)', () => {
  const REPLY_TO = 'orders@client.example';
  const REPLY_PHRASE = 'відповідь на цей лист';
  let sendMail: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    sendMail = jest.fn().mockResolvedValue({ messageId: 'abc' });
    createTransportMock.mockReturnValue({ sendMail } as never);
  });

  const service = (extra: Record<string, unknown> = {}): MailService =>
    new MailService(makeConfig({ ...enabledConfig(), ...extra }), makeLogger());

  /** Every sender with the smallest payload it renders; the flag marks the four that ask for a reply. */
  const senders: Array<[string, boolean, (s: MailService) => Promise<void>]> = [
    ['order confirmation', true, (s) => s.sendOrderConfirmation({ to: 'c@example.com', order })],
    [
      'order shipped',
      true,
      (s) =>
        s.sendOrderShippedPayload({
          to: 'c@example.com',
          order: { id: 'order-1', trackingNumber: '20450000000001' },
        }),
    ],
    [
      'order ready for pickup',
      true,
      (s) =>
        s.sendOrderShippedPayload({
          to: 'c@example.com',
          order: { id: 'order-1', deliveryMethod: 'PICKUP' },
        }),
    ],
    [
      'payment expired',
      true,
      (s) =>
        s.sendOrderPaymentExpiredPayload({
          to: 'c@example.com',
          order: { id: 'order-1', items: [{ name: 'Case', quantity: 1 }] },
        }),
    ],
    [
      'order replaced',
      true,
      (s) =>
        s.sendOrderReplacedPayload({
          to: 'c@example.com',
          oldOrderId: 'old-1',
          newOrderId: 'new-1',
        }),
    ],
    [
      'password reset',
      false,
      (s) =>
        s.sendPasswordResetPayload({
          to: 'c@example.com',
          resetUrl: 'https://x.test/r',
          expiresInHuman: '1 годину',
        }),
    ],
    [
      'account locked',
      false,
      (s) =>
        s.sendAccountLockedPayload({ to: 'c@example.com', supportUrl: 'https://x.test/contact' }),
    ],
    [
      'email verification',
      false,
      (s) =>
        s.sendEmailVerificationPayload({
          to: 'c@example.com',
          verifyUrl: 'https://x.test/v',
          expiresInHuman: '24 години',
        }),
    ],
    [
      'account setup',
      false,
      (s) =>
        s.sendAccountSetupPayload({
          to: 'c@example.com',
          setupUrl: 'https://x.test/s',
          expiresInHuman: '24 години',
        }),
    ],
    [
      'email change confirm',
      false,
      (s) =>
        s.sendEmailChangeConfirmPayload({
          to: 'c@example.com',
          confirmUrl: 'https://x.test/c',
          expiresInHuman: '24 години',
        }),
    ],
    [
      'email change notice',
      false,
      (s) =>
        s.sendEmailChangeNoticePayload({
          to: 'c@example.com',
          newEmail: 'n@example.com',
          revertUrl: 'https://x.test/rv',
          revertExpiresInHuman: '7 днів',
        }),
    ],
  ];

  it.each(senders)('%s: sets Reply-To when MAIL_REPLY_TO is set', async (_name, _asks, send) => {
    await send(service({ MAIL_REPLY_TO: REPLY_TO }));

    expect(sendMail.mock.calls[0][0].replyTo).toBe(REPLY_TO);
  });

  it.each(senders)('%s: trims MAIL_REPLY_TO', async (_name, _asks, send) => {
    await send(service({ MAIL_REPLY_TO: `  ${REPLY_TO}  ` }));

    expect(sendMail.mock.calls[0][0].replyTo).toBe(REPLY_TO);
  });

  it.each([
    ['unset', undefined],
    ['empty (compose passes "")', ''],
    ['blank', '   '],
  ])('sets no Reply-To at all when MAIL_REPLY_TO is %s', async (_label, value) => {
    for (const [, , send] of senders) await send(service({ MAIL_REPLY_TO: value }));

    expect(sendMail).toHaveBeenCalledTimes(senders.length);
    for (const [message] of sendMail.mock.calls) expect(message).not.toHaveProperty('replyTo');
  });

  it.each(senders.filter(([, asks]) => asks))(
    '%s: asks the buyer to reply only when replies have somewhere to go',
    async (_name, _asks, send) => {
      await send(service({ MAIL_REPLY_TO: REPLY_TO }));
      await send(service());

      const [withReplyTo, without] = sendMail.mock.calls.map(([message]) => message);
      expect(withReplyTo.html).toContain(REPLY_PHRASE);
      expect(withReplyTo.text).toContain(REPLY_PHRASE);
      expect(without.html).not.toContain(REPLY_PHRASE);
      expect(without.text).not.toContain(REPLY_PHRASE);
    },
  );

  // TASK-2649 A1: the header carries the display name of MAIL_FROM.
  it.each(senders)('%s: opens with the shop name from MAIL_FROM', async (_name, _asks, send) => {
    await send(service());

    const [message] = sendMail.mock.calls[0];
    expect(message.html).toContain('>CaseStore</p>');
    expect(message.text.startsWith('CaseStore\n\n')).toBe(true);
  });
});
