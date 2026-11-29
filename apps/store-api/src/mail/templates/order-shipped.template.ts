/**
 * Pure "your order has shipped" email template builder (TASK-335).
 *
 * Same shape and same discipline as `order-confirmation.template.ts`: no NestJS,
 * no nodemailer, no config — a plain function from data to
 * `{ subject, html, text }`, so it is unit-testable without a DI container.
 *
 * Why this letter exists at all: until now a parcel left the warehouse and the
 * customer learned about it by refreshing the site, if they thought to. The
 * waybill number (ТТН) is typed in by the operator — Nova Poshta's
 * `InternetDocument/save` needs a counterparty in the client's own NP account, so
 * the system does not create waybills — but the number still belongs in the
 * customer's hands the moment it exists.
 *
 * A PICKUP order is not a parcel (TASK-1883): the same SHIPPED event means it is
 * ready at the pickup point, so that letter says «готове до видачі», asks the
 * buyer to bring the order number and carries no waybill or tracking link — the
 * same wording as the Telegram notice.
 */

import type { MailRenderOptions } from './mail-render-options';

/** The rendered email parts handed to the transport. */
export interface MailTemplate {
  subject: string;
  html: string;
  text: string;
}

/** Plain data object consumed by {@link buildOrderShippedEmail}. */
export interface OrderShippedParams {
  customerName?: string;
  order: {
    id: string;
    /**
     * Nova Poshta waybill. Optional because a parcel can ship by other means, or
     * be marked shipped before the courier hands the number over — and a customer
     * told "your order is on its way" with no number is still better served than
     * one told nothing.
     */
    trackingNumber?: string | null;
    /**
     * How the order leaves the shop (TASK-1883). `PICKUP` turns the letter into
     * «готове до видачі»; anything else — or absent, as in rows enqueued before
     * this field existed — is the parcel letter.
     */
    deliveryMethod?: string | null;
  };
  /** Absolute link to the order's status page; present for guest orders. */
  orderStatusUrl?: string;
}

/**
 * Fully-serialized shipped-notice payload as stored in a `NotificationOutbox` row. Already
 * JSON-safe (no `Date` fields), so it is the params object plus a recipient.
 */
export interface OrderShippedMailPayload extends OrderShippedParams {
  to: string;
}

const ORDER_NUMBER_LENGTH = 8;

/** Short, human-friendly order number — the first 8 chars of the id, uppercased. */
function orderNumber(id: string): string {
  return id.slice(0, ORDER_NUMBER_LENGTH).toUpperCase();
}

/** Escape the few characters that are unsafe in interpolated HTML text. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Public Nova Poshta tracking page for a waybill.
 *
 * A bare number is something the customer has to copy, find the right site for,
 * and paste. A link is one tap. NP's public tracking page takes the number as the
 * PATH segment — it stopped filling in the old query-parameter form (TASK-1987) — and needs
 * no API key, which is also true of the `TrackingDocument/getStatusDocuments`
 * API, should in-app tracking follow later.
 *
 * Digits only, the same rule as the storefront and the admin link: the number is
 * operator-typed, and a stray space or symbol must not break out of the path. A
 * value with no digits at all («ТТН уточнюється») is no waybill — `null`, no link.
 * Shared with the Telegram `order-shipped` notice so both channels agree.
 */
export function novaPoshtaTrackingUrl(trackingNumber: string): string | null {
  const digits = trackingNumber.replace(/\D/g, '');
  return digits ? `https://novaposhta.ua/tracking/${digits}` : null;
}

function renderTrackingHtml(trackingNumber?: string | null): string {
  if (!trackingNumber) return '';
  const safe = escapeHtml(trackingNumber);
  const url = novaPoshtaTrackingUrl(trackingNumber);
  const number = `<p style="margin:16px 0 0;color:#334155;">
  Номер накладної: <strong>${safe}</strong>
</p>`;
  if (!url) return number;
  return `${number}
<p style="margin:16px 0 0;">
  <a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 24px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:bold;">Відстежити посилку</a>
</p>`;
}

function renderStatusLinkHtml(orderStatusUrl?: string): string {
  if (!orderStatusUrl) return '';
  return `<p style="margin:16px 0 0;">
  <a href="${escapeHtml(orderStatusUrl)}" style="color:#0f172a;">Переглянути замовлення</a>
</p>`;
}

/** A pickup order: ready at the point, not handed to a carrier (TASK-1883). */
function isPickup(params: OrderShippedParams): boolean {
  return params.order.deliveryMethod === 'PICKUP';
}

