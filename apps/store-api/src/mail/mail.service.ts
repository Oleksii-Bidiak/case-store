import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PinoLogger } from 'nestjs-pino';
import { createTransport, type Transporter } from 'nodemailer';
import type { OrderEntity } from '../order';
import {
  buildOrderConfirmationEmail,
  type MailTemplate,
  type OrderConfirmationParams,
  type OrderConfirmationMailPayload,
} from './templates/order-confirmation.template';
import { mailboxDisplayName, type MailRenderOptions } from './templates/mail-render-options';
import {
  buildPasswordResetEmail,
  type PasswordResetMailPayload,
} from './templates/password-reset.template';
import {
  buildAccountLockedEmail,
  type AccountLockedMailPayload,
} from './templates/account-locked.template';
import {
  buildEmailVerificationEmail,
  type EmailVerificationMailPayload,
} from './templates/email-verification.template';
import {
  buildAccountSetupEmail,
  type AccountSetupMailPayload,
} from './templates/account-setup.template';
import {
  buildOrderShippedEmail,
  type OrderShippedMailPayload,
} from './templates/order-shipped.template';
import {
  buildOrderPaymentExpiredEmail,
  type OrderPaymentExpiredMailPayload,
} from './templates/order-payment-expired.template';
import {
  buildOrderReplacedEmail,
  type OrderReplacedMailPayload,
} from './templates/order-replaced.template';
import {
  buildEmailChangeConfirmEmail,
  buildEmailChangeNoticeEmail,
  type EmailChangeConfirmMailPayload,
  type EmailChangeNoticeMailPayload,
} from './templates/email-change.template';

/** SMTP connection/greeting timeout when `SMTP_TIMEOUT_MS` is unset (TASK-2523). */
export const DEFAULT_SMTP_TIMEOUT_MS = 10_000;

/**
 * SMTP socket inactivity timeout when `SMTP_SOCKET_TIMEOUT_MS` is unset. Longer
 * than the connection one: after DATA a timeout is ambiguous — the server may
 * have accepted the mail — and the outbox retry would deliver it twice.
 */
export const DEFAULT_SMTP_SOCKET_TIMEOUT_MS = 60_000;

/** Parameters accepted by {@link MailService.sendOrderConfirmation}. */
export interface SendOrderConfirmationParams {
  to: string;
  order: OrderEntity;
  customerName?: string;
  /**
   * Absolute link to this order's status page (TASK-338).
   *
   * Present for GUEST orders, where it is the buyer's only route back to their own
   * order — there is no account to sign into, and the cart cookie will not survive
   * a new device. The order module builds it, because the order module is the only
   * place that ever holds the raw token.
   */
  orderStatusUrl?: string;
  /**
   * Absolute link to the public "check my order" form (TASK-483).
   *
   * Present on EVERY confirmation, guest or account. Unlike `orderStatusUrl` it
   * carries no token and identifies no order — it is the page that asks for the
   * number and the phone, i.e. the route back that outlives this letter.
   */
  orderLookupUrl?: string;
}

/**
 * MailService — sends transactional email via nodemailer.
 *
 * Mail is **opt-in**: unless `MAIL_ENABLED` is exactly `"true"`, every send is a
 * logged no-op and no SMTP transport is ever created. This keeps CI and local
 * dev unblocked when SMTP credentials are absent. The heavy lifting (rendering
 * the message body) lives in the pure {@link buildOrderConfirmationEmail}
 * template builder; this service is just config + transport glue.
 */
@Injectable()
export class MailService {
  private readonly enabled: boolean;
  private readonly from: string | undefined;
  /**
   * Where a reply to any letter goes (TASK-2647). The sender is `no-reply@…` on
   * a subdomain with no MX, so without it a reply is lost; unset → no header,
   * and the letters do not ask the buyer to reply.
   */
  private readonly replyTo: string | undefined;
  /** Send-time facts the template builders render with — never stored in the outbox. */
  private readonly renderOptions: MailRenderOptions;
  private transporter?: Transporter;

  constructor(
    private readonly config: ConfigService,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(MailService.name);
    this.enabled = this.config.get<string>('MAIL_ENABLED') === 'true';
    this.from = this.config.get<string>('MAIL_FROM');
    // Compose passes `${MAIL_REPLY_TO:-}`, so "unset" arrives as "".
    this.replyTo = this.config.get<string>('MAIL_REPLY_TO')?.trim() || undefined;
    this.renderOptions = {
      canReply: this.replyTo !== undefined,
      // TASK-2649: the letters name the shop, as the sender line already does.
      shopName: mailboxDisplayName(this.from),
    };
  }

  /** Whether SMTP sending is enabled (`MAIL_ENABLED === "true"`). The outbox
   * worker reads this to decide between a real send and a logged no-op drain. */
  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Send an order-confirmation email from a live {@link OrderEntity}. Kept for
   * direct callers and unit coverage; delegates to {@link sendOrderConfirmationPayload}
   * after flattening the entity into the JSON-safe stored payload shape.
   */
  async sendOrderConfirmation(params: SendOrderConfirmationParams): Promise<void> {
    await this.sendOrderConfirmationPayload(MailService.toOrderConfirmationPayload(params));
  }

