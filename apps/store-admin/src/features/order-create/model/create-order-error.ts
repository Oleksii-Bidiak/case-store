import type { DeliveryMethod } from "@/entities/delivery";
import { dict } from "@/shared/config";
import {
  apiErrorCode,
  apiErrorMessage,
  apiErrorRefusedLines,
  apiErrorStatus,
} from "@/shared/lib";
import type {
  AppliedServerFieldErrors,
  ServerFieldMap,
  ServerFieldMessages,
} from "@/shared/lib/form-errors";
import type { CreateOrderFormValues, DraftLine } from "./create-order-schema";

const t = dict.orderCreate;

/** What a refused create says, placed where the operator can act on it. */
export interface CreateOrderRefusal {
  /** productId → the sentence under that line (Н3). */
  lines: Record<string, string>;
  /**
   * The box in «Підсумок», or `null` when every part of the refusal already
   * sits under its field — the «Перевірте N полів» list then points at them,
   * and saying it a second time is the duplicate Rule 6c forbids.
   */
  summary: string | null;
}

type FormField = keyof CreateOrderFormValues;

/**
 * `CreateManualOrderDto` path → the form field it is about (forms convention
 * Rule 6b), for `applyServerFieldErrors`.
 *
 * - While «той самий клієнт» is ticked the recipient fields are not on screen:
 *   the `shippingAddress` name and phone came from the client block, so that is
 *   where their refusal goes.
 * - A pickup order's city and address are the point's.
 * - The walk-in's `contact.name` is the two client names joined; a refusal of
 *   it lands on the first.
 */
export function createOrderFieldMap(
  sameRecipient: boolean,
  deliveryMethod: DeliveryMethod,
): ServerFieldMap {
  const recipient: Record<"firstName" | "lastName" | "phone", FormField> =
    sameRecipient
      ? {
          firstName: "contactFirstName",
          lastName: "contactLastName",
          phone: "contactPhone",
        }
      : { firstName: "firstName", lastName: "lastName", phone: "phone" };
  const atPoint = deliveryMethod === "PICKUP";
  const city: FormField = atPoint ? "pickupPointId" : "city";
  const address1: FormField = atPoint ? "pickupPointId" : "address1";

  return {
    userId: "userId",
    "contact.name": "contactFirstName",
    "contact.phone": "contactPhone",
    "contact.email": "contactEmail",
    "shippingAddress.firstName": recipient.firstName,
    "shippingAddress.lastName": recipient.lastName,
    "shippingAddress.phone": recipient.phone,
    "shippingAddress.city": city,
    "shippingAddress.npCityRef": city,
    "shippingAddress.address1": address1,
    "shippingAddress.npWarehouseRef": address1,
    "shippingAddress.npWarehouseName": address1,
    "shippingAddress.postalCode": "postalCode",
    pickupPointId: "pickupPointId",
    shippingCost: "shippingCost",
    notes: "notes",
    internalNotes: "internalNotes",
  };
}

/** Our wording of the note limits (TASK-794), whatever constraint failed. */
export const CREATE_ORDER_FIELD_MESSAGES: ServerFieldMessages = {
  notes: t.notesTooLong,
  internalNotes: t.internalNotesTooLong,
};

/** The line refusals of TASK-2442: 400 from the pre-check, 409 from a race. */
const LINE_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "PRODUCT_UNAVAILABLE",
  "INSUFFICIENT_STOCK",
]);

/**
 * Read a refused `POST /admin/orders` (TASK-957 / 958, wave 198 Н3) once its
 * `fieldErrors` have been put under the fields (`placed`, from
 * `applyServerFieldErrors` with {@link createOrderFieldMap}).
 *
 * What is left is placed here: a PRODUCT_UNAVAILABLE / INSUFFICIENT_STOCK
 * refusal (TASK-2442 — a 400, or a 409 when a racing order took the last units)
 * puts each of its `lines` under the form line with that `productId`; a
 * `DELIVERY_*` refusal is shown in the server's own (Ukrainian) words; anything
 * nobody could place keeps the generic «перевірте клієнта, товари та наявність».
 * Nothing is read off the message text.
 */
