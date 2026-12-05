/**
 * Pure «Замовлення #старе замінено на #нове» email template builder (TASK-2048).
 *
 * Sent after «Створити копію» replaced the customer's order: the original is
 * cancelled (now or earlier) and a copy carries the sale on. Without it the
 * buyer sees one number cancelled and has no idea a new one exists — the
 * cancellation itself sends nothing.
 *
 * Same discipline as `order-payment-expired.template.ts`: a plain function from
 * data to `{ subject, html, text }`.
 */

import type { MailTemplate } from './order-shipped.template';
import { orderLabel } from '../../common/utils';
import type { MailRenderOptions } from './mail-render-options';
import { escapeHtml, renderButton, renderLayout, renderTextLayout } from './mail-layout';

/** Plain data object consumed by {@link buildOrderReplacedEmail}. */
export interface OrderReplacedParams {
  customerName?: string;
  oldOrderId: string;
  newOrderId: string;
  /** `Order.number` of each (TASK-2051); absent on rows queued before it. */
  oldOrderNumber?: number;
  newOrderNumber?: number;
  /** The guest's status link of the NEW order; absent → no button. */
  orderStatusUrl?: string;
}

/** The JSON-safe payload stored in a `NotificationOutbox` row: the params plus a recipient. */
export interface OrderReplacedMailPayload extends OrderReplacedParams {
  to: string;
}

/** Both orders' names: `#10045`, or the 8-character form for a row queued before TASK-2051. */
function labels(params: OrderReplacedParams): { old: string; new: string } {
  return {
    old: orderLabel(params.oldOrderNumber, params.oldOrderId),
    new: orderLabel(params.newOrderNumber, params.newOrderId),
  };
}

/** `mark` wraps each number — the HTML body makes them bold, the text leaves them bare. */
function lead(
  params: OrderReplacedParams,
  mark: (label: string) => string = (label) => label,
): string {
  const label = labels(params);
  return (
    `замовлення ${mark(label.old)} замінено на ${mark(label.new)}. ` +
    'Старе замовлення скасовано — далі стежте за новим.'
  );
}

const MONEY_NOTE =
  'Якщо ви вже оплатили старе замовлення, оплату зараховано в нове; якщо вона більша за його суму, ми звʼяжемося з вами й повернемо різницю.';

const REPLY_NOTE = 'Якщо щось не так, просто дайте відповідь на цей лист — ми розберемося.';

function renderHtml(params: OrderReplacedParams, options: MailRenderOptions): string {
  const replyNote = options.canReply
    ? `
    <p style="margin:24px 0 0;color:#94a3b8;font-size:13px;">
      ${REPLY_NOTE}
    </p>`
    : '';
  const heading = params.customerName
    ? `${escapeHtml(params.customerName)}, ваше замовлення замінено`
    : 'Ваше замовлення замінено';
  const button = params.orderStatusUrl
    ? `${renderButton(escapeHtml(params.orderStatusUrl), 'Переглянути нове замовлення', { spacing: '24px 0 0' })}`
    : '';

  return renderLayout(
    `    <h1 style="margin:0 0 8px;font-size:22px;">${heading}</h1>
    <p style="margin:0 0 16px;color:#475569;">
      Ваше ${lead(params, (label) => `<strong>${escapeHtml(label)}</strong>`)}
    </p>
    <p style="margin:0;color:#475569;">${MONEY_NOTE}</p>
    ${button}${replyNote}`,
    options,
  );
}

function renderText(params: OrderReplacedParams, options: MailRenderOptions): string {
  const heading = params.customerName
    ? `${params.customerName}, ваше замовлення замінено`
    : 'Ваше замовлення замінено';
  const sections = [heading, `Ваше ${lead(params)}`, MONEY_NOTE];
  if (params.orderStatusUrl) {
    sections.push('', `Нове замовлення: ${params.orderStatusUrl}`);
  }
  if (options.canReply) sections.push('', REPLY_NOTE);
  return sections.join('\n');
}

/**
 * Build the «замовлення замінено» email parts (subject, HTML, plain text).
 * `options` carries send-time config (TASK-2647).
 */
export function buildOrderReplacedEmail(
  params: OrderReplacedParams,
  options: MailRenderOptions = {},
): MailTemplate {
  return {
    subject: `Замовлення ${labels(params).old} замінено на ${labels(params).new}`,
    html: renderHtml(params, options),
    text: renderTextLayout(renderText(params, options), options),
  };
}
