"use client";

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getAdminCategoryControllerFindAllWithProductCountQueryKey,
  getAdminCategoryControllerFindByIdQueryKey,
  getCategoryControllerGetAdminTreeQueryKey,
  useAdminCategoryControllerSetStatusMany,
} from "@/entities/category";
import {
  buildBulkUndoPlan,
  planIds,
  useBulkUndo,
  type BulkUndoApi,
  type BulkUndoPlan,
} from "@/shared/lib/bulk-undo";
import { dict } from "@/shared/config";

const t = dict.categories.tree.bulk;

/** The fields of a tree row the snapshot reads. */
export interface CategoryBulkUndoRow {
  id: string;
  isActive: boolean;
}

export interface CategoryBulkUndoApi extends Omit<
  BulkUndoApi<BulkUndoPlan<boolean>>,
  "prepare"
> {
  /**
   * Snapshot each selected category's own `isActive` right before the bulk
   * write. Call it on every attempt — a cancelled write is never committed.
   */
  prepare: (
    ids: readonly string[],
    rows: readonly CategoryBulkUndoRow[],
    isActive: boolean,
  ) => void;
}

/**
 * «Скасувати останню масову дію» for the category tree's bulk show / hide
 * (TASK-2539), on the shared `useBulkUndo`: not atomic, last action only, for
 * `UNDO_WINDOW_MS` — see there.
 *
 * The replay goes through the same `PATCH /admin/categories/status`, once per
 * previous value, so each category returns to ITS OWN status: hiding a mix of
 * shown and hidden ones and undoing re-shows only those that were shown. No
 * cascade either way (the forward write has none).
 *
 * The endpoint answers with the whole refreshed tree, which goes straight into
 * the tree cache as each step lands; the with-product-count list and the cards
 * of the touched categories are invalidated once the replay settles.
 */
export function useCategoryBulkUndo(): CategoryBulkUndoApi {
  const queryClient = useQueryClient();
  const mutation = useAdminCategoryControllerSetStatusMany();

  const core = useBulkUndo<boolean>({
    texts: {
      announceUndoAvailable: t.announceUndoAvailable,
      undoLabel: dict.common.registry.undoLabel,
      announceUndoing: t.announceUndoing,
      announceUndone: t.announceUndone,
      announceUndoFailed: t.announceUndoFailed,
      announceUndoMissing: dict.common.registry.undoMissing,
    },
    runStep: async (isActive, ids) => {
      const response = await mutation.mutateAsync({ data: { ids, isActive } });
      queryClient.setQueryData(
        getCategoryControllerGetAdminTreeQueryKey(),
        response,
      );
      return 0;
    },
    onSettled: (plan) => {
      void queryClient.invalidateQueries({
        queryKey: getAdminCategoryControllerFindAllWithProductCountQueryKey(),
      });
      for (const id of planIds(plan)) {
        void queryClient.invalidateQueries({
          queryKey: getAdminCategoryControllerFindByIdQueryKey(id),
        });
      }
    },
  });

  const { prepare: preparePlan } = core;
  const prepare = useCallback(
    (
      ids: readonly string[],
      rows: readonly CategoryBulkUndoRow[],
      isActive: boolean,
    ) => {
      preparePlan(
        buildBulkUndoPlan(ids, rows, (row) => row.isActive, isActive),
      );
    },
    [preparePlan],
  );

  return {
    prepare,
    commit: core.commit,
    undo: core.undo,
    canUndo: core.canUndo,
    isPending: core.isPending,
  };
}
