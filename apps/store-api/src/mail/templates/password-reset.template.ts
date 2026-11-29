/**
 * Pure password-reset email template builder.
 *
 * This module has **no NestJS or nodemailer imports** — it is a plain function
 * that maps a small payload to `{ subject, html, text }`. Keeping it pure makes
 * it trivially unit-testable (no DI container) and free of any transport
 * concern. Mirrors `order-confirmation.template.ts`.
 */

import type { MailTemplate } from './order-confirmation.template';
import { escapeHtml, renderButton, renderLayout, renderTextLayout } from './mail-layout';
import type { MailRenderOptions } from './mail-render-options';

/**
 * JSON-safe payload for a password-reset email, as stored in a `NotificationOutbox` row.
 * No `Date` — the pre-built link and a human-readable expiry string are all the
 * renderer needs, so nothing has to be re-derived at send time.
 */
export interface PasswordResetMailPayload {
  /** Recipient address (travels with the payload so the worker needs no lookup). */
  to: string;
  /** Fully-built `/reset-password?token=…` link the user clicks. */
  resetUrl: string;
  /** Human copy for the expiry note, e.g. "1 годину" / "30 хвилин". */
  expiresInHuman: string;
}

function renderHtml(payload: PasswordResetMailPayload, options: MailRenderOptions): string {
  const url = escapeHtml(payload.resetUrl);
  const expires = escapeHtml(payload.expiresInHuman);

  return renderLayout(
    `    <h1 style="margin:0 0 8px;font-size:22px;">Скидання пароля</h1>
    <p style="margin:0 0 16px;color:#475569;">
      Ми отримали запит на скидання пароля для вашого облікового запису. Натисніть
      кнопку нижче, щоб установити новий пароль.
    </p>
    ${renderButton(url, 'Скинути пароль', { spacing: '24px 0' })}
    <p style="margin:0 0 16px;color:#475569;">
      Або скопіюйте це посилання у браузер:<br />
      <a href="${url}" style="color:#2563eb;word-break:break-all;">${url}</a>
    </p>
    <p style="margin:16px 0 0;color:#94a3b8;font-size:13px;">
      Посилання дійсне ${expires}. Якщо ви не надсилали цей запит, просто
      проігноруйте цей лист — ваш пароль залишиться незмінним.
    </p>`,
    options,
  );
}

function renderText(payload: PasswordResetMailPayload): string {
  return [
    'Скидання пароля',
    '',
    'Ми отримали запит на скидання пароля для вашого облікового запису.',
    'Перейдіть за посиланням нижче, щоб установити новий пароль:',
    '',
    payload.resetUrl,
    '',
    `Посилання дійсне ${payload.expiresInHuman}. Якщо ви не надсилали цей запит,`,
    'просто проігноруйте цей лист — ваш пароль залишиться незмінним.',
  ].join('\n');
}

/**
 * Build the password-reset email parts (subject, HTML, plain text) from a plain
 * payload object.
 */
export function buildPasswordResetEmail(
  payload: PasswordResetMailPayload,
  options: MailRenderOptions = {},
): MailTemplate {
  return {
    subject: 'Скидання пароля',
    html: renderHtml(payload, options),
    text: renderTextLayout(renderText(payload), options),
  };
}
