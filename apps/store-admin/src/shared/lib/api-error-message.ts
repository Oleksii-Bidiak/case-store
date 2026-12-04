/**
 * Read a failed API request the way the backend actually answers (TASK-334,
 * TASK-810).
 *
 * `HttpExceptionFilter` emits `{ statusCode, error, message }`: `error` is a
 * stable machine code (`ORDER_STALE`) or Nest's exception name (`Bad Request`,
 * `Forbidden`), and `message` is the human sentence.
 *
 * THIS IS THE ONLY MODULE IN THE ADMIN PANEL THAT READS `error.response.data`
 * (lint-enforced in `eslint.config.mjs`, TASK-810). Five features used to open
 * the body themselves, and two of them (`order-conflict.ts`,
 * `payment-conflict.ts`) drew the wrong conclusion from it: every error body
 * carries `error`, so "the body has a code" was read as "this is a conflict" — a
 * 403 or a 500 told the operator the order had changed and to reload, forever
 * (TASK-622). Reading the body in one place is what lets the rule "the STATUS
 * decides, the code only refines" be written once.
 *
 * Twin of `apps/store-client/src/shared/lib/api-error.ts` — the two apps have no
 * shared package, and a short response reader is not worth inventing one for.
 *
 * Every function returns `undefined` when the response carries nothing usable,
 * so callers fall back to their own copy with `?? dict…`.
 */

import {
  PublishBlocker,
  RefusedOrderLineReason,
  type OrderBalanceChangeEntity,
  type RefusedOrderLineEntity,
} from "@/shared/api/generated/models";

interface ApiErrorBody {
  statusCode?: unknown;
  error?: unknown;
  message?: unknown;
}

function errorBody(error: unknown): ApiErrorBody | undefined {
  const body = (error as { response?: { data?: unknown } })?.response?.data;
  return body && typeof body === "object" ? (body as ApiErrorBody) : undefined;
}

/**
 * Pull the API's own explanation out of a failed request.
 *
 * Most admin failures deserve a generic toast — the operator cannot act on
 * "500". A few deserve the server's exact words, because the server is refusing
 * something deliberate and the reason is the whole message: "cannot demote the
 * last active administrator — the shop would have no way back in". Swallowing
 * that into "Не вдалося зберегти" turns a clear guard into a mystery bug.
 */
export function apiErrorMessage(error: unknown): string | undefined {
  const body = errorBody(error);
  if (!body) return undefined;

  // Nest's ValidationPipe answers with `message: string[]` for DTO failures.
  if (Array.isArray(body.message)) {
    const parts = body.message.filter(
      (part): part is string => typeof part === "string" && part.length > 0,
    );
    return parts.length > 0 ? parts.join(" ") : undefined;
  }

  if (typeof body.message === "string" && body.message.length > 0) {
    return body.message;
  }

  return undefined;
}

/**
 * The code the API put in `error` (e.g. `ORDER_STALE`). Callers map it through
 * their own dictionary — never render it raw.
 *
 * NOT evidence of anything on its own: for an uncoded exception Nest fills
 * `error` with the exception's name, so every failure has one. Decide on
 * `apiErrorStatus` first and use the code to refine.
 */
