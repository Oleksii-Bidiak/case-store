import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminGetSearchSynonymsQueryOptions,
  type SearchSynonymsEntity,
} from "@/shared/api";

/**
 * The synonym list as the server holds it NOW — for a save refused as stale
 * (409 `STALE_WRITE`, TASK-2537). Through the list query's own key, so the
 * settings page's cache moves too; `staleTime: 0` is mandatory — the global
 * staleTime would otherwise hand back the very version that was refused.
 */
export async function fetchFreshSearchSynonyms(
  queryClient: QueryClient,
): Promise<SearchSynonymsEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminGetSearchSynonymsQueryOptions(),
    staleTime: 0,
  });
  return response.data;
}
