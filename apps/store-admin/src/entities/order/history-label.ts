import type { OrderStatusHistoryEntity } from "@/shared/api";
import {
  OrderStatusHistoryEntityChangeType,
  OrderStatusHistoryEntityNote,
} from "@/shared/api";
import { dict } from "@/shared/config";
import { orderStatusLabelFor, paymentStatusLabel } from "./status-label";

/**
 * Ukrainian labels for the order status/payment-status history timeline
 * (TASK-251). A sibling of `status-label.ts`: it composes the per-status labels
 * into human-readable "what changed" and "who did it" strings for the admin
 * order-detail timeline. Kept pure and table-driven-testable — no hooks, no
 * component state.
 *
 * The three-way actor disambiguation is a pure frontend concern (plan 134
 * Design Decision 3): the backend stores the raw acting-user id, and the
 * timeline resolves it against the order's owner and the "system" (null) case.
 */

/**
 * Who authored a change: the customer (self-cancel — `changedBy` is the order's
 * own owner), an admin (any other non-null id), or the system (null — order
 * creation, a future payment webhook).
 *
 * TASK-1975: an admin row names the operator — `actorName` is the server's
 * `actor.name` (first + last name, else the email). An id that matches no
 * account comes with no name and falls back to «Адміністратор»; the customer
 * and system rows keep their labels whatever the name.
 */
export function historyActorLabel(
  changedBy: string | null,
  // Nullable since TASK-338: a guest order has no owning account. The null case
  // needs no special branch — a guest cannot act as an authenticated user, so
  // `changedBy` for their own actions is null and the "Система" branch below
  // catches it first. Writing `orderUserId: string` again would only force a
  // caller-side cast, which is how a null reaches the comparison and every
  // system row starts claiming to be the customer.
  orderUserId: string | null,
  actorName?: string | null,
): string {
  if (changedBy === null) {
    return "Система";
  }
  if (changedBy === orderUserId) {
    return "Клієнт";
  }
  return actorName?.trim() || "Адміністратор";
}

/**
 * Whether the row records a provider event the shop REFUSED (TASK-621).
 *
 * The server writes such a row `current → current` — the payment status did not
 * move, and the chain of rows must stay a chain — with the PAYMENT_EVENT_REFUSED
 * note and the asked-for status in `rejectedPaymentStatus`. Rows written before
 * that carry neither, so a PAYMENT_STATUS row whose `from` equals its `to`
 * counts as a refusal too: no ordinary payment move writes one (the state
 * machine has no self-transitions, and the manual correction always changes the
 * status).
 */
export function isRefusedPaymentEvent(
  entry: OrderStatusHistoryEntity,
): boolean {
  if (entry.changeType !== OrderStatusHistoryEntityChangeType.PAYMENT_STATUS) {
    return false;
  }
  if (entry.note === OrderStatusHistoryEntityNote.PAYMENT_EVENT_REFUSED) {
    return true;
  }
  return (
    entry.note == null &&
    entry.fromPaymentStatus != null &&
    entry.fromPaymentStatus === entry.toPaymentStatus
  );
}

/**
 * Whether the row records a refused parcel taken back into stock (TASK-2575).
 * The server writes it CANCELLED → CANCELLED — the status did not move, the
 * stock did — so the row reads as its note alone, never «Скасовано → Скасовано».
 */
export function isParcelReturnedRow(entry: OrderStatusHistoryEntity): boolean {
  return (
    entry.changeType === OrderStatusHistoryEntityChangeType.STATUS &&
    entry.note === OrderStatusHistoryEntityNote.PARCEL_RETURNED_TO_STOCK
  );
}

/**
 * What a history row records: a status transition (with the order-creation row
 * treated as the order's birth), a payment-status change, a refused payment
 * event (TASK-621), or a returned parcel (TASK-2575).
 */
