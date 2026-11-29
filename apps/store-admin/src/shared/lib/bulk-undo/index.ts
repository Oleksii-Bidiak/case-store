// «Скасувати останню масову дію» for every registry (TASK-837 → TASK-2539).
// Not re-exported from `@/shared/lib`: the hooks pull in `shared/ui`, and the
// lib barrel is imported by `shared/ui` itself.
export {
  buildBulkUndoPlan,
  countPlanIds,
  planIds,
  withoutIds,
  type BulkUndoPlan,
  type BulkUndoStep,
} from "./bulk-undo-plan";
export {
  useBulkUndo,
  type BulkUndoApi,
  type BulkUndoTexts,
  type UseBulkUndoOptions,
} from "./use-bulk-undo";
export {
  useRegistryUndoOffer,
  type RegistryUndoOffer,
  type UseRegistryUndoOfferOptions,
} from "./use-registry-undo-offer";
