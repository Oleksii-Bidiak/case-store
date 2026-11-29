import type { QueryClient } from "@tanstack/react-query";
import {
  getBrandControllerFindByIdQueryOptions,
  type BrandEntity,
} from "@/shared/api";

/**
 * The brand as the server holds it NOW — for a save refused as stale (409
 * `STALE_WRITE`, TASK-2537). Through the detail query's own key, so the edit
 * page's cache moves too; `staleTime: 0` is mandatory — the global staleTime
 * would otherwise hand back the very version that was refused.
 */
export async function fetchFreshBrand(
  queryClient: QueryClient,
  brandId: string,
): Promise<BrandEntity> {
  const response = await queryClient.fetchQuery({
    ...getBrandControllerFindByIdQueryOptions(brandId),
    staleTime: 0,
  });
  return response.data;
}
