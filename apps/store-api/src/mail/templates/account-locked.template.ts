/**
 * Pure account-locked (deactivated / soft-deleted) notice template builder
 * (TASK-287).
 *
 * Sent to the ACCOUNT OWNER when someone signs in with the correct password to
 * an account that is deactivated or tombstoned. The login response itself stays
 * generic ("Invalid credentials") — telling the client the account is banned
 * would confirm to a credential-stuffer that the stolen password is valid. The
 * owner learns the truth out of band instead, at the address that owns the
 * account.
 *
 * Like the other templates in this folder this module has **no NestJS or
 * nodemailer imports** — it maps a small payload to `{ subject, html, text }`.
 */

import type { MailTemplate } from './order-confirmation.template';
import { escapeHtml, renderButton, renderLayout, renderTextLayout } from './mail-layout';
import type { MailRenderOptions } from './mail-render-options';

/**
 * JSON-safe payload for an account-locked notice, as stored in a `NotificationOutbox`
 * row. Deliberately carries nothing about *why* the account was locked — the
 * mail says "contact support", it is not an audit trail.
 */
export interface AccountLockedMailPayload {
  /** Recipient address (the account owner). */
  to: string;
  /** Link to the storefront support/contact page. */
  supportUrl: string;
}

function renderHtml(payload: AccountLockedMailPayload, options: MailRenderOptions): string {
  const url = escapeHtml(payload.supportUrl);

  return renderLayout(
    `    <h1 style="margin:0 0 8px;font-size:22px;">Вхід до облікового запису недоступний</h1>
    <p style="margin:0 0 16px;color:#475569;">
      Щойно було виконано спробу входу до вашого облікового запису з правильним паролем,
      але зараз доступ до нього закрито. Тому вхід не відбувся.
    </p>
    <p style="margin:0 0 16px;color:#475569;">
      Щоб зʼясувати причину та відновити доступ, звертайтеся до нашої підтримки — ми
      допоможемо.
    </p>
    ${renderButton(url, 'Звʼязатися з підтримкою', { spacing: '24px 0' })}
    <p style="margin:0 0 16px;color:#475569;">
      Або скопіюйте це посилання у браузер:<br />
      <a href="${url}" style="color:#2563eb;word-break:break-all;">${url}</a>
    </p>
    <p style="margin:16px 0 0;color:#94a3b8;font-size:13px;">
      Якщо цю спробу входу робили не ви — ваш пароль може бути відомий стороннім особам.
      Не використовуйте його на інших сайтах і повідомте підтримку.
    </p>`,
    options,
  );
}

function renderText(payload: AccountLockedMailPayload): string {
  return [
    'Вхід до облікового запису недоступний',
    '',
    'Щойно було виконано спробу входу до вашого облікового запису з правильним',
    'паролем, але зараз доступ до нього закрито. Тому вхід не відбувся.',
    '',
    'Щоб зʼясувати причину та відновити доступ, звертайтеся до нашої підтримки:',
    '',
    payload.supportUrl,
    '',
    'Якщо цю спробу входу робили не ви — ваш пароль може бути відомий стороннім',
    'особам. Не використовуйте його на інших сайтах і повідомте підтримку.',
  ].join('\n');
}

/**
 * Build the account-locked notice email parts (subject, HTML, plain text) from a
 * plain payload object.
 */
export function buildAccountLockedEmail(
  payload: AccountLockedMailPayload,
  options: MailRenderOptions = {},
): MailTemplate {
  return {
    subject: 'Вхід до облікового запису недоступний',
    html: renderHtml(payload, options),
    text: renderTextLayout(renderText(payload), options),
  };
}
