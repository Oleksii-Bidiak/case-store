// Order entity — domain types, API hooks, and query-key getters.
// Re-exports the Orval-generated admin-orders client from the shared layer so
// the rest of the app depends on `@/entities/order` rather than reaching into
// `@/shared/api` directly.

export {
  useAdminOrderControllerFindAll,
  useAdminOrderControllerFindById,
  useAdminOrderControllerUpdateStatus,
  useAdminOrderControllerGetHistory,
  // TASK-332: the server's own list of legal next statuses + the lock token.
  useAdminOrderControllerGetAllowedTransitions,
  // TASK-335 / 336 / 341: waybill, internal notes, pre-shipment address edit.
  useAdminOrderControllerUpdateDetails,
  // TASK-341: operator-created (phone) orders.
  useAdminOrderControllerCreate,
  // TASK-484: issue a fresh buyer link, retiring the previous one. A mutation
  // with no query twin on purpose — the server keeps only the token's hash, so
  // "read the current link" is a question nothing can answer.
  useAdminOrderControllerIssueAccessLink,
  // TASK-2048: the «Створити копію» prefill.
  useAdminOrderControllerGetCopyDraft,
  // TASK-2575: «Посилку повернуто на склад» on a cancelled shipped order.
  useAdminOrderControllerReturnParcelToStock,
  // TASK-2050: «Відмова / не забрав» on a shipped order, and its two reasons.
  useAdminOrderControllerRefuseParcel,
  OrderRefusalReason,
  getAdminOrderControllerGetCopyDraftQueryKey,
  getAdminOrderControllerFindAllQueryKey,
  getAdminOrderControllerFindByIdQueryKey,
  getAdminOrderControllerGetHistoryQueryKey,
  getAdminOrderControllerGetAllowedTransitionsQueryKey,
  // Status / payment enum value objects (used for filters and badge mapping).
  OrderEntityStatus,
  OrderEntityPaymentStatus,
  // TASK-468: how the order is BEING paid for, as opposed to whether it has been.
  // The «оплату не підтверджено — відправляти?» warning needs both: on
  // ON_DELIVERY an unpaid shipment is simply how cash-on-delivery works.
  OrderEntityPaymentMethod,
  // History change-type discriminator (TASK-251).
  OrderStatusHistoryEntityChangeType,
  // TASK-341: how the customer will pay on an operator-created order.
  CreateManualOrderDtoPaymentMethod,
  // TASK-648: how the order travels, and the per-method counts the registry's
  // «Спосіб доставки» filter shows (same query as the list, minus the method).
  OrderEntityDeliveryMethod,
  useAdminOrderControllerFacets,
  // History-row flags — the money block reads two of them as chips (R2).
  OrderStatusHistoryEntityNote,
  // R2 (TASK-2047): the order money journal — the one place money is read and
  // moved. Every write answers with the fresh GET payload.
  useAdminOrderMoneyControllerGet,
  getAdminOrderMoneyControllerGetQueryKey,
  useAdminOrderMoneyControllerRecordReceipt,
  useAdminOrderMoneyControllerRecordPayout,
  useAdminOrderMoneyControllerReverseEntry,
  useAdminOrderMoneyControllerVoidEntry,
  MoneyDirection,
  MoneyEntryKind,
  MoneyInKind,
  MoneyOutKind,
  MoneyProviderState,
} from "@/shared/api";

export type {
  OrderEntity,
  OrderItemEntity,
  OrderStatusHistoryEntity,
  UpdateOrderStatusDto,
  UpdateOrderDetailsDto,
  CreateManualOrderDto,
  ManualOrderItemDto,
  GuestContactDto,
  AddressDto,
  AdminOrderControllerFindAllParams,
  AdminOrderListResponse,
  AdminOrderResponseEnvelope,
  AdminOrderHistoryResponse,
  AdminOrderAllowedTransitions,
  AdminOrderAllowedTransitionsResponse,
  // TASK-484: the one-time buyer link — on the create response's `meta`, and as
  // the body of the issue-a-new-one endpoint.
  AdminOrderAccessLink,
  AdminOrderAccessLinkResponse,
  AdminOrderCreatedResponseEnvelope,
  // TASK-648: the typed delivery snapshot and the facets query.
  OrderShippingAddressEntity,
  AdminOrderControllerFacetsParams,
  // R2: the money payload and its write bodies.
  OrderMoneyEntity,
  OrderMoneyEntryEntity,
  OrderMoneyRefundablePaymentEntity,
  OrderMoneyReturnEntity,
  AdminOrderMoneyResponse,
  RecordMoneyInDto,
  RecordMoneyOutDto,
  MoneyCorrectionDto,
  // TASK-2048: «Створити копію».
  OrderCopyDraftEntity,
  OrderCopyDraftDroppedEntity,
  AdminOrderCopyDraftResponse,
  // TASK-2050: the body of «Відмова / не забрав».
  RefuseParcelDto,
} from "@/shared/api";

export {
  orderStatusBadgeVariant,
  paymentStatusBadgeVariant,
} from "./status-badge";

export {
  orderHeadlineStatusLabel,
  orderStatusLabel,
  orderStatusLabelFor,
  paymentStatusLabel,
  orderPaymentStatusLabel,
} from "./status-label";

export { isPreShipmentStatus } from "./is-pre-shipment-status";

// TASK-470 / 471 / 472: the derived marks of B-1, computed identically for the
// list row and the order card so the two can never flag different orders.
export { orderDerivedMarks, minutesUntil } from "./order-marks";
export type { OrderMark, OrderMarkKind, OrderMarkSource } from "./order-marks";

export {
  historyActorLabel,
  historyChangeLabel,
  historyNoteLabel,
  isRefusedPaymentEvent,
} from "./history-label";

// TASK-1038 (wave 198): «#7C1E9A42» — the one way an order is named on screen.
export { formatOrderNumber } from "./lib/format-order-number";
// TASK-1977: card ↔ list links that keep the list's filters.
export { orderCardHref, orderListHref } from "./lib/order-list-href";
// TASK-1972: the colleague's version, fetched after an edit was refused as stale.
export { fetchFreshOrder } from "./lib/fetch-fresh-order";
export { OrderNumber, type OrderNumberProps } from "./ui/order-number";
// TASK-2050: the refusal reasons, worded once for the dialog and the card.
export {
  ORDER_REFUSAL_REASONS,
  orderRefusalReasonLabel,
} from "./lib/refusal-reason";

// TASK-648: the delivery method and its snapshot, read one way for the registry
// row and the order card.
export {
  deliveryMethodLabel,
  deliverySnapshot,
  isShippingCostPending,
  npPaidAtBranch,
  orderDeliveryMethod,
} from "./lib/order-delivery";

// R2 (TASK-1967 / 1807 / 2047): how the money journal reads, and what a refused
// money write means to an operator.
export {
  checkMoneyAmount,
  isPendingProviderRefund,
  isReversibleEntry,
  manualInKinds,
  moneyDueText,
  moneyKindLabel,
  payoutKindLabel,
  receiptKindLabel,
  returnPayoutDueKop,
} from "./lib/order-money";
export {
  ORDER_MONEY_ERROR,
  isOrderStaleError,
  moneyRefusalNeedsRefetch,
  moneyWriteErrorMessage,
  placeMoneyRefusal,
  type MoneyField,
} from "./lib/order-money-error";
