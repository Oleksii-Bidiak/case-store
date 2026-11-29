import type { QueryClient } from "@tanstack/react-query";
import {
  getProductControllerAdminFindAllQueryKey,
  getProductControllerFindByIdQueryKey,
} from "@/shared/api";

/**
 * After a bulk write (or its undo): the admin list AND the card of every
 * written product (TASK-2532). Evicting only the list left an open product card
 * showing the old group/status/colour until a reload. Safe for an open edit
 * form: it is seeded with `values` + `keepDirtyValues` and guarded by
 * `useStaleWriteGuard`, so a refetch never drops the operator's draft.
 */
export function invalidateProductCards(
  queryClient: QueryClient,
  ids: readonly string[],
): void {
  void queryClient.invalidateQueries({
    queryKey: getProductControllerAdminFindAllQueryKey(),
  });
  for (const id of new Set(ids)) {
    void queryClient.invalidateQueries({
      queryKey: getProductControllerFindByIdQueryKey(id),
    });
  }
}
