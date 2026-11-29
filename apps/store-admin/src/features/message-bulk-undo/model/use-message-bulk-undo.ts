"use client";

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getAdminContactListQueryKey,
  getAdminContactUnreadCountQueryKey,
  useAdminContactUpdateStatusMany,
  type BulkContactMessageStatusDtoStatus,
} from "@/entities/contact";
import {
  buildBulkUndoPlan,
  useBulkUndo,
  type BulkUndoApi,
  type BulkUndoPlan,
} from "@/shared/lib/bulk-undo";
import { dict } from "@/shared/config";

const t = dict.messages.bulk;

type Status = BulkContactMessageStatusDtoStatus;

/** The fields of an inbox row the snapshot reads. */
export interface MessageBulkUndoRow {
  id: string;
  status: Status;
}

export interface MessageBulkUndoApi extends Omit<
  BulkUndoApi<BulkUndoPlan<Status>>,
  "prepare"
> {
  /**
   * Snapshot each selected message's own status right before the bulk write.
   * Call it on every attempt — a failed write is never committed.
   */
  prepare: (
    ids: readonly string[],
    rows: readonly MessageBulkUndoRow[],
    status: Status,
  ) => void;
}

/**
 * «Скасувати останню масову дію» for the inbox's bulk status change
 * (TASK-2539), on the shared `useBulkUndo`: not atomic, last action only, for
 * `UNDO_WINDOW_MS` — see there.
 *
 * The replay goes through the same `PATCH /contact/admin/status`, once per
 * previous status, so every message returns to ITS OWN status — a NEW message
 * marked read comes back NEW, and the unread badge with it. Both the list and
 * the unread-count query are invalidated once the replay settles, exactly as
 * the forward write does.
 */
export function useMessageBulkUndo(): MessageBulkUndoApi {
  const queryClient = useQueryClient();
  const mutation = useAdminContactUpdateStatusMany();

  const core = useBulkUndo<Status>({
    texts: {
      announceUndoAvailable: t.announceUndoAvailable,
      undoLabel: dict.common.registry.undoLabel,
      announceUndoing: t.announceUndoing,
      announceUndone: t.announceUndone,
      announceUndoFailed: t.announceUndoFailed,
      announceUndoMissing: dict.common.registry.undoMissing,
    },
    runStep: async (status, ids) => {
      await mutation.mutateAsync({ data: { ids, status } });
      return 0;
    },
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: getAdminContactListQueryKey(),
      });
      void queryClient.invalidateQueries({
        queryKey: getAdminContactUnreadCountQueryKey(),
      });
    },
  });

  const { prepare: preparePlan } = core;
  const prepare = useCallback(
    (
      ids: readonly string[],
      rows: readonly MessageBulkUndoRow[],
      status: Status,
    ) => {
      preparePlan(buildBulkUndoPlan(ids, rows, (row) => row.status, status));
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
