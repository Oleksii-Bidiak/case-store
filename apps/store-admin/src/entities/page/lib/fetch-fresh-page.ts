import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminPageControllerFindByIdQueryOptions,
  type PageEntity,
} from "@/shared/api";

/**
 * The page as the server holds it NOW — for a save refused as stale (409
 * `STALE_WRITE`, TASK-2537). Through the detail query's own key, so the edit
 * screen follows; `staleTime: 0` is mandatory — the global staleTime would
 * otherwise hand back the very version that was refused.
 */
export async function fetchFreshPage(
  queryClient: QueryClient,
  id: string,
): Promise<PageEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminPageControllerFindByIdQueryOptions(id),
    staleTime: 0,
  });
  return response.data;
}