export function apiErrorCode(error: unknown): string | undefined {
  const value = errorBody(error)?.error;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The raw `fieldErrors` value of a failed request's body (TASK-1984, D3) — the
 * list the API's global ValidationPipe attaches to a 400. Untyped on purpose:
 * `readFieldErrors` in `form-errors.ts` validates every entry before use.
 */
export function apiErrorFieldErrors(error: unknown): unknown {
  return (errorBody(error) as { fieldErrors?: unknown } | undefined)
    ?.fieldErrors;
}

/**
 * The `blockers` a `PRODUCT_NOT_READY` refusal carries (TASK-2573) — what keeps
 * a product off the storefront. Validated: only an array of known blocker codes
 * comes back; anything else (absent, malformed, an unknown code) is `undefined`,
 * so the caller falls back to its generic copy instead of naming a wrong reason.
 */
export function apiErrorBlockers(error: unknown): PublishBlocker[] | undefined {
  const value = (errorBody(error) as { blockers?: unknown } | undefined)
    ?.blockers;
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const known = Object.values(PublishBlocker) as unknown[];
  return value.every((item) => known.includes(item))
    ? (value as PublishBlocker[])
    : undefined;
}

/**
 * The `currentStock` a `STOCK_CHANGED` refusal carries (TASK-2704) — the stock
 * the product holds now, after a sale or a return moved it under an open form.
 * Only a whole number ≥ 0 comes back; anything else is `undefined`.
 */
export function apiErrorCurrentStock(error: unknown): number | undefined {
  const value = (errorBody(error) as { currentStock?: unknown } | undefined)
    ?.currentStock;
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : undefined;
}

/**
 * The `lines` a PRODUCT_UNAVAILABLE / INSUFFICIENT_STOCK order refusal carries
 * (TASK-2442) — each refused line by product. Validated per entry: an entry
 * without a string `productId` or with an unknown `reason` is dropped, and
 * `available` survives only as a whole number ≥ 0. `undefined` when nothing
 * usable is left, so the caller falls back to its generic copy.
 */
export function apiErrorRefusedLines(
  error: unknown,
): RefusedOrderLineEntity[] | undefined {
  const value = (errorBody(error) as { lines?: unknown } | undefined)?.lines;
  if (!Array.isArray(value)) return undefined;
  const reasons = Object.values(RefusedOrderLineReason) as unknown[];
  const lines = value.flatMap((item): RefusedOrderLineEntity[] => {
    if (!item || typeof item !== "object") return [];
    const { productId, name, reason, available } = item as Record<
      string,
      unknown
    >;
    if (typeof productId !== "string" || !reasons.includes(reason)) return [];
    return [
      {
        productId,
        name: typeof name === "string" ? name : "",
        reason: reason as RefusedOrderLineReason,
        ...(typeof available === "number" &&
        Number.isInteger(available) &&
        available >= 0
          ? { available }
          : {}),
      },
    ];
  });
  return lines.length > 0 ? lines : undefined;
}

const BALANCE_CHANGE_KEYS = [
  "totalBeforeKop",
  "totalAfterKop",
  "balanceBeforeKop",
  "balanceAfterKop",
] as const;

/**
 * The `balanceChange` an ORDER_BALANCE_CHANGE_UNCONFIRMED refusal carries
 * (TASK-2375) — the totals and balances a re-price of an order with money
 * received would leave, in kopecks. All four must be whole numbers (a balance
 * may be negative: the shop owes the buyer); otherwise `undefined`, so the
 * caller never asks the operator to confirm numbers it could not read.
 */
export function apiErrorBalanceChange(
  error: unknown,
): OrderBalanceChangeEntity | undefined {
  const value = (errorBody(error) as { balanceChange?: unknown } | undefined)
    ?.balanceChange;
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  if (!BALANCE_CHANGE_KEYS.every((key) => Number.isInteger(source[key]))) {
    return undefined;
  }
  return {
    totalBeforeKop: source.totalBeforeKop as number,
    totalAfterKop: source.totalAfterKop as number,
    balanceBeforeKop: source.balanceBeforeKop as number,
    balanceAfterKop: source.balanceAfterKop as number,
  };
}

/** HTTP status of a failed request, when there is one. */
export function apiErrorStatus(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status;
}

/**
 * The codes the API answers a stale optimistic-lock write with (TASK-2537):
 * `STALE_WRITE` for every admin entity, `ORDER_STALE` kept for orders.
 */
const STALE_WRITE_CODES: ReadonlySet<string> = new Set([
  "STALE_WRITE",
  "ORDER_STALE",
]);

/**
 * The save was refused because someone else saved the record first — a 409
 * with a stale-write code. A 409 with any other code (a taken slug, a
 * conflicting state) is NOT one: the operator's draft is not behind there.
 */
export function isStaleWriteError(error: unknown): boolean {
  if (apiErrorStatus(error) !== 409) return false;
  const code = apiErrorCode(error);
  return code !== undefined && STALE_WRITE_CODES.has(code);
}