  /**
   * Render and send an order-confirmation email from the JSON-safe payload
   * stored in a `NotificationOutbox` row (TASK-103). Resolves without throwing when mail
   * is disabled (logged no-op). When enabled, builds the message and dispatches
   * it through the SMTP transport — throwing on transport failure so the outbox
   * worker can apply its retry/backoff policy.
   */
  async sendOrderConfirmationPayload(payload: OrderConfirmationMailPayload): Promise<void> {
    if (!this.enabled) {
      // Promoted from debug → info so the skip is visible at the default Pino
      // `info` log level (manual QA needs to confirm the no-op happened).
      // NOTE: the injected logger is nestjs-pino's `PinoLogger`, whose
      // info-level method is `info()` — it has no `log()` method.
      this.logger.info(`Mail disabled — skipping order confirmation to ${payload.to}`);
      return;
    }

    const template = buildOrderConfirmationEmail(
      {
        customerName: payload.customerName,
        // TASK-338: the guest's order-status link. Absent on account orders.
        orderStatusUrl: payload.orderStatusUrl,
        // TASK-483: the letter-independent route back. Present on every order.
        orderLookupUrl: payload.orderLookupUrl,
        // `createdAt` is stored as an ISO string in the outbox payload; the pure
        // template builder expects a `Date`, so rehydrate it here.
        order: { ...payload.order, createdAt: new Date(payload.order.createdAt) },
      },
      this.renderOptions,
    );

    await this.send(payload.to, template);
  }

