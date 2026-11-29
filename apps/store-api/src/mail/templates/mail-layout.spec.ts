import { escapeHtml, renderButton, renderLayout, renderTextLayout } from './mail-layout';
import { mailboxDisplayName } from './mail-render-options';
import { buildAccountLockedEmail } from './account-locked.template';
import { buildAccountSetupEmail } from './account-setup.template';
import { buildEmailChangeConfirmEmail, buildEmailChangeNoticeEmail } from './email-change.template';
import { buildEmailVerificationEmail } from './email-verification.template';
import { buildOrderConfirmationEmail } from './order-confirmation.template';
import { buildOrderPaymentExpiredEmail } from './order-payment-expired.template';
import { buildOrderReplacedEmail } from './order-replaced.template';
import { buildOrderShippedEmail } from './order-shipped.template';
import { buildPasswordResetEmail } from './password-reset.template';

/** TASK-2649 A1: no letter used to say which shop it came from. */
describe('shop-name header', () => {
  it('opens the card and the text part with the shop name', () => {
    expect(renderLayout('<p>Hi</p>', { shopName: 'CaseStore' })).toMatch(
      /class="mail-card"[^>]*>\n<p [^>]*>CaseStore<\/p>\n<p>Hi<\/p>/,
    );
    expect(renderTextLayout('Hi', { shopName: 'CaseStore' })).toBe('CaseStore\n\nHi');
  });

  it('escapes the name in HTML only', () => {
    expect(renderLayout('', { shopName: `Мар'яна & Co` })).toContain('Мар&#39;яна &amp; Co');
    expect(renderTextLayout('', { shopName: `Мар'яна & Co` })).toBe(`Мар'яна & Co\n\n`);
  });

  it('is left out without a name', () => {
    expect(renderLayout('<p>Hi</p>')).toMatch(/class="mail-card"[^>]*>\n<p>Hi<\/p>/);
    expect(renderTextLayout('Hi')).toBe('Hi');
  });

  it('reaches the letters through their render options', () => {
    const { html, text } = buildPasswordResetEmail(
      { to: 'a@x.test', resetUrl: 'https://x.test/r', expiresInHuman: '1 годину' },
      { shopName: 'CaseStore' },
    );

    expect(html).toContain('>CaseStore</p>');
    expect(text.startsWith('CaseStore\n\n')).toBe(true);
  });
});

describe('mailboxDisplayName', () => {
  it.each([
    ['CaseStore <no-reply@x.test>', 'CaseStore'],
    ['"Case Store" <no-reply@x.test>', 'Case Store'],
    ['  Магазин   <no-reply@x.test>  ', 'Магазин'],
  ])('%p → %p', (mailbox, name) => {
    expect(mailboxDisplayName(mailbox)).toBe(name);
  });

  it.each([
    ['no-reply@x.test'],
    ['<no-reply@x.test>'],
    ['"" <no-reply@x.test>'],
    [''],
    [undefined],
  ])('gives no name for %p', (mailbox) => {
    expect(mailboxDisplayName(mailbox)).toBeUndefined();
  });
});

/**
 * TASK-2649: the letters had never been opened in a mail client. Desktop Outlook
 * (Word engine) ignored the card's `max-width` and the buttons' padding; a 360 px
 * phone was left with 248 px of content. These pin the markup that fixes it.
 */
describe('renderLayout', () => {
  const html = renderLayout('<p>Hi</p>');

  it('pins Outlook to a 600 px table and keeps everyone else fluid', () => {
    expect(html).toContain('<!--[if mso]><table role="presentation" width="600"');
    expect(html).toContain('style="width:100%;max-width:600px;"');
    expect(html).not.toMatch(/<div[^>]*max-width/);
  });

  it('drops the padding on narrow screens', () => {
    expect(html).toMatch(/@media only screen and \(max-width:480px\)/);
    expect(html).toContain('class="mail-outer"');
    expect(html).toContain('class="mail-card"');
  });

  it('declares the charset and a mobile viewport', () => {
    expect(html).toContain('<meta charset="utf-8" />');
    expect(html).toContain('name="viewport"');
  });

  it('puts the inner HTML inside the card', () => {
    expect(html).toMatch(/class="mail-card"[^>]*>\n<p>Hi<\/p>\n<\/td>/);
  });
});

