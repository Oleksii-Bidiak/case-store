/**
 * Send-time facts a template cannot know from its payload — they come from the
 * deployment's config, not from the order, so they are never stored in the
 * outbox row. `MailService` computes them once and hands them to every builder.
 */
export interface MailRenderOptions {
  /**
   * Whether a reply to this letter reaches a person (TASK-2647): true only when
   * `MAIL_REPLY_TO` is set. The sender is `no-reply@…` on a subdomain with no MX,
   * so without it «просто дайте відповідь на цей лист» promises a reply that is
   * lost — the builders leave that sentence out unless this is true.
   */
  canReply?: boolean;
  /**
   * The shop's name for the letter's header (TASK-2649) — the display name of
   * `MAIL_FROM`, the one place a deployment already names its shop to mail
   * clients. Absent → no header.
   */
  shopName?: string;
}

/**
 * The display name of an RFC 5322 mailbox: `"CaseStore <no-reply@x>"` →
 * `CaseStore`, `CaseStore <no-reply@x>` → `CaseStore`. A bare address, an empty
 * name or no value at all → `undefined`.
 */
export function mailboxDisplayName(mailbox: string | undefined): string | undefined {
  const match = /^\s*(.*?)\s*<[^<>]*>\s*$/.exec(mailbox ?? '');
  const name = match?.[1].replace(/^"(.*)"$/, '$1').trim();
  return name || undefined;
}
