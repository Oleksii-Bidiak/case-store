/**
 * How an order is NAMED to the buyer (TASK-2051): «#10045» — its sequential
 * number, the one in the confirmation letter and the one read to support on
 * the phone. It replaced the first eight characters of the id, which every
 * screen used to cut for itself.
 *
 * The ONE place the «#» is added: the account, the confirmation, the guest
 * page and the lookup result all go through here, so they cannot disagree.
 * `PublicOrderEntity.number` arrives as a string of digits, hence the union.
 */
export function formatOrderNumber(number: number | string): string {
  return `#${number}`;
}
