// Page entity — domain types, API hooks, and query-key getters.
// Re-exports the Orval-generated page client from the shared layer so the rest
// of the app depends on `@/entities/page` rather than reaching into
// `@/shared/api` directly.

export {
  useAdminPageControllerFindAll,
  useAdminPageControllerFindById,
  useAdminPageControllerCreate,
  useAdminPageControllerUpdate,
  useAdminPageControllerPublish,
  useAdminPageControllerUnpublish,
  useAdminPageControllerDelete,
  getAdminPageControllerFindAllQueryKey,
  getAdminPageControllerFindByIdQueryKey,
} from "@/shared/api";

// TASK-435 — `kind` (LEGAL / INFO / HUB) is a value, not just a type: the tabs,
// the row badge and the form's picker all enumerate it.
export { PageEntityKind } from "@/shared/api";

// TASK-2537: the page past the cache after a stale save.
export { fetchFreshPage } from "./lib/fetch-fresh-page";

export type {
  PageEntity,
  CreatePageDto,
  UpdatePageDto,
  AdminPageControllerFindAllParams,
  AdminPageListResponse,
} from "@/shared/api";
