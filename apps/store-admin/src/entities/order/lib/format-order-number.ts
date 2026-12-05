import { formatShortId } from "@/shared/lib/short-id";

/**
 * How an order is NAMED to a person (TASK-2051): «#10045» — its sequential
 * number, the one in the customer's letter and the one an operator hears on the
 * phone. It replaced «#7C1E9A42» (TASK-1038): letters and digits that look
 * alike were hard to dictate. The full id stays one hover away (`OrderNumber`).
 *
 * Every screen that names an order uses this, so the dashboard, the registry,
 * the card and the toasts can never disagree about what an order is called.
 */
export function formatOrderNumber(number: number | string): string {
  return `#${number}`;
}

/**
 * The order's name when the number may be missing from the payload (a related
 * order the API could not join, a field that is optional in the contract):
 * the human number, or the short id rather than «#undefined».
 */
export function orderLabel(
  number: number | string | null | undefined,
  id: string,
): string {
  return number === null || number === undefined || number === ""
    ? formatShortId(id)
    : formatOrderNumber(number);
}
