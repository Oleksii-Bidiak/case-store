import type { OrderStatusHistoryEntity } from "@/shared/api";
import {
  OrderStatusHistoryEntityChangeType,
  OrderEntityStatus,
  OrderEntityPaymentStatus,
  OrderStatusHistoryEntityNote,
} from "@/shared/api";
import {
  historyActorLabel,
  historyChangeLabel,
  historyNoteLabel,
  isParcelReturnedRow,
  isRefusedPaymentEvent,
} from "./history-label";
import { dict } from "@/shared/config";

const ORDER_USER_ID = "user-1";

function makeEntry(
  overrides: Partial<OrderStatusHistoryEntity>,
): OrderStatusHistoryEntity {
  return {
    id: "hist-1",
    orderId: "order-1",
    changeType: OrderStatusHistoryEntityChangeType.STATUS,
    fromStatus: null,
    toStatus: null,
    fromPaymentStatus: null,
    toPaymentStatus: null,
    changedBy: null,
    note: null,
    rejectedPaymentStatus: null,
    changedAt: "2026-07-08T10:00:00.000Z",
    actor: null,
    ...overrides,
  };
}

describe("historyActorLabel (TASK-251)", () => {
  it("labels the order owner's own action as the customer", () => {
    expect(historyActorLabel(ORDER_USER_ID, ORDER_USER_ID)).toBe("Клієнт");
  });

  it("labels any other non-null actor as an admin", () => {
    expect(historyActorLabel("admin-9", ORDER_USER_ID)).toBe("Адміністратор");
  });

  it("labels a null actor as the system", () => {
    expect(historyActorLabel(null, ORDER_USER_ID)).toBe("Система");
  });
});

describe("historyActorLabel — who changed it (TASK-1975)", () => {
  it("names the operator when the server resolved the account", () => {
    expect(historyActorLabel("admin-9", ORDER_USER_ID, "Олена Коваль")).toBe(
      "Олена Коваль",
    );
  });

  it("falls back to «Адміністратор» for an id with no account", () => {
    expect(historyActorLabel("admin-9", ORDER_USER_ID, null)).toBe(
      "Адміністратор",
    );
    expect(historyActorLabel("admin-9", ORDER_USER_ID, "  ")).toBe(
      "Адміністратор",
    );
  });

  it("keeps the customer and system labels whatever the name", () => {
    expect(historyActorLabel(ORDER_USER_ID, ORDER_USER_ID, "Іван")).toBe(
      "Клієнт",
    );
    expect(historyActorLabel(null, ORDER_USER_ID, "Іван")).toBe("Система");
  });
});

describe("historyChangeLabel (TASK-251)", () => {
  it("renders the creation row as the order's birth", () => {
    const label = historyChangeLabel(
      makeEntry({ fromStatus: null, toStatus: OrderEntityStatus.PENDING }),
    );
    expect(label).toBe("Замовлення створено (Очікує підтвердження)");
  });

  it("renders a status transition with both labels", () => {
    const label = historyChangeLabel(
      makeEntry({
        fromStatus: OrderEntityStatus.PENDING,
        toStatus: OrderEntityStatus.CONFIRMED,
      }),
    );
    expect(label).toBe("Статус: Очікує підтвердження → Підтверджено");
  });

  it("renders a payment-status change with both labels", () => {
    const label = historyChangeLabel(
      makeEntry({
        changeType: OrderStatusHistoryEntityChangeType.PAYMENT_STATUS,
        fromPaymentStatus: OrderEntityPaymentStatus.PENDING,
        toPaymentStatus: OrderEntityPaymentStatus.PAID,
      }),
    );
    expect(label).toBe("Оплата: Очікує оплати → Оплачено");
  });

  it("words a pickup order's moves through SHIPPED for pickup (TASK-2052)", () => {
    const shipped = makeEntry({
      fromStatus: OrderEntityStatus.CONFIRMED,
      toStatus: OrderEntityStatus.SHIPPED,
    });
    const delivered = makeEntry({
      fromStatus: OrderEntityStatus.SHIPPED,
      toStatus: OrderEntityStatus.DELIVERED,
    });

    expect(historyChangeLabel(shipped, "PICKUP")).toBe(
      "Статус: Підтверджено → Готово до видачі",
    );
    expect(historyChangeLabel(delivered, "PICKUP")).toBe(
      "Статус: Готово до видачі → Отримано покупцем",
    );
    expect(historyChangeLabel(shipped, "NOVA_POSHTA")).toBe(
      "Статус: Підтверджено → Відправлено",
    );
  });
});

