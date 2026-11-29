// Device entity — domain types, API hooks, and query-key getters (TASK-190).
// Re-exports the Orval-generated device client (public + admin) from the shared
// layer so the rest of the admin app depends on `@/entities/device`.

export {
  // Public taxonomy (used by the product-form compat multiselect cascade).
  useDeviceControllerFindBrands,
  useDeviceControllerFindModels,
  getDeviceControllerFindBrandsQueryKey,
  getDeviceControllerFindModelsQueryKey,
  // Admin CRUD — device brands.
  useAdminDeviceControllerFindBrands,
  useAdminDeviceControllerFindBrandById,
  useAdminDeviceControllerCreateBrand,
  useAdminDeviceControllerUpdateBrand,
  useAdminDeviceControllerActivateBrand,
  useAdminDeviceControllerDeactivateBrand,
  useAdminDeviceControllerReorderBrands,
  getAdminDeviceControllerFindBrandsQueryKey,
  getAdminDeviceControllerFindBrandsQueryOptions,
  getAdminDeviceControllerFindBrandByIdQueryKey,
  // Admin CRUD — device models.
  useAdminDeviceControllerFindModels,
  useAdminDeviceControllerFindModelById,
  useAdminDeviceControllerCreateModel,
  useAdminDeviceControllerUpdateModel,
  useAdminDeviceControllerActivateModel,
  useAdminDeviceControllerDeactivateModel,
  getAdminDeviceControllerFindModelsQueryKey,
  getAdminDeviceControllerFindModelByIdQueryKey,
  // Product compat writes (used by the product form).
  useProductControllerUpdateDeviceCompat,
  useProductControllerUpdateGroupDeviceCompat,
  // Live compatibility landing pages (wave 198, TASK-1082).
  useCatalogLandingControllerFindCompatPages,
  // Device-side compat (TASK-1955): bulk add/remove/replace and model coverage.
  useAdminDeviceCompatControllerBulkUpdateCompat,
  useAdminDeviceCompatControllerGetModelCoverage,
  getAdminDeviceCompatControllerGetModelCoverageQueryKey,
} from "@/shared/api";

export { useLiveCompatPages } from "./model/use-live-compat-pages";

// TASK-2537: a device brand / model past the cache, for a stale save.
export {
  fetchFreshDeviceBrand,
  fetchFreshDeviceModel,
} from "./lib/fetch-fresh-device";

export type {
  DeviceBrandEntity,
  DeviceModelEntity,
  // The light public list item (TASK-702) — what `useDeviceControllerFindModels` returns.
  DeviceModelListItemEntity,
  DeviceBrandListResponse,
  DeviceModelListResponse,
  AdminDeviceBrandListResponse,
  AdminDeviceModelListResponse,
  ReorderDeviceBrandsDto,
  CreateDeviceBrandDto,
  UpdateDeviceBrandDto,
  CreateDeviceModelDto,
  UpdateDeviceModelDto,
  SetDeviceCompatDto,
  ProductCompatibleDeviceEntity,
  AdminDeviceControllerFindModelsParams,
  CompatLandingPageEntity,
  DeviceControllerFindModelsParams,
  BulkCompatMode,
  BulkDeviceCompatDto,
  BulkDeviceCompatResponse,
  DeviceModelCoverageEntity,
  CoverageCategoryEntity,
  CoverageSiblingEntity,
  CoverageSuspectEntity,
} from "@/shared/api";