export function historyChangeLabel(
  entry: OrderStatusHistoryEntity,
  /** The order's delivery method — a pickup's SHIPPED reads «Готово до видачі» (TASK-2052). */
  deliveryMethod?: string | null,
): string {
  if (isRefusedPaymentEvent(entry)) {
    const current = paymentStatusLabel(entry.toPaymentStatus ?? "");
    return entry.rejectedPaymentStatus
      ? dict.orderStatus.paymentEventRefusedLabel(
          paymentStatusLabel(entry.rejectedPaymentStatus),
          current,
        )
      : dict.orderStatus.paymentEventRefusedLegacyLabel(current);
  }

  if (isParcelReturnedRow(entry)) {
    return dict.orderStatus.parcelReturnedHistoryNote;
  }

  // TASK-2083: written current → current — the payment method moved, not the
  // status — so, like the parcel row, it reads as its note alone.
  if (
    entry.changeType === OrderStatusHistoryEntityChangeType.STATUS &&
    entry.note === OrderStatusHistoryEntityNote.PAY_ON_DELIVERY_CHOSEN
  ) {
    return dict.orderStatus.payOnDeliveryChosenHistoryNote;
  }

  if (entry.changeType === OrderStatusHistoryEntityChangeType.PAYMENT_STATUS) {
    return `Оплата: ${paymentStatusLabel(
      entry.fromPaymentStatus ?? "",
    )} → ${paymentStatusLabel(entry.toPaymentStatus ?? "")}`;
  }

  // STATUS row. A null fromStatus is the creation row — the order was born, not
  // transitioned from a prior status.
  if (entry.fromStatus == null) {
    return `Замовлення створено (${orderStatusLabelFor(
      entry.toStatus ?? "",
      deliveryMethod,
    )})`;
  }
  return `Статус: ${orderStatusLabelFor(
    entry.fromStatus,
    deliveryMethod,
  )} → ${orderStatusLabelFor(entry.toStatus ?? "", deliveryMethod)}`;
}

/**
 * The flag a history row carries, as the operator reads it (TASK-932 /
 * TASK-788) — or null on an ordinary row. Shown UNDER the change label: the
 * transition itself reads the same as any other, and the note is what makes it
 * not ordinary.
 */
export function historyNoteLabel(
  entry: OrderStatusHistoryEntity,
): string | null {
  // TASK-621 — including the legacy rows that carry no note at all.
  if (isRefusedPaymentEvent(entry)) {
    return dict.orderStatus.paymentEventRefusedHistoryNote;
  }
  switch (entry.note) {
    case OrderStatusHistoryEntityNote.SHIPPED_UNPAID:
      return dict.orderStatus.unpaidShipHistoryNote;
    case OrderStatusHistoryEntityNote.PAID_AFTER_CANCEL:
      return dict.orderStatus.paidAfterCancelHistoryNote;
    // R2 (TASK-1500 / 2047): the two money flags the «Оплата» block also
    // raises as chips.
    case OrderStatusHistoryEntityNote.PROVIDER_REFUND_UNMATCHED:
      return dict.orderMoney.unmatchedRefundChip;
    case OrderStatusHistoryEntityNote.LEGACY_MONEY_UNKNOWN:
      return dict.orderMoney.legacyUnknownHint;
    // TASK-2048: «Створити копію» — the links themselves are in the header.
    case OrderStatusHistoryEntityNote.COPIED_TO_ORDER:
      return dict.orderStatus.copiedToOrderHistoryNote;
    case OrderStatusHistoryEntityNote.COPY_OF_ORDER:
      return dict.orderStatus.copyOfOrderHistoryNote;
    // TASK-2575: the note IS the row's label (see `historyChangeLabel`) — not
    // repeated underneath it.
    case OrderStatusHistoryEntityNote.PARCEL_RETURNED_TO_STOCK:
      return null;
    // TASK-2050: «Відмова / не забрав» — the row is a real SHIPPED → CANCELLED
    // move, so the transition stays and this says it was not an ordinary cancel.
    case OrderStatusHistoryEntityNote.PARCEL_REFUSED:
      return dict.orderStatus.parcelRefusedHistoryNote;
    // TASK-2049: «Заміна із заліком» — on the original, and on the replacement.
    case OrderStatusHistoryEntityNote.REPLACEMENT_ORDER_CREATED:
      return dict.orderStatus.replacementOrderCreatedHistoryNote;
    case OrderStatusHistoryEntityNote.REPLACEMENT_FOR_RETURN:
      return dict.orderStatus.replacementForReturnHistoryNote;
    default:
      return null;
  }
}
