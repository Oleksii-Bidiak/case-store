import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminReturnControllerFindByIdQueryOptions,
  type ReturnEntity,
} from "@/shared/api";

/**
 * The return as the server holds it NOW — for a return write refused as stale
 * (409 `STALE_WRITE`, TASK-2537). The twin of `fetchFreshOrder`: `fetchQuery`
 * hands the colleague's version back, and going through the detail query's own
 * key moves the cache the return page reads. `staleTime: 0` is mandatory — the
 * global staleTime would otherwise return the very version that was refused.
 */
export async function fetchFreshReturn(
  queryClient: QueryClient,
  returnId: string,
): Promise<ReturnEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminReturnControllerFindByIdQueryOptions(returnId),
    staleTime: 0,
  });
  return response.data;
}