// TASK-932 / TASK-788: the note is the part of the row an operator must not miss.
describe("historyNoteLabel", () => {
  it("names a shipment made without a confirmed online payment", () => {
    expect(
      historyNoteLabel(
        makeEntry({ note: OrderStatusHistoryEntityNote.SHIPPED_UNPAID }),
      ),
    ).toBe(dict.orderStatus.unpaidShipHistoryNote);
  });

  it("names a payment that arrived after the order was cancelled", () => {
    expect(
      historyNoteLabel(
        makeEntry({
          changeType: OrderStatusHistoryEntityChangeType.PAYMENT_STATUS,
          note: OrderStatusHistoryEntityNote.PAID_AFTER_CANCEL,
        }),
      ),
    ).toBe(dict.orderStatus.paidAfterCancelHistoryNote);
  });

  it("is null on an ordinary row", () => {
    expect(historyNoteLabel(makeEntry({ note: null }))).toBeNull();
  });

  // TASK-2048: «Створити копію» marks both timelines.
  it("names the copy made of this order, and the copy's own birth", () => {
    expect(
      historyNoteLabel(
        makeEntry({ note: OrderStatusHistoryEntityNote.COPIED_TO_ORDER }),
      ),
    ).toBe(dict.orderStatus.copiedToOrderHistoryNote);
    expect(
      historyNoteLabel(
        makeEntry({ note: OrderStatusHistoryEntityNote.COPY_OF_ORDER }),
      ),
    ).toBe(dict.orderStatus.copyOfOrderHistoryNote);
  });
});

// TASK-621: the row the webhook writes when it refuses an event.
describe("refused payment events", () => {
  const refused = (overrides: Partial<OrderStatusHistoryEntity> = {}) =>
    makeEntry({
      changeType: OrderStatusHistoryEntityChangeType.PAYMENT_STATUS,
      fromPaymentStatus: OrderEntityPaymentStatus.PAID,
      toPaymentStatus: OrderEntityPaymentStatus.PAID,
      note: OrderStatusHistoryEntityNote.PAYMENT_EVENT_REFUSED,
      rejectedPaymentStatus: OrderEntityPaymentStatus.FAILED,
      ...overrides,
    });

  it("names what the event asked for and what stayed", () => {
    expect(historyChangeLabel(refused())).toBe(
      dict.orderStatus.paymentEventRefusedLabel("Помилка оплати", "Оплачено"),
    );
    expect(historyNoteLabel(refused())).toBe(
      dict.orderStatus.paymentEventRefusedHistoryNote,
    );
    expect(isRefusedPaymentEvent(refused())).toBe(true);
  });

  it("reads a legacy from = to row with no note as a refusal too", () => {
    const legacy = refused({ note: null, rejectedPaymentStatus: null });

    expect(isRefusedPaymentEvent(legacy)).toBe(true);
    expect(historyChangeLabel(legacy)).toBe(
      dict.orderStatus.paymentEventRefusedLegacyLabel("Оплачено"),
    );
    expect(historyChangeLabel(legacy)).not.toBe("Оплата: Оплачено → Оплачено");
  });

  it("does not flag an ordinary payment move or a status row", () => {
    expect(
      isRefusedPaymentEvent(
        makeEntry({
          changeType: OrderStatusHistoryEntityChangeType.PAYMENT_STATUS,
          fromPaymentStatus: OrderEntityPaymentStatus.PENDING,
          toPaymentStatus: OrderEntityPaymentStatus.PAID,
        }),
      ),
    ).toBe(false);
    expect(
      isRefusedPaymentEvent(
        makeEntry({
          fromStatus: OrderEntityStatus.PENDING,
          toStatus: OrderEntityStatus.PENDING,
        }),
      ),
    ).toBe(false);
  });
});

