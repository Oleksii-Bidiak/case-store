import { ConfigService } from '@nestjs/config';
import type { PinoLogger } from 'nestjs-pino';
import { NotificationChannel, NotificationOutbox, NotificationOutboxStatus } from '@prisma/client';
import { NotificationOutboxService } from './notification-outbox.service';
import { NotificationOutboxRepository } from './notification-outbox.repository';
import { MailService } from '../mail/mail.service';
import { EmailAdapter } from './channels/email.adapter';
import type { Clock } from './notification-outbox.clock';
import {
  ACCOUNT_LOCKED_MAIL_TYPE,
  ORDER_CONFIRMATION_MAIL_TYPE,
  PASSWORD_RESET_MAIL_TYPE,
} from './notification-outbox.types';
import type { OrderConfirmationMailPayload } from '../mail/templates/order-confirmation.template';
import type { PasswordResetMailPayload } from '../mail/templates/password-reset.template';
import type { AccountLockedMailPayload } from '../mail/templates/account-locked.template';

// ─── Fixtures ──────────────────────────────────────────────────────────────────

const NOW = new Date('2026-06-30T12:00:00.000Z');
const BASE_MS = 1000; // 1s base backoff (test-only — keeps the math readable)
const MAX_MS = 10_000; // 10s cap

const samplePayload: OrderConfirmationMailPayload = {
  to: 'buyer@example.com',
  customerName: 'Olena',
  order: {
    id: 'order-uuid-1234',
    createdAt: '2026-06-30T11:00:00.000Z',
    items: [{ productName: 'Case', quantity: 1, price: '10.00', lineTotal: '10.00' }],
    subtotal: '10.00',
    discount: '0.00',
    shippingCost: '0.00',
    tax: '0.00',
    total: '10.00',
    shippingAddress: null,
  },
};

const makeRow = (overrides: Partial<NotificationOutbox> = {}): NotificationOutbox =>
  ({
    id: 'outbox-1',
    type: ORDER_CONFIRMATION_MAIL_TYPE,
    recipientAddress: 'buyer@example.com',
    payload: samplePayload as unknown as NotificationOutbox['payload'],
    status: NotificationOutboxStatus.PENDING,
    attempts: 0,
    maxAttempts: 5,
    lastError: null,
    nextAttemptAt: NOW,
    createdAt: NOW,
    sentAt: null,
    ...overrides,
  }) as NotificationOutbox;

// ─── Mocks ───────────────────────────────────────────────────────────────────

const repositoryMock = {
  enqueue: jest.fn(),
  claimDue: jest.fn(),
  markSent: jest.fn(),
  markRetry: jest.fn(),
  markFailed: jest.fn(),
  hasRecentByTypeAndRecipient: jest.fn(),
};

/**
 * The due rows, as `claimDue` serves them: one channel per call. A fixture
 * without a `channel` is an email — the column default these rows predate.
 */
function givenDue(rows: NotificationOutbox[]): void {
  repositoryMock.claimDue.mockImplementation(
    (_now: Date, _limit: number, channel: NotificationChannel) =>
      Promise.resolve(rows.filter((row) => (row.channel ?? NotificationChannel.EMAIL) === channel)),
  );
}

const mailServiceMock = {
  isEnabled: jest.fn(),
  sendOrderConfirmationPayload: jest.fn(),
  sendPasswordResetPayload: jest.fn(),
  sendAccountLockedPayload: jest.fn(),
  sendEmailChangeConfirmPayload: jest.fn(),
  sendEmailChangeNoticePayload: jest.fn(),
  // TASK-352 (b): «оплату не отримано».
  sendOrderPaymentExpiredPayload: jest.fn(),
};

const loggerMock = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  setContext: jest.fn(),
};

const clock: Clock = { now: () => NOW };

function makeConfig(nodeEnv = 'test'): ConfigService {
  return {
    get: jest.fn((key: string, def?: unknown) => {
      const values: Record<string, unknown> = {
        MAIL_OUTBOX_BACKOFF_BASE_MS: BASE_MS,
        MAIL_OUTBOX_BACKOFF_MAX_MS: MAX_MS,
        MAIL_OUTBOX_BATCH_SIZE: 25,
        NODE_ENV: nodeEnv,
      };
      return key in values ? values[key] : def;
    }),
  } as unknown as ConfigService;
}

