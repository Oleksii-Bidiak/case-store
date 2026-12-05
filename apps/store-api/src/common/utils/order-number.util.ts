/**
 * How an order is NAMED to a person (TASK-2051): `#10045`, the sequential
 * `Order.number`. Every outgoing message — letters, Telegram, the LiqPay
 * payment description — prints an order through here, so they cannot disagree
 * about what an order is called.
 *
 * Lives in `common` because the mail templates, the Telegram templates and the
 * payment module all need it and none of them may import the order module.
 */
export function formatOrderNumber(number: number | string): string {
  return `#${number}`;
}

const LEGACY_ORDER_NUMBER_LENGTH = 8;

/**
 * The name an order had before TASK-2051: `#` and the first eight characters of
 * its id, upper-cased. Kept ONLY for outbox rows queued before the deploy —
 * their payload carries the id and no number, and they are rendered at send
 * time. New code never calls this directly; it goes through {@link orderLabel}.
 */
export function legacyOrderNumber(id: string): string {
  return `#${id.slice(0, LEGACY_ORDER_NUMBER_LENGTH).toUpperCase()}`;
}

/** The order's name for a stored payload: the human number, or the legacy form when it has none. */
export function orderLabel(number: number | string | null | undefined, id: string): string {
  return number === null || number === undefined || number === ''
    ? legacyOrderNumber(id)
    : formatOrderNumber(number);
}