  /**
   * Render and send a password-reset email from the JSON-safe payload stored in
   * a `NotificationOutbox` row (TASK-169). Resolves without throwing when mail is
   * disabled (logged no-op) — same contract as {@link sendOrderConfirmationPayload}.
   * When enabled, builds the message and dispatches it through the SMTP
   * transport, throwing on transport failure so the outbox worker can apply its
   * retry/backoff policy.
   */
  async sendPasswordResetPayload(payload: PasswordResetMailPayload): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Mail disabled — skipping password reset to ${payload.to}`);
      return;
    }

    const template = buildPasswordResetEmail(payload, this.renderOptions);

    await this.send(payload.to, template);
  }

  /**
   * Render and send an account-locked notice from the JSON-safe payload stored
   * in a `NotificationOutbox` row (TASK-287). Same contract as the other payload senders:
   * a logged no-op when mail is disabled, throwing on transport failure so the
   * outbox worker applies its retry/backoff policy.
   */
  async sendAccountLockedPayload(payload: AccountLockedMailPayload): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Mail disabled — skipping account-locked notice to ${payload.to}`);
      return;
    }

    const template = buildAccountLockedEmail(payload, this.renderOptions);

    await this.send(payload.to, template);
  }

  /**
   * Render and send an email-verification link from the JSON-safe payload stored
   * in a `NotificationOutbox` row (TASK-342). Same contract as the other payload
   * senders: a logged no-op when mail is disabled, throwing on transport failure
   * so the outbox worker applies its retry/backoff policy.
   */
  async sendEmailVerificationPayload(payload: EmailVerificationMailPayload): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Mail disabled — skipping email verification to ${payload.to}`);
      return;
    }

    const template = buildEmailVerificationEmail(payload, this.renderOptions);

    await this.send(payload.to, template);
  }

  /**
   * Send the «Задайте пароль» letter of an account created at checkout
   * (TASK-2010). Same contract as the other payload senders: a logged no-op
   * when mail is disabled, throwing on transport failure so the outbox worker
   * applies its retry/backoff policy.
   */
  async sendAccountSetupPayload(payload: AccountSetupMailPayload): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Mail disabled — skipping account setup to ${payload.to}`);
      return;
    }

    const template = buildAccountSetupEmail(payload, this.renderOptions);

    await this.send(payload.to, template);
  }

  /**
   * Send the "confirm your new address" letter to the NEW address (TASK-396).
   * Same contract as the other payload senders.
   */
  async sendEmailChangeConfirmPayload(payload: EmailChangeConfirmMailPayload): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Mail disabled — skipping address-change confirm to ${payload.to}`);
      return;
    }

    const template = buildEmailChangeConfirmEmail(payload, this.renderOptions);

    await this.send(payload.to, template);
  }

  /**
   * Send the "someone asked to change your login" warning, with its revert link,
   * to the OLD address (TASK-396). Same contract as the other payload senders.
   */
  async sendEmailChangeNoticePayload(payload: EmailChangeNoticeMailPayload): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Mail disabled — skipping address-change notice to ${payload.to}`);
      return;
    }

    const template = buildEmailChangeNoticeEmail(payload, this.renderOptions);

    await this.send(payload.to, template);
  }

  /**
   * Render and send the "your order has shipped" notice from the JSON-safe payload
   * stored in a `NotificationOutbox` row (TASK-335). Same contract as the other payload
   * senders: a logged no-op when mail is disabled, throwing on transport failure
   * so the outbox worker applies its retry/backoff policy.
   */
  async sendOrderShippedPayload(payload: OrderShippedMailPayload): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Mail disabled — skipping shipped notice to ${payload.to}`);
      return;
    }

    const template = buildOrderShippedEmail(payload, this.renderOptions);

    await this.send(payload.to, template);
  }

  /**
   * Render and send «оплату не отримано» from its outbox payload (TASK-352 (b)).
   * Same contract as the other payload senders: a logged no-op when mail is
   * disabled, throwing on transport failure so the outbox worker retries.
   */
  async sendOrderPaymentExpiredPayload(payload: OrderPaymentExpiredMailPayload): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Mail disabled — skipping payment-expired notice to ${payload.to}`);
      return;
    }

    const template = buildOrderPaymentExpiredEmail(payload, this.renderOptions);

    await this.send(payload.to, template);
  }

  /**
   * Render and send «замовлення замінено» (TASK-2048) from a stored outbox
   * payload. No-op when mail is disabled, throwing on transport failure so the
   * outbox worker retries.
   */
  async sendOrderReplacedPayload(payload: OrderReplacedMailPayload): Promise<void> {
    if (!this.enabled) {
      this.logger.info(`Mail disabled — skipping order-replaced notice to ${payload.to}`);
      return;
    }

    const template = buildOrderReplacedEmail(payload, this.renderOptions);

    await this.send(payload.to, template);
  }

  /**
   * Flatten a live {@link OrderEntity} send request into the JSON-safe
   * {@link OrderConfirmationMailPayload} persisted in a `NotificationOutbox` row. Pure
   * mapping (no DI) so both the direct send path and the outbox enqueue path
   * share one serialization, and `Date`/`Decimal` values are normalized to
   * strings before they hit the JSON column.
   */
  static toOrderConfirmationPayload(
    params: SendOrderConfirmationParams,
  ): OrderConfirmationMailPayload {
    const order = params.order;
    return {
      to: params.to,
      ...(params.customerName !== undefined ? { customerName: params.customerName } : {}),
      ...(params.orderStatusUrl !== undefined ? { orderStatusUrl: params.orderStatusUrl } : {}),
      ...(params.orderLookupUrl !== undefined ? { orderLookupUrl: params.orderLookupUrl } : {}),
      order: {
        id: order.id,
        // TASK-2051: the letter names the order by its human number.
        number: order.number,
        createdAt: order.createdAt.toISOString(),
        items: order.items.map((item) => ({
          productName: item.productName,
          quantity: item.quantity,
          price: item.price,
          lineTotal: item.lineTotal,
        })),
        subtotal: order.subtotal,
        discount: order.discount,
        shippingCost: order.shippingCost,
        tax: order.tax,
        total: order.total,
        shippingAddress:
          order.shippingAddress as OrderConfirmationParams['order']['shippingAddress'],
        // TASK-647: the order column, so the letter names the method even when
        // the snapshot predates TASK-643. Rows queued before this field existed
        // fall back inside the template (`resolveDeliveryMethod`).
        deliveryMethod: order.deliveryMethod,
        // TASK-2054: a Nova Poshta letter says what the branch collects.
        paymentMethod: order.paymentMethod,
      },
    };
  }

  /**
   * Hand one rendered letter to the transport. The single place every sender
   * goes through, so `from` and the optional Reply-To (TASK-2647) cannot drift
   * between letters.
   */
  private async send(to: string, template: MailTemplate): Promise<void> {
    await this.getTransporter().sendMail({
      from: this.from,
      to,
      ...(this.replyTo ? { replyTo: this.replyTo } : {}),
      subject: template.subject,
      html: template.html,
      text: template.text,
    });
  }

  /** Lazily create and cache the nodemailer transport from SMTP_* config. */
  private getTransporter(): Transporter {
    if (!this.transporter) {
      const user = this.config.get<string>('SMTP_USER');
      const pass = this.config.get<string>('SMTP_PASS');
      // nodemailer's own defaults (120 s / 30 s / 600 s) let a hung SMTP server
      // pin an outbox tick for minutes; a timeout rejects sendMail, and the
      // outbox retries the row with backoff (TASK-2523). The socket gets its own,
      // longer bound — see DEFAULT_SMTP_SOCKET_TIMEOUT_MS.
      const timeoutMs = this.config.get<number>('SMTP_TIMEOUT_MS') ?? DEFAULT_SMTP_TIMEOUT_MS;
      const socketTimeoutMs =
        this.config.get<number>('SMTP_SOCKET_TIMEOUT_MS') ?? DEFAULT_SMTP_SOCKET_TIMEOUT_MS;
      this.transporter = createTransport({
        host: this.config.get<string>('SMTP_HOST'),
        port: this.config.get<number>('SMTP_PORT'),
        secure: this.config.get<string>('SMTP_SECURE') === 'true',
        auth: user ? { user, pass } : undefined,
        connectionTimeout: timeoutMs,
        greetingTimeout: timeoutMs,
        socketTimeout: socketTimeoutMs,
      });
    }
    return this.transporter;
  }
}
