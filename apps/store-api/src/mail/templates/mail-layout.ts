/**
 * The shell every letter is rendered in (TASK-2649).
 *
 * All nine templates used to carry their own copy of the same `<body><div>`
 * wrapper and of `escapeHtml`; a layout fix had to be made nine times and the
 * copies had already started to differ. Pure string functions, like the
 * templates themselves — no NestJS, no config.
 */
import type { MailRenderOptions } from './mail-render-options';

/** Escape the few characters that are unsafe in interpolated HTML text. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Narrow screens: 24 px around the card plus 32 px inside it left a 360 px phone
 * with 248 px for an items table (TASK-2649). Gmail, Apple Mail and the phone
 * clients honour a `<style>` media query; the ones that do not keep the desktop
 * padding, which is merely roomy.
 */
const NARROW_SCREEN_CSS = `@media only screen and (max-width:480px) {
  .mail-outer { padding:12px 8px !important; }
  .mail-card { padding:20px 16px !important; }
}`;

/**
 * Wrap a letter's inner HTML (already escaped) into the full document.
 *
 * Tables, not a `<div>`, because desktop Outlook renders with Word: it ignores
 * `max-width` on a div, so the card stretched across the whole window. The
 * `<!--[if mso]>` ghost table pins Outlook to 600 px; everyone else gets a
 * fluid `width:100%;max-width:600px` table. With `options.shopName` the card
 * opens with the shop's name — until TASK-2649 no letter said which shop it was
 * from anywhere but the sender line.
 */
export function renderLayout(innerHtml: string, options: MailRenderOptions = {}): string {
  const header = options.shopName
    ? `<p style="margin:0 0 24px;padding:0 0 16px;border-bottom:1px solid #e2e8f0;font-size:15px;font-weight:bold;color:#0f172a;">${escapeHtml(options.shopName)}</p>
`
    : '';
  return `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
${NARROW_SCREEN_CSS}
</style>
</head>
<body style="margin:0;padding:0;background:#f8fafc;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f8fafc;">
<tr>
<td class="mail-outer" align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;">
<tr>
<td class="mail-card" style="background:#ffffff;padding:32px;border-radius:12px;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
${header}${innerHtml}
</td>
</tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td>
</tr>
</table>
</body>
</html>`;
}

/** The plain-text part, opened with the shop's name like the HTML card is. */
export function renderTextLayout(text: string, options: MailRenderOptions = {}): string {
  return options.shopName ? `${options.shopName}\n\n${text}` : text;
}

/** Placement of a {@link renderButton} block. */
export interface ButtonPlacement {
  /** Space around the button, CSS shorthand — applied as cell padding, which Outlook keeps. */
  spacing?: string;
  align?: 'left' | 'center';
}

/**
 * A call-to-action button that survives Outlook (TASK-2649).
 *
 * The old `<a style="display:inline-block;padding">` lost its padding in Word's
 * renderer and shrank to a dark strip behind the text. The colour and the
 * padding now sit on a table cell (`bgcolor` for Outlook, CSS for the rest), so
 * the button keeps its shape everywhere; the link fills the cell.
 *
 * `href` must already be HTML-escaped; `labelHtml` is trusted static copy.
 */
export function renderButton(
  href: string,
  labelHtml: string,
  { spacing = '24px 0', align = 'left' }: ButtonPlacement = {},
): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr>
<td align="${align}" style="padding:${spacing};">
<table role="presentation" cellpadding="0" cellspacing="0" border="0">
<tr>
<td bgcolor="#0f172a" style="background:#0f172a;border-radius:8px;padding:12px 24px;">
<a href="${href}" style="display:inline-block;color:#ffffff;text-decoration:none;font-weight:bold;font-family:Arial,Helvetica,sans-serif;">${labelHtml}</a>
</td>
</tr>
</table>
</td>
</tr>
</table>`;
}
