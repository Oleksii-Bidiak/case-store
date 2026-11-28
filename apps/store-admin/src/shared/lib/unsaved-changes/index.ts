// Client-only (TASK-2538): import from "@/shared/lib/unsaved-changes", never
// through the `shared/lib` barrel — like `use-debounced-callback` (forms.md
// Rule 3), a "use client" module there would split the module graph.
export {
  UnsavedChangesProvider,
  useAllowNextNavigation,
  useDirtyDialogGuard,
  useGuardedNavigate,
  useUnsavedChangesGuard,
  type GuardedTarget,
} from "./unsaved-changes";
export { guardedLinkHref } from "./guarded-link-href";
