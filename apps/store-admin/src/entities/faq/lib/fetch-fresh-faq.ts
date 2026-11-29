import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminFaqControllerFindByIdQueryOptions,
  type FaqItemEntity,
} from "@/shared/api";

/**
 * The FAQ item as the server holds it NOW — for a save refused as stale (409
 * `STALE_WRITE`, TASK-2537). Through the detail query's own key; `staleTime:
 * 0` is mandatory — the global staleTime would otherwise hand back the very
 * version that was refused.
 */
export async function fetchFreshFaqItem(
  queryClient: QueryClient,
  id: string,
): Promise<FaqItemEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminFaqControllerFindByIdQueryOptions(id),
    staleTime: 0,
  });
  return response.data;
}
