import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminCategoryControllerFindByIdQueryOptions,
  type AdminCategoryDetailEntity,
} from "@/shared/api";

/**
 * The category as the server holds it NOW — for a save refused as stale (409
 * `STALE_WRITE`, TASK-2537). Through the detail query's own key, so the edit
 * page's cache moves too; `staleTime: 0` is mandatory — the global staleTime
 * would otherwise hand back the very version that was refused.
 */
export async function fetchFreshCategory(
  queryClient: QueryClient,
  categoryId: string,
): Promise<AdminCategoryDetailEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminCategoryControllerFindByIdQueryOptions(categoryId),
    staleTime: 0,
  });
  return response.data;
}