const PICKUP_BRING_NUMBER = 'Візьміть із собою номер замовлення.';
const PICKUP_REPLY_NOTE =
  'Якщо у вас є запитання щодо отримання, просто дайте відповідь на цей лист.';
const PARCEL_REPLY_NOTE =
  'Якщо у вас є запитання щодо доставки, просто дайте відповідь на цей лист.';

/** The closing «reply to this letter» line — only when a reply reaches someone (TASK-2647). */
function replyNoteHtml(note: string, options: MailRenderOptions): string {
  if (!options.canReply) return '';
  return `
    <p style="margin:24px 0 0;color:#94a3b8;font-size:13px;">
      ${note}
    </p>`;
}

function renderPickupHtml(params: OrderShippedParams, options: MailRenderOptions): string {
  const greetingName = params.customerName ? ` ${escapeHtml(params.customerName)}` : '';

  return `<!DOCTYPE html>
<html lang="uk">
<body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#0f172a;background:#f8fafc;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;padding:32px;border-radius:12px;">
    <h1 style="margin:0 0 8px;font-size:22px;">Ваше замовлення готове до видачі${greetingName}!</h1>
    <p style="margin:0 0 16px;color:#475569;">
      Замовлення <strong>#${orderNumber(params.order.id)}</strong> чекає на вас у пункті самовивозу.
    </p>
    <p style="margin:16px 0 0;color:#334155;">${PICKUP_BRING_NUMBER}</p>
    ${renderStatusLinkHtml(params.orderStatusUrl)}${replyNoteHtml(PICKUP_REPLY_NOTE, options)}
  </div>
</body>
</html>`;
}

function renderPickupText(params: OrderShippedParams, options: MailRenderOptions): string {
  const greetingName = params.customerName ? ` ${params.customerName}` : '';

  const sections = [
    `Ваше замовлення готове до видачі${greetingName}!`,
    `Замовлення #${orderNumber(params.order.id)} чекає на вас у пункті самовивозу.`,
    '',
    PICKUP_BRING_NUMBER,
  ];

  if (params.orderStatusUrl) {
    sections.push('', `Переглянути замовлення: ${params.orderStatusUrl}`);
  }

  if (options.canReply) sections.push('', PICKUP_REPLY_NOTE);
  return sections.join('\n');
}

function renderHtml(params: OrderShippedParams, options: MailRenderOptions): string {
  const greetingName = params.customerName ? ` ${escapeHtml(params.customerName)}` : '';

  return `<!DOCTYPE html>
<html lang="uk">
<body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#0f172a;background:#f8fafc;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;padding:32px;border-radius:12px;">
    <h1 style="margin:0 0 8px;font-size:22px;">Ваше замовлення відправлено${greetingName}!</h1>
    <p style="margin:0 0 16px;color:#475569;">
      Замовлення <strong>#${orderNumber(params.order.id)}</strong> передано перевізнику.
    </p>
    ${renderTrackingHtml(params.order.trackingNumber)}
    ${renderStatusLinkHtml(params.orderStatusUrl)}${replyNoteHtml(PARCEL_REPLY_NOTE, options)}
  </div>
</body>
</html>`;
}

function renderText(params: OrderShippedParams, options: MailRenderOptions): string {
  const greetingName = params.customerName ? ` ${params.customerName}` : '';

  const sections = [
    `Ваше замовлення відправлено${greetingName}!`,
    `Замовлення #${orderNumber(params.order.id)} передано перевізнику.`,
  ];

  if (params.order.trackingNumber) {
    const url = novaPoshtaTrackingUrl(params.order.trackingNumber);
    sections.push('', `Номер накладної: ${params.order.trackingNumber}`);
    if (url) sections.push(`Відстежити: ${url}`);
  }

  if (params.orderStatusUrl) {
    sections.push('', `Переглянути замовлення: ${params.orderStatusUrl}`);
  }

  if (options.canReply) sections.push('', PARCEL_REPLY_NOTE);
  return sections.join('\n');
}

/**
 * Build the shipped-notice email parts (subject, HTML, plain text). `options`
 * carries send-time config (TASK-2647).
 */
export function buildOrderShippedEmail(
  params: OrderShippedParams,
  options: MailRenderOptions = {},
): MailTemplate {
  if (isPickup(params)) {
    return {
      subject: `Замовлення #${orderNumber(params.order.id)} готове до видачі`,
      html: renderPickupHtml(params, options),
      text: renderPickupText(params, options),
    };
  }
  return {
    subject: `Замовлення #${orderNumber(params.order.id)} відправлено`,
    html: renderHtml(params, options),
    text: renderText(params, options),
  };
}
