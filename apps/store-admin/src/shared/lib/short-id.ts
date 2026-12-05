/**
 * How a record WITHOUT a number of its own is named to a person: «#7C1E9A42» —
 * the first eight characters of its id, upper-cased, no «…» (TASK-1038). Upper
 * case because the operator reads it aloud, where «c» and «C» are one letter.
 *
 * Returns, payments and the audit log's fallback use it. An ORDER does not: it
 * has a human number (`formatOrderNumber` in the order entity, TASK-2051).
 */
export function formatShortId(id: string): string {
  return `#${id.slice(0, 8).toUpperCase()}`;
}
