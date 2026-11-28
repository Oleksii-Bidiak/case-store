import type { QueryClient } from "@tanstack/react-query";
import {
  getProductGroupControllerFindByIdQueryOptions,
  type ProductGroupDetailEntity,
} from "@/shared/api";

/**
 * The group as the server holds it NOW — for a save refused as stale (409
 * `STALE_WRITE`, TASK-2537). Through the detail query's own key, so the edit
 * page's cache moves too; `staleTime: 0` is mandatory — the global staleTime
 * would otherwise hand back the very version that was refused.
 */
export async function fetchFreshProductGroup(
  queryClient: QueryClient,
  groupId: string,
): Promise<ProductGroupDetailEntity> {
  const response = await queryClient.fetchQuery({
    ...getProductGroupControllerFindByIdQueryOptions(groupId),
    staleTime: 0,
  });
  return response.data;
}
