import { collectionVersion } from '../common/concurrency';

/**
 * The version and the advisory lock of the shop's reply to one review (TASK-2537).
 *
 * DECISION — a collection version over the reply as the operator saw it, not a nullable
 * `expectedReplyUpdatedAt`. The reply is an UPSERT, so the race has two states, and the
 * fingerprint covers both with one REQUIRED field and one write path:
 *  - "no reply yet" is the empty list `[]` — a real version, so two operators answering
 *    at once cannot both "create": the second finds `[body]` under the lock and is
 *    refused. A timestamp token would need `null` for this state and a separate
 *    create-or-409 branch (the unique-violation path);
 *  - "a reply exists" is `[body]` — a colleague's correction moves it.
 * The body is the only thing the panel shows and the upsert overwrites, so it is the
 * whole state worth guarding; a colleague re-saving the SAME text (A→B→A) passes,
 * which is harmless — nothing visible would be lost. Moderating the review (approve,
 * reject, hide) never touches the reply, so it never refuses a reply save either.
 *
 * EVERY writer of `review_replies` takes the lock inside its transaction: today
 * `POST /admin/reviews/:id/reply` alone (a review or author deletion only cascades the
 * row away, which moves the version as it should). No reorder uses this namespace.
 */
export const REVIEW_REPLY_LOCK_RESOURCE = 'review-reply';

/** `[]` when the review has no reply, `[body]` when it has one. */
export function reviewReplyItems(reply: { body: string } | null | undefined): string[] {
  return reply ? [reply.body] : [];
}

export function reviewReplyVersionOf(reply: { body: string } | null | undefined): string {
  return collectionVersion(reviewReplyItems(reply));
}