describe('renderButton', () => {
  it('paints the button on a table cell, so Outlook keeps its size', () => {
    const html = renderButton('https://x.test/a?b=1&amp;c=2', 'Go');

    expect(html).toMatch(
      /<td bgcolor="#0f172a" style="[^"]*padding:12px 24px;[^"]*">\n<a href="https:\/\/x\.test\/a\?b=1&amp;c=2"[^>]*>Go<\/a>/,
    );
    expect(html).not.toMatch(/<a [^>]*padding/);
  });

  it('applies spacing as cell padding and honours the alignment', () => {
    const html = renderButton('https://x.test', 'Go', { spacing: '16px 0 0', align: 'center' });

    expect(html).toContain('<td align="center" style="padding:16px 0 0;">');
  });
});

describe('every letter goes through the shared shell', () => {
  const ID = '550e8400-e29b-41d4-a716-446655440000';
  const letters = [
    buildOrderConfirmationEmail({
      orderStatusUrl: 'https://x.test/s',
      order: {
        id: ID,
        createdAt: new Date('2026-11-30T10:00:00Z'),
        items: [],
        subtotal: '0',
        discount: '0',
        shippingCost: '0',
        tax: '0',
        total: '0',
        shippingAddress: null,
      },
    }),
    buildOrderShippedEmail({ order: { id: ID, trackingNumber: '20450000000001' } }),
    buildAccountSetupEmail({
      to: 'a@x.test',
      setupUrl: 'https://x.test/s',
      expiresInHuman: '1 день',
    }),
    buildEmailChangeNoticeEmail({
      to: 'a@x.test',
      newEmail: 'b@x.test',
      revertUrl: 'https://x.test/r',
      revertExpiresInHuman: '7 днів',
    }),
  ];

  it.each(letters.map((l) => [l.subject, l.html]))(
    '%s: Outlook-safe shell and button',
    (_s, html) => {
      expect(html).toContain('<!--[if mso]>');
      expect(html).toContain('<td bgcolor="#0f172a"');
      expect(html).not.toMatch(/<a [^>]*display:inline-block;padding/);
    },
  );
});

/**
 * `renderButton` trusts its caller to have escaped `href` (review of TASK-2649).
 * Every letter with a button is fed a URL that would break out of the attribute;
 * a caller that forgets the escape fails here instead of in an inbox.
 */
describe('every button link is escaped by its caller', () => {
  const EVIL = 'https://x.test/a?b=1&c="><script>';
  const ESCAPED = 'href="https://x.test/a?b=1&amp;c=&quot;&gt;&lt;script&gt;"';
  const ID = '550e8400-e29b-41d4-a716-446655440000';

  const letters: Array<[string, string]> = [
    [
      'order confirmation',
      buildOrderConfirmationEmail({
        orderStatusUrl: EVIL,
        order: {
          id: ID,
          createdAt: new Date('2026-11-30T10:00:00Z'),
          items: [],
          subtotal: '0',
          discount: '0',
          shippingCost: '0',
          tax: '0',
          total: '0',
          shippingAddress: null,
        },
      }).html,
    ],
    [
      'payment expired',
      buildOrderPaymentExpiredEmail({ order: { id: ID, items: [] }, reorderUrl: EVIL }).html,
    ],
    [
      'order replaced',
      buildOrderReplacedEmail({ oldOrderId: ID, newOrderId: ID, orderStatusUrl: EVIL }).html,
    ],
    [
      'password reset',
      buildPasswordResetEmail({ to: 'a@x.test', resetUrl: EVIL, expiresInHuman: '1 годину' }).html,
    ],
    [
      'email verification',
      buildEmailVerificationEmail({ to: 'a@x.test', verifyUrl: EVIL, expiresInHuman: '1 день' })
        .html,
    ],
    [
      'account setup',
      buildAccountSetupEmail({ to: 'a@x.test', setupUrl: EVIL, expiresInHuman: '1 день' }).html,
    ],
    ['account locked', buildAccountLockedEmail({ to: 'a@x.test', supportUrl: EVIL }).html],
    [
      'email change confirm',
      buildEmailChangeConfirmEmail({ to: 'a@x.test', confirmUrl: EVIL, expiresInHuman: '1 день' })
        .html,
    ],
    [
      'email change notice',
      buildEmailChangeNoticeEmail({
        to: 'a@x.test',
        newEmail: 'b@x.test',
        revertUrl: EVIL,
        revertExpiresInHuman: '7 днів',
      }).html,
    ],
  ];

  it.each(letters)('%s', (_name, html) => {
    expect(html).toContain('<td bgcolor="#0f172a"');
    expect(html).toContain(ESCAPED);
    expect(html).not.toContain('"><script>');
  });
});

describe('escapeHtml', () => {
  it('escapes the five unsafe characters', () => {
    expect(escapeHtml(`<a href="x">Мар'яна & Co</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;Мар&#39;яна &amp; Co&lt;/a&gt;',
    );
  });
});