// TASK-2575: a refused parcel taken back into stock — CANCELLED → CANCELLED.
describe("parcel returned to stock", () => {
  const returned = makeEntry({
    fromStatus: OrderEntityStatus.CANCELLED,
    toStatus: OrderEntityStatus.CANCELLED,
    note: OrderStatusHistoryEntityNote.PARCEL_RETURNED_TO_STOCK,
  });

  it("reads as the note alone, never «Скасовано → Скасовано»", () => {
    expect(isParcelReturnedRow(returned)).toBe(true);
    expect(historyChangeLabel(returned)).toBe(
      dict.orderStatus.parcelReturnedHistoryNote,
    );
    expect(historyChangeLabel(returned)).not.toContain("→");
  });

  it("does not repeat the note under the label", () => {
    expect(historyNoteLabel(returned)).toBeNull();
  });

  it("leaves an ordinary cancellation alone", () => {
    const cancelled = makeEntry({
      fromStatus: OrderEntityStatus.SHIPPED,
      toStatus: OrderEntityStatus.CANCELLED,
    });
    expect(isParcelReturnedRow(cancelled)).toBe(false);
    expect(historyChangeLabel(cancelled)).toContain("→");
  });
});

// TASK-2050: «Відмова / не забрав» — SHIPPED → CANCELLED with its own note.
describe("parcel refused", () => {
  const refused = makeEntry({
    fromStatus: OrderEntityStatus.SHIPPED,
    toStatus: OrderEntityStatus.CANCELLED,
    note: OrderStatusHistoryEntityNote.PARCEL_REFUSED,
  });

  it("keeps the real transition as the row's label", () => {
    expect(historyChangeLabel(refused)).toBe("Статус: Відправлено → Скасовано");
    expect(isParcelReturnedRow(refused)).toBe(false);
  });

  it("says under it that this was a refusal, not an ordinary cancel", () => {
    expect(historyNoteLabel(refused)).toBe(
      dict.orderStatus.parcelRefusedHistoryNote,
    );
    expect(dict.orderStatus.parcelRefusedHistoryNote).toBe(
      "Відмова / не забрав — посилка їде назад",
    );
  });

  it("leaves an ordinary cancellation of a shipped order without a note", () => {
    expect(
      historyNoteLabel(
        makeEntry({
          fromStatus: OrderEntityStatus.SHIPPED,
          toStatus: OrderEntityStatus.CANCELLED,
        }),
      ),
    ).toBeNull();
  });
});

// TASK-2083: «Оплачу при отриманні» — a current → current STATUS row.
describe("customer chose to pay on delivery", () => {
  const chosen = makeEntry({
    fromStatus: OrderEntityStatus.PENDING,
    toStatus: OrderEntityStatus.PENDING,
    note: OrderStatusHistoryEntityNote.PAY_ON_DELIVERY_CHOSEN,
  });

  it("reads as the note alone, never «Нове → Нове»", () => {
    expect(historyChangeLabel(chosen)).toBe(
      dict.orderStatus.payOnDeliveryChosenHistoryNote,
    );
    expect(historyChangeLabel(chosen)).not.toContain("→");
  });

  it("does not repeat the note under the label", () => {
    expect(historyNoteLabel(chosen)).toBeNull();
  });
});

// TASK-2049: «Заміна із заліком» marks both timelines.
describe("replacement order for a return", () => {
  it("names the replacement made for this order's return, and its own birth", () => {
    expect(
      historyNoteLabel(
        makeEntry({
          note: OrderStatusHistoryEntityNote.REPLACEMENT_ORDER_CREATED,
        }),
      ),
    ).toBe(dict.orderStatus.replacementOrderCreatedHistoryNote);
    expect(
      historyNoteLabel(
        makeEntry({
          note: OrderStatusHistoryEntityNote.REPLACEMENT_FOR_RETURN,
        }),
      ),
    ).toBe(dict.orderStatus.replacementForReturnHistoryNote);
  });
});
