// Category entity — domain types, API hooks, and query-key getters.
// Re-exports the Orval-generated admin-category client from the shared layer so
// the rest of the app depends on `@/entities/category` rather than reaching into
// `@/shared/api` directly.

export {
  useAdminCategoryControllerFindAllWithProductCount,
  useAdminCategoryControllerFindById,
  useAdminCategoryControllerCreate,
  useAdminCategoryControllerUpdate,
  useAdminCategoryControllerDeactivate,
  useAdminCategoryControllerActivate,
  useAdminCategoryControllerReorder,
  useAdminCategoryControllerSetStatusMany,
  // TASK-655: delete a subtree, moving its products (TASK-652/654).
  useAdminCategoryControllerDelete,
  useCategoryControllerGetAdminTree,
  useCategoryControllerGetCategoryTree,
  // Wave 198 (TASK-1087): the PUBLIC read by slug — 404 for a hidden category,
  // which is exactly what «Категорія показується» on the product overview asks.
  useCategoryControllerFindBySlug,
  getAdminCategoryControllerFindAllWithProductCountQueryKey,
  getAdminCategoryControllerFindByIdQueryKey,
  getCategoryControllerGetAdminTreeQueryKey,
  getCategoryControllerGetAdminTreeQueryOptions,
  getCategoryControllerGetCategoryTreeQueryKey,
} from "@/shared/api";

export {
  flattenAdminCategoryTree,
  type CategoryTreeItem,
} from "./lib/flatten-admin-tree";

export { categoryNamesById } from "./lib/category-names";

// TASK-2537: the category past the cache, for a save refused as stale.
export { fetchFreshCategory } from "./lib/fetch-fresh-category";

// TASK-1956: the assignable icon keys and their admin labels.
export {
  CATEGORY_ICON_KEYS,
  categoryIconLabel,
  isCategoryIconKey,
  type CategoryIconKey,
} from "./model/category-icons";

export type {
  CategoryEntity,
  CategoryWithCountEntity,
  CreateCategoryDto,
  UpdateCategoryDto,
  AdminCategoryControllerFindAllWithProductCountParams,
  AdminCategoryListResponse,
  AdminCategoryTreeNodeEntity,
  AdminCategoryTreeResponse,
  ReorderCategoriesDto,
  ReorderGroupDto,
  BulkCategoryStatusDto,
  AdminCategoryDetailEntity,
  CategoryDeletionImpactEntity,
  // TASK-1775: what a delete did — the target's id and the real counts.
  CategoryDeletionResultEntity,
  DeleteCategoryDto,
} from "@/shared/api";
