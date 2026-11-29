import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminHomeBlockControllerFindAllQueryKey,
  getAdminHomeBlockControllerFindByIdQueryOptions,
  type AdminHomeBlockListResponse,
  type HomeBlockEntity,
} from "@/shared/api";

/**
 * Put one block, as the server answered it, into the «Головна» list cache
 * (TASK-2537). Every dialog over the list is opened with a row of that list,
 * so the next edit of the block — its tabs again, «Запланувати показ…» — must
 * start from the `updatedAt` this write produced, not the one it replaced:
 * an invalidate alone leaves a window in which the row still carries the old
 * token and the next save refuses itself.
 */
export function putHomeBlockInList(
  queryClient: QueryClient,
  block: HomeBlockEntity,
): void {
  queryClient.setQueryData<AdminHomeBlockListResponse>(
    getAdminHomeBlockControllerFindAllQueryKey(),
    (old) =>
      old
        ? {
            ...old,
            data: old.data.map((row) => (row.id === block.id ? block : row)),
          }
        : old,
  );
}

/**
 * The block as the server holds it NOW — for a save refused as stale (409
 * `STALE_WRITE`, TASK-2537). `staleTime: 0` is mandatory: the global
 * staleTime would otherwise hand back the very version that was refused. The
 * list row follows too.
 */
export async function fetchFreshHomeBlock(
  queryClient: QueryClient,
  id: string,
): Promise<HomeBlockEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminHomeBlockControllerFindByIdQueryOptions(id),
    staleTime: 0,
  });
  putHomeBlockInList(queryClient, response.data);
  return response.data;
}
