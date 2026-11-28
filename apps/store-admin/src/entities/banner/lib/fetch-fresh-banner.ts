import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminBannerControllerFindByIdQueryOptions,
  type BannerEntity,
} from "@/shared/api";

/**
 * The banner as the server holds it NOW — for a save refused as stale (409
 * `STALE_WRITE`, TASK-2537). Through the detail query's own key, so the edit
 * screen follows; `staleTime: 0` is mandatory — the global staleTime would
 * otherwise hand back the very version that was refused.
 */
export async function fetchFreshBanner(
  queryClient: QueryClient,
  id: string,
): Promise<BannerEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminBannerControllerFindByIdQueryOptions(id),
    staleTime: 0,
  });
  return response.data;
}
