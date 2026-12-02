// Dashboard entity — domain types, API hook, and query-key getter.
// Re-exports the Orval-generated admin-dashboard client from the shared layer
// so widgets depend on `@/entities/dashboard` rather than reaching into
// `@/shared/api` directly.

export {
  useAdminDashboardControllerGetSummary,
  getAdminDashboardControllerGetSummaryQueryKey,
  useAdminDashboardControllerGetNeedsAction,
  getAdminDashboardControllerGetNeedsActionQueryKey,
  // TASK-2528 — «Запуск магазину» (owner and admins).
  useAdminLaunchChecklistControllerGet,
  getAdminLaunchChecklistControllerGetQueryKey,
  useAdminLaunchChecklistControllerSetHidden,
} from "@/shared/api";

export type {
  DashboardSummaryResponse,
  RevenueMetricsDto,
  OrderMetricsDto,
  UserMetricsDto,
  CustomerMetricsDto,
  ProductMetricsDto,
  InventoryMetricsDto,
  DailyDataPointDto,
  TopProductDto,
  LowStockProductDto,
  OrderStatusCountDto,
  NeedsActionDto,
  NeedsActionResponse,
  OperationsMetricsDto,
  LaunchChecklistDto,
  LaunchChecklistResponse,
  LaunchChecklistStepsDto,
} from "@/shared/api";