function buildService(nodeEnv = 'test'): NotificationOutboxService {
  return new NotificationOutboxService(
    repositoryMock as unknown as NotificationOutboxRepository,
    [new EmailAdapter(mailServiceMock as unknown as MailService)],
    makeConfig(nodeEnv),
    loggerMock as unknown as PinoLogger,
    clock,
  );
}

describe('NotificationOutboxService', () => {
  let service: NotificationOutboxService;

  beforeEach(() => {
    jest.clearAllMocks();
    mailServiceMock.isEnabled.mockReturnValue(true);
    givenDue([]);
    repositoryMock.markSent.mockResolvedValue(undefined);
    repositoryMock.markRetry.mockResolvedValue(undefined);
    repositoryMock.markFailed.mockResolvedValue(undefined);
    service = buildService();
  });

  // ─── enqueueOrderConfirmation ─────────────────────────────────────────────────

  describe('enqueueOrderConfirmation', () => {
    it('serializes the params into an order-confirmation row and forwards the tx', async () => {
      const tx = { notificationOutbox: {} } as never;
      const order = {
        id: 'order-uuid-1234',
        createdAt: new Date('2026-06-30T11:00:00.000Z'),
        items: [{ productName: 'Case', quantity: 1, price: '10.00', lineTotal: '10.00' }],
        subtotal: '10.00',
        discount: '0.00',
        shippingCost: '0.00',
        tax: '0.00',
        total: '10.00',
        shippingAddress: null,
      };

      await service.enqueueOrderConfirmation(
        { to: 'buyer@example.com', order: order as never, customerName: 'Olena' },
        tx,
      );

      expect(repositoryMock.enqueue).toHaveBeenCalledTimes(1);
      const [params, passedTx] = repositoryMock.enqueue.mock.calls[0];
      expect(params.type).toBe(ORDER_CONFIRMATION_MAIL_TYPE);
      expect(params.recipientAddress).toBe('buyer@example.com');
      expect(params.payload).toMatchObject({ to: 'buyer@example.com', customerName: 'Olena' });
      // createdAt is serialized to an ISO string in the stored payload.
      expect(params.payload.order.createdAt).toBe('2026-06-30T11:00:00.000Z');
      expect(passedTx).toBe(tx);
    });
  });

  // ─── enqueuePasswordReset ─────────────────────────────────────────────────────

  describe('enqueuePasswordReset', () => {
    it('writes a password-reset row with the type and recipient from the payload', async () => {
      const payload: PasswordResetMailPayload = {
        to: 'user@example.com',
        resetUrl: 'http://localhost:3000/reset-password?token=abc',
        expiresInHuman: '1 годину',
      };

      await service.enqueuePasswordReset(payload);

      expect(repositoryMock.enqueue).toHaveBeenCalledTimes(1);
      const [params] = repositoryMock.enqueue.mock.calls[0];
      expect(params.type).toBe(PASSWORD_RESET_MAIL_TYPE);
      expect(params.recipientAddress).toBe('user@example.com');
      expect(params.payload).toMatchObject(payload);
    });
  });

  // ─── account-locked notice (TASK-287) ────────────────────────────────────────

  describe('enqueueAccountLockedNotice', () => {
    it('writes an account-locked row with the type and recipient from the payload', async () => {
      const payload: AccountLockedMailPayload = {
        to: 'banned@example.com',
        supportUrl: 'http://localhost:3000/contact',
      };

      await service.enqueueAccountLockedNotice(payload);

      expect(repositoryMock.enqueue).toHaveBeenCalledTimes(1);
      const [params] = repositoryMock.enqueue.mock.calls[0];
      expect(params.type).toBe(ACCOUNT_LOCKED_MAIL_TYPE);
      expect(params.recipientAddress).toBe('banned@example.com');
      expect(params.payload).toMatchObject(payload);
    });
  });

  describe('hasRecentAccountLockedNotice', () => {
    it('asks the repository for a row of this type for this recipient since the window start', async () => {
      const since = new Date('2026-07-10T12:00:00.000Z');
      repositoryMock.hasRecentByTypeAndRecipient.mockResolvedValue(true);

      await expect(service.hasRecentAccountLockedNotice('banned@example.com', since)).resolves.toBe(
        true,
      );

      expect(repositoryMock.hasRecentByTypeAndRecipient).toHaveBeenCalledWith(
        ACCOUNT_LOCKED_MAIL_TYPE,
        'banned@example.com',
        since,
      );
    });
  });

  describe('dispatchDue — account-locked delivery', () => {
    it('routes an account-locked row to sendAccountLockedPayload', async () => {
      const payload: AccountLockedMailPayload = {
        to: 'banned@example.com',
        supportUrl: 'http://localhost:3000/contact',
      };
      givenDue([
        makeRow({
          id: 'al-1',
          type: ACCOUNT_LOCKED_MAIL_TYPE,
          payload: payload as unknown as NotificationOutbox['payload'],
        }),
      ]);
      mailServiceMock.sendAccountLockedPayload.mockResolvedValue(undefined);

      const result = await service.dispatchDue();

      expect(mailServiceMock.sendAccountLockedPayload).toHaveBeenCalledWith(payload);
      expect(repositoryMock.markSent).toHaveBeenCalledWith('al-1', NOW);
      expect(result).toEqual({ sent: 1, retried: 0, failed: 0 });
    });
  });

  // ─── TASK-396: address-change letters ─────────────────────────────────────────

  describe('address-change letters (TASK-396)', () => {
    it('enqueues the confirm letter to the NEW address and the notice to the OLD one', async () => {
      await service.enqueueEmailChangeConfirm({
        to: 'new@example.com',
        confirmUrl: 'http://localhost:3000/confirm-email-change?token=a',
        expiresInHuman: '24 години',
      });
      await service.enqueueEmailChangeNotice({
        to: 'old@example.com',
        newEmail: 'new@example.com',
        revertUrl: 'http://localhost:3000/revert-email-change?token=b',
        revertExpiresInHuman: '7 днів',
      });

      expect(repositoryMock.enqueue).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          type: 'email-change-confirm',
          recipientAddress: 'new@example.com',
        }),
        undefined,
      );
      expect(repositoryMock.enqueue).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          type: 'email-change-notice',
          recipientAddress: 'old@example.com',
        }),
        undefined,
      );
    });

    it.each([
      ['email-change-confirm', 'sendEmailChangeConfirmPayload'],
      ['email-change-notice', 'sendEmailChangeNoticePayload'],
    ] as const)('routes a %s row to %s', async (type, sender) => {
      const payload = { to: 'x@example.com' };
      givenDue([
        makeRow({ id: 'ec-1', type, payload: payload as unknown as NotificationOutbox['payload'] }),
      ]);
      mailServiceMock[sender].mockResolvedValue(undefined);

      const result = await service.dispatchDue();

      expect(mailServiceMock[sender]).toHaveBeenCalledWith(payload);
      expect(result).toEqual({ sent: 1, retried: 0, failed: 0 });
    });
  });

  // ─── TASK-2010: «Задайте пароль» ──────────────────────────────────────────────

  describe('account-setup letter (TASK-2010)', () => {
    it('enqueues the letter to the address being set up, inside the caller tx', async () => {
      const tx = { marker: 'tx' } as never;
      const payload = {
        to: 'new@example.com',
        setupUrl: 'http://localhost:3000/account-setup?token=a',
        expiresInHuman: '24 години',
      };

      await service.enqueueAccountSetup(payload, tx);

      expect(repositoryMock.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'account-setup',
          recipientAddress: 'new@example.com',
          payload,
        }),
        tx,
      );
    });
  });

  // ─── «оплату не отримано» (TASK-352 (b)) ──────────────────────────────────────

  describe('order-payment-expired letter (TASK-352)', () => {
    const payload = {
      to: 'buyer@example.com',
      order: { id: 'order-1', items: [{ name: 'Скло', quantity: 1 }] },
      reorderUrl: 'https://shop.test/catalog',
    };

    it('enqueues an order-payment-expired row to the buyer', async () => {
      await service.enqueueOrderPaymentExpired(payload);

      expect(repositoryMock.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'order-payment-expired',
          recipientAddress: 'buyer@example.com',
          payload,
        }),
        undefined,
      );
    });

    it('routes an order-payment-expired row to sendOrderPaymentExpiredPayload', async () => {
      givenDue([
        makeRow({
          id: 'pe-1',
          type: 'order-payment-expired',
          payload: payload as unknown as NotificationOutbox['payload'],
        }),
      ]);
      mailServiceMock.sendOrderPaymentExpiredPayload.mockResolvedValue(undefined);

      const result = await service.dispatchDue();

      expect(mailServiceMock.sendOrderPaymentExpiredPayload).toHaveBeenCalledWith(payload);
      expect(result).toEqual({ sent: 1, retried: 0, failed: 0 });
    });
  });

  // ─── «Замовлення #старе замінено на #нове» (TASK-2048) ───────────────────────

  describe('order-replaced letter (TASK-2048)', () => {
    const payload = {
      to: 'buyer@example.com',
      oldOrderId: 'order-old',
      newOrderId: 'order-new',
    };

    it('enqueues an order-replaced row to the buyer', async () => {
      await service.enqueueOrderReplaced(payload);

      expect(repositoryMock.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'order-replaced',
          recipientAddress: 'buyer@example.com',
          payload,
        }),
        undefined,
      );
    });
  });

  // ─── dispatchDue — password-reset delivery ────────────────────────────────────

  describe('dispatchDue — password-reset delivery', () => {
    it('routes a password-reset row to sendPasswordResetPayload', async () => {
      const payload: PasswordResetMailPayload = {
        to: 'user@example.com',
        resetUrl: 'http://localhost:3000/reset-password?token=abc',
        expiresInHuman: '1 годину',
      };
      givenDue([
        makeRow({
          id: 'pr-1',
          type: PASSWORD_RESET_MAIL_TYPE,
          payload: payload as unknown as NotificationOutbox['payload'],
        }),
      ]);
      mailServiceMock.sendPasswordResetPayload.mockResolvedValue(undefined);

      const result = await service.dispatchDue();

      expect(mailServiceMock.sendPasswordResetPayload).toHaveBeenCalledWith(payload);
      expect(mailServiceMock.sendOrderConfirmationPayload).not.toHaveBeenCalled();
      expect(repositoryMock.markSent).toHaveBeenCalledWith('pr-1', NOW);
      expect(result).toEqual({ sent: 1, retried: 0, failed: 0 });
    });
  });

  // ─── dispatchDue — empty ──────────────────────────────────────────────────────

  describe('dispatchDue — nothing due', () => {
    it('returns zeroed counts and performs no sends when no rows are due', async () => {
      givenDue([]);

      const result = await service.dispatchDue();

      expect(result).toEqual({ sent: 0, retried: 0, failed: 0 });
      expect(mailServiceMock.sendOrderConfirmationPayload).not.toHaveBeenCalled();
    });

    it('claims due rows using the injected clock and configured batch size', async () => {
      await service.dispatchDue();

      expect(repositoryMock.claimDue).toHaveBeenCalledWith(NOW, 25, NotificationChannel.EMAIL);
    });
  });

  // ─── dispatchDue — success ────────────────────────────────────────────────────

  describe('dispatchDue — success → SENT', () => {
    it('renders+sends each due row and marks it SENT', async () => {
      givenDue([makeRow()]);
      mailServiceMock.sendOrderConfirmationPayload.mockResolvedValue(undefined);

      const result = await service.dispatchDue();

      expect(mailServiceMock.sendOrderConfirmationPayload).toHaveBeenCalledWith(samplePayload);
      expect(repositoryMock.markSent).toHaveBeenCalledWith('outbox-1', NOW);
      expect(result).toEqual({ sent: 1, retried: 0, failed: 0 });
    });

    it('counts multiple successful sends', async () => {
      givenDue([makeRow({ id: 'a' }), makeRow({ id: 'b' }), makeRow({ id: 'c' })]);
      mailServiceMock.sendOrderConfirmationPayload.mockResolvedValue(undefined);

      const result = await service.dispatchDue();

      expect(result.sent).toBe(3);
      expect(repositoryMock.markSent).toHaveBeenCalledTimes(3);
    });
  });

  // ─── dispatchDue — transient failure → retry with backoff ─────────────────────

  describe('dispatchDue — transient failure → retry', () => {
    it('marks a first-attempt failure for retry with the base backoff window', async () => {
      givenDue([makeRow({ attempts: 0 })]);
      mailServiceMock.sendOrderConfirmationPayload.mockRejectedValue(new Error('SMTP timeout'));

      const result = await service.dispatchDue();

      expect(repositoryMock.markFailed).not.toHaveBeenCalled();
      // attempts incremented 0 → 1; backoff = base * 2^(1-1) = 1000ms.
      expect(repositoryMock.markRetry).toHaveBeenCalledWith(
        'outbox-1',
        'SMTP timeout',
        new Date(NOW.getTime() + 1000),
        1,
      );
      expect(result).toEqual({ sent: 0, retried: 1, failed: 0 });
    });

    it('grows the backoff exponentially with the attempt count', async () => {
      // attempts already 2 → becomes 3; backoff = base * 2^(3-1) = 4000ms.
      givenDue([makeRow({ attempts: 2 })]);
      mailServiceMock.sendOrderConfirmationPayload.mockRejectedValue(new Error('boom'));

      await service.dispatchDue();

      expect(repositoryMock.markRetry).toHaveBeenCalledWith(
        'outbox-1',
        'boom',
        new Date(NOW.getTime() + 4000),
        3,
      );
    });

    it('caps the backoff at the configured maximum', async () => {
      // attempts 8 → 9; base * 2^8 = 256000ms, capped to MAX_MS (10000ms).
      givenDue([makeRow({ attempts: 8, maxAttempts: 20 })]);
      mailServiceMock.sendOrderConfirmationPayload.mockRejectedValue(new Error('still down'));

      await service.dispatchDue();

      expect(repositoryMock.markRetry).toHaveBeenCalledWith(
        'outbox-1',
        'still down',
        new Date(NOW.getTime() + MAX_MS),
        9,
      );
    });
  });

  // ─── dispatchDue — exhausted → FAILED ─────────────────────────────────────────

  describe('dispatchDue — exhausted → FAILED', () => {
    it('marks the row terminally FAILED once the incremented attempts reach maxAttempts', async () => {
      // attempts 4, max 5 → becomes 5 → terminal.
      givenDue([makeRow({ attempts: 4, maxAttempts: 5 })]);
      mailServiceMock.sendOrderConfirmationPayload.mockRejectedValue(new Error('permanent'));

      const result = await service.dispatchDue();

      expect(repositoryMock.markFailed).toHaveBeenCalledWith('outbox-1', 'permanent', 5);
      expect(repositoryMock.markRetry).not.toHaveBeenCalled();
      expect(result).toEqual({ sent: 0, retried: 0, failed: 1 });
    });
  });

  // ─── dispatchDue — disabled-mail no-op drain ──────────────────────────────────

  describe('dispatchDue — mail disabled', () => {
    it('drains due rows as no-op SENT outside production, without calling the transport', async () => {
      mailServiceMock.isEnabled.mockReturnValue(false);
      givenDue([makeRow({ id: 'a' }), makeRow({ id: 'b' })]);

      const result = await service.dispatchDue();

      expect(mailServiceMock.sendOrderConfirmationPayload).not.toHaveBeenCalled();
      expect(repositoryMock.markSent).toHaveBeenCalledWith('a', NOW);
      expect(repositoryMock.markSent).toHaveBeenCalledWith('b', NOW);
      expect(result).toEqual({ sent: 2, retried: 0, failed: 0 });
    });

    // The no-op drain is a dev convenience that becomes silent data loss in
    // production: rows marked SENT look delivered, so a misconfigured SMTP would
    // swallow every order confirmation with nothing anywhere reporting a failure.
    it('in production leaves rows PENDING instead of marking them SENT', async () => {
      const prodService = buildService('production');
      mailServiceMock.isEnabled.mockReturnValue(false);
      givenDue([makeRow({ id: 'a' }), makeRow({ id: 'b' })]);

      const result = await prodService.dispatchDue();

      expect(repositoryMock.markSent).not.toHaveBeenCalled();
      expect(mailServiceMock.sendOrderConfirmationPayload).not.toHaveBeenCalled();
      expect(result).toEqual({ sent: 0, retried: 0, failed: 0 });
      expect(loggerMock.error).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'mailOutbox.dispatch.blocked', pending: 2 }),
        expect.stringContaining('MAIL_ENABLED is false in production'),
      );
    });
  });

  // ─── dispatchDue — mixed batch & isolation ────────────────────────────────────

  describe('dispatchDue — mixed batch', () => {
    it('processes every row independently: one SENT, one retried', async () => {
      givenDue([makeRow({ id: 'ok' }), makeRow({ id: 'bad', attempts: 0 })]);
      mailServiceMock.sendOrderConfirmationPayload
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('flaky'));

      const result = await service.dispatchDue();

      expect(repositoryMock.markSent).toHaveBeenCalledWith('ok', NOW);
      expect(repositoryMock.markRetry).toHaveBeenCalledWith(
        'bad',
        'flaky',
        new Date(NOW.getTime() + 1000),
        1,
      );
      expect(result).toEqual({ sent: 1, retried: 1, failed: 0 });
    });

    it('treats an unknown payload type as a transient failure (rescheduled, not lost)', async () => {
      givenDue([makeRow({ type: 'unknown-type', attempts: 0 })]);

      const result = await service.dispatchDue();

      expect(mailServiceMock.sendOrderConfirmationPayload).not.toHaveBeenCalled();
      expect(repositoryMock.markRetry).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ sent: 0, retried: 1, failed: 0 });
    });
  });

  // ─── dispatchDue — overlapping ticks (TASK-2580) ──────────────────────────────

  describe('dispatchDue — overlapping ticks (TASK-2580)', () => {
    const CHANNEL_COUNT = Object.values(NotificationChannel).length;

    /** Let every already-queued promise continuation run. */
    const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

    it('skips a call that arrives while a pass is still sending, so no row is sent twice', async () => {
      givenDue([makeRow({ id: 'a' }), makeRow({ id: 'b' })]);
      let releaseSend!: () => void;
      const sendGate = new Promise<void>((resolve) => {
        releaseSend = resolve;
      });
      mailServiceMock.sendOrderConfirmationPayload.mockImplementation(() => sendGate);

      const first = service.dispatchDue();
      await flush();
      const second = service.dispatchDue();
      await flush();

      expect(mailServiceMock.sendOrderConfirmationPayload).toHaveBeenCalledTimes(1);
      expect(repositoryMock.claimDue).toHaveBeenCalledTimes(1);
      await expect(second).resolves.toEqual({ sent: 0, retried: 0, failed: 0 });
      // warn, not debug: production logs at info, and the skip is the only trace
      // of a pass that outlived the cron interval (SYS-62).
      expect(loggerMock.warn).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'mailOutbox.dispatch.skipped' }),
        expect.any(String),
      );

      releaseSend();
      await expect(first).resolves.toEqual({ sent: 2, retried: 0, failed: 0 });
      expect(mailServiceMock.sendOrderConfirmationPayload).toHaveBeenCalledTimes(2);
      expect(repositoryMock.claimDue).toHaveBeenCalledTimes(CHANNEL_COUNT);
    });

    it('claims again on the next call once the previous pass has finished', async () => {
      await service.dispatchDue();
      await service.dispatchDue();

      expect(repositoryMock.claimDue).toHaveBeenCalledTimes(CHANNEL_COUNT * 2);
      expect(loggerMock.warn).not.toHaveBeenCalledWith(
        expect.objectContaining({ event: 'mailOutbox.dispatch.skipped' }),
        expect.anything(),
      );
    });

    it('runs again after a pass that threw, so a failure does not leave the outbox stuck', async () => {
      repositoryMock.claimDue.mockRejectedValueOnce(new Error('db down'));
      await expect(service.dispatchDue()).rejects.toThrow('db down');

      givenDue([makeRow()]);
      mailServiceMock.sendOrderConfirmationPayload.mockResolvedValue(undefined);

      await expect(service.dispatchDue()).resolves.toEqual({ sent: 1, retried: 0, failed: 0 });
    });
  });
});
