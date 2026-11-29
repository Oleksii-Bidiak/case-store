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
 * Wrap a letter's inner HTML (already escaped) into the full document.
 * `_options` is accepted now so every builder passes it; the shell starts
 * using it with the shop-name header.
 */
export function renderLayout(innerHtml: string, _options: MailRenderOptions = {}): string {
  return `<!DOCTYPE html>
<html lang="uk">
<body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#0f172a;background:#f8fafc;">
  <div style="max-width:600px;margin:0 auto;background:#ffffff;padding:32px;border-radius:12px;">
${innerHtml}
  </div>
</body>
</html>`;
}