export function readCreateOrderRefusal(
  error: unknown,
  lines: readonly DraftLine[],
  placed: AppliedServerFieldErrors = { mapped: [], unmapped: [] },
  /** The form is a replacement for a return (TASK-2049), not a copy. */
  replacement = false,
): CreateOrderRefusal | null {
  // TASK-2048: «Скасувати #старе», but the original shipped or was cancelled
  // after the copy form opened — nothing was written.
  if (
    apiErrorStatus(error) === 409 &&
    apiErrorCode(error) === "ORDER_COPY_ORIGINAL_NOT_CANCELLABLE"
  ) {
    return { lines: {}, summary: t.copyOriginalGone };
  }
  // TASK-2048: the copy would cancel the original or take its money, but the
  // operator changed who it is for — nothing was written. A replacement
  // (TASK-2049) is refused the same way, and worded as what it is.
  if (
    apiErrorStatus(error) === 409 &&
    apiErrorCode(error) === "ORDER_COPY_CUSTOMER_CHANGED"
  ) {
    return {
      lines: {},
      summary: replacement
        ? t.replacementCustomerChanged
        : t.copyCustomerChanged,
    };
  }
  // TASK-2049: the replacement is cheaper than what the return carries, the
  // return already has one, or it stopped being an approved / received
  // «Заміна» while the form was open — nothing was written.
  if (apiErrorStatus(error) === 409) {
    switch (apiErrorCode(error)) {
      case "REPLACEMENT_CHEAPER_UNSUPPORTED":
        return { lines: {}, summary: t.replacementCheaper };
      case "RETURN_REPLACEMENT_EXISTS":
        return { lines: {}, summary: t.replacementExists };
      case "RETURN_NOT_REPLACEABLE":
        return { lines: {}, summary: t.replacementNotReplaceable };
    }
  }
  const status = apiErrorStatus(error);
  const code = apiErrorCode(error);
  const isLineRefusal =
    (status === 400 || status === 409) &&
    code !== undefined &&
    LINE_REFUSAL_CODES.has(code);
  if (status !== 400 && !isLineRefusal) return null;
  const message = apiErrorMessage(error) ?? "";

  // TASK-1021: the delivery refusals are the exception to "never shown" — the
  // API words them in Ukrainian for the person on the phone («…оберіть оплату
  // при отриманні або вкажіть місто Нової Пошти»), under a stable `DELIVERY_*`
  // code, so the sentence is shown as it came.
  if (code?.startsWith("DELIVERY_") && message) {
    return { lines: {}, summary: message };
  }

  const refusal: CreateOrderRefusal = { lines: {}, summary: null };

  // A refused line the form does not hold (or a refusal without usable
  // `lines`) cannot be pointed at — the summary keeps the generic sentence.
  let unplacedLine = false;
  if (isLineRefusal) {
    const onForm = new Set(lines.map((line) => line.productId));
    const refused = apiErrorRefusedLines(error) ?? [];
    unplacedLine = refused.length === 0;
    for (const line of refused) {
      if (!onForm.has(line.productId)) {
        unplacedLine = true;
        continue;
      }
      refusal.lines[line.productId] =
        line.reason === "UNAVAILABLE"
          ? t.lineUnavailable
          : line.available
            ? t.lineStockGone(line.available)
            : t.lineSoldOut;
    }
  }

  const onLines = Object.keys(refusal.lines).length > 0;
  if (
    unplacedLine ||
    placed.unmapped.length > 0 ||
    (!onLines && placed.mapped.length === 0)
  ) {
    refusal.summary = t.failedBadRequest;
  } else if (onLines) {
    refusal.summary = t.serverErrorLine;
  }
  return refusal;
}
