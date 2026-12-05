/**
 * Pure «оплату не отримано» email template builder (TASK-352 (b), decision
 * B-11 №2).
 *
 * The one letter a customer gets when an online-paid order's reservation lapsed
 * unpaid and the reconcile worker cancelled it: the payment did not arrive, the
 * order is cancelled, the goods are back on sale — and here is the way back.
 * `docs/payments-liqpay.md` §8 promised this letter long before it existed.
 * There is deliberately no reminder before the deadline (a second scheduled
 * step and a "sent" flag for five minutes of reaction time).
 *
 * Same discipline as `order-shipped.template.ts`: no NestJS, no nodemailer, no
 * config — a plain function from data to `{ subject, html, text }`.
 */

import type { MailTemplate } from './order-shipped.template';
import { orderLabel } from '../../common/utils';
import type { MailRenderOptions } from './mail-render-options';
import { escapeHtml, renderButton, renderLayout, renderTextLayout } from './mail-layout';

/** Plain data object consumed by {@link buildOrderPaymentExpiredEmail}. */
export interface OrderPaymentExpiredParams {
  customerName?: string;
  order: {
    id: string;
    /** `Order.number` (TASK-2051); absent on rows queued before it — they keep the 8-character name. */
    number?: number;
    /** What was in the order; `url` is the storefront product page when known. */
    items: Array<{ name: string; quantity: number; url?: string }>;
  };
  /** Absolute storefront link behind «До каталогу» (TASK-2649: it is the catalog, the cart is not restored); absent → no button. */
  reorderUrl?: string;
}

/** The JSON-safe payload stored in a `NotificationOutbox` row: the params plus a recipient. */
export interface OrderPaymentExpiredMailPayload extends OrderPaymentExpiredParams {
  to: string;
}

/** The order's name: `#10045`, or the 8-character form for a row queued before TASK-2051. */
function label(params: OrderPaymentExpiredParams): string {
  return orderLabel(params.order.number, params.order.id);
}

const LEAD = 'оплату не отримано, тому замовлення скасовано, а товар повернуто в продаж.';

function renderItemsHtml(items: OrderPaymentExpiredParams['order']['items']): string {
  if (items.length === 0) return '';
  const rows = items
    .map((item) => {
      const name = escapeHtml(item.name);
      const label = item.url
        ? `<a href="${escapeHtml(item.url)}" style="color:#0f172a;">${name}</a>`
        : name;
      return `<li style="margin:4px 0;">${label} × ${item.quantity}</li>`;
    })
    .join('\n');
  return `<ul style="margin:16px 0 0;padding-left:20px;color:#334155;">\n${rows}\n</ul>`;
}

const REPLY_NOTE = 'Якщо ви вже оплатили, просто дайте відповідь на цей лист — ми розберемося.';

function renderHtml(params: OrderPaymentExpiredParams, options: MailRenderOptions): string {
  const replyNote = options.canReply
    ? `
    <p style="margin:24px 0 0;color:#94a3b8;font-size:13px;">
      ${REPLY_NOTE}
    </p>`
    : '';
  const greetingName = params.customerName ? `, ${escapeHtml(params.customerName)}` : '';
  const button = params.reorderUrl
    ? `${renderButton(escapeHtml(params.reorderUrl), 'До каталогу', { spacing: '24px 0 0' })}`
    : '';

  return renderLayout(
    `    <h1 style="margin:0 0 8px;font-size:22px;">Оплату не отримано${greetingName}</h1>
    <p style="margin:0 0 16px;color:#475569;">
      Замовлення <strong>${escapeHtml(label(params))}</strong>: ${LEAD}
    </p>
    ${renderItemsHtml(params.order.items)}
    ${button}${replyNote}`,
    options,
  );
}

function renderText(params: OrderPaymentExpiredParams, options: MailRenderOptions): string {
  const greetingName = params.customerName ? `, ${params.customerName}` : '';
  const sections = [`Оплату не отримано${greetingName}`, `Замовлення ${label(params)}: ${LEAD}`];

  if (params.order.items.length > 0) {
    sections.push('', ...params.order.items.map((item) => `${item.name} × ${item.quantity}`));
  }
  if (params.reorderUrl) {
    sections.push('', `До каталогу: ${params.reorderUrl}`);
  }

  if (options.canReply) sections.push('', REPLY_NOTE);
  return sections.join('\n');
}

/**
 * Build the «оплату не отримано» email parts (subject, HTML, plain text).
 * `options` carries send-time config (TASK-2647).
 */
export function buildOrderPaymentExpiredEmail(
  params: OrderPaymentExpiredParams,
  options: MailRenderOptions = {},
): MailTemplate {
  return {
    subject: `Замовлення ${label(params)} скасовано: оплату не отримано`,
    html: renderHtml(params, options),
    text: renderTextLayout(renderText(params, options), options),
  };
}
