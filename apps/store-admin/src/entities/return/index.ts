// Return (RMA) entity — domain types, API hooks and query-key getters (TASK-340).
// Re-exports the Orval-generated admin-returns client from the shared layer so
// the rest of the app depends on `@/entities/return` rather than reaching into
// `@/shared/api` directly.

export {
  useAdminReturnControllerFindAll,
  useAdminReturnControllerFindById,
  useAdminReturnControllerResolve,
  // R2 A3 (TASK-2046): «Зменшити» the amount owed back — reduce-only, a reason.
  useAdminReturnControllerReduceCredit,
  getAdminReturnControllerFindAllQueryKey,
  getAdminReturnControllerFindByIdQueryKey,
  // TASK-469 — the admin door onto a return, hung off the ORDER path. The read
  // answers "is there a return on this order yet?", which is the question the
  // REFUNDED dialog asks before offering to create one; the customer-facing twin
  // cannot answer it for an operator, being scoped to the caller's own orders.
  useAdminOrderReturnControllerFindForOrder,
  useAdminOrderReturnControllerCreate,
  getAdminOrderReturnControllerFindForOrderQueryKey,
  // Status enum value object (filters, badge mapping, the resolve picker).
  ReturnEntityStatus,
  // TASK-2044 (B-12 §1.1) — the decision is its own write, with a reason the
  // customer sees, an author and a history.
  useAdminReturnControllerDecide,
  ReturnDecision,
  ReturnOutcome,
  ReturnChannel,
  // TASK-2045 (B-12 §1.7) — a repair, step by step, under a REPAIR decision.
  useAdminReturnControllerAddRepairStep,
  ReturnRepairStep,
  RepairResult,
  // TASK-2049 («Заміна із заліком») — the create form's prefill for a
  // replacement order: the returned lines and what the return offsets.
  useAdminReturnControllerGetReplacementDraft,
} from "@/shared/api";

export type {
  ReturnEntity,
  ReturnItemEntity,
  ReturnDecisionEventEntity,
  ReturnActorEntity,
  DecideReturnDto,
  ReturnRepairStepEntity,
  AddRepairStepDto,
  ResolveReturnDto,
  ReduceReturnCreditDto,
  CreateReturnDto,
  ReturnItemDto,
  AdminReturnControllerFindAllParams,
  AdminReturnListResponse,
  AdminReturnResponseEnvelope,
} from "@/shared/api";

export { returnStatusLabel } from "./status-label";
export { returnStatusBadgeVariant } from "./status-badge";
export {
  allowedReturnTransitions,
  availableDecisions,
  nextResolveStep,
  RESTOCK_ON_STATUS,
} from "./transitions";
export {
  returnDecisionLabel,
  returnOutcomeLabel,
  returnReasonHeading,
} from "./decision-label";
// TASK-1966 — every RETURN_* refusal as a sentence the operator can act on.
export {
  RETURN_ERROR_CODE,
  returnRefusalOf,
  returnRemainingOf,
  type ReturnErrorCode,
  type ReturnRefusal,
} from "./model/return-error";
// R2 (TASK-2046): what the lines coming back are worth, in integer kopecks.
export { returnLinesValueKop } from "./model/return-value";
// TASK-1963 — what is still returnable on an order (REJECTED frees units).
export {
  clampQuantity,
  returnableLines,
  type ExistingReturn,
  type OrderLine,
  type ReturnableLine,
} from "./model/returnable-units";
// TASK-2537 — the return past the cache, after a write refused as stale.
export { fetchFreshReturn } from "./lib/fetch-fresh-return";
