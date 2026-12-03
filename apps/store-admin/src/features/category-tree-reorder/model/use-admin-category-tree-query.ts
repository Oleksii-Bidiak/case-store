"use client";

import { useCallback, useRef } from "react";
import {
  useCategoryControllerGetAdminTree,
  type AdminCategoryTreeResponse,
} from "@/entities/category";
import type { ErrorType } from "@/shared/api";
import { isReorderInFlight } from "@/shared/lib/reorder-lock";

/**
 * The treegrid's read query, with window-focus refetches allowed only while no
 * move is in progress (plan 158 §5, TASK-291-I, TASK-2690).
 *
 * A refetch that lands in the middle of a move would replace the tree under an
 * in-flight PATCH's optimistic override, under a half-finished keyboard
 * move-mode preview, under a pointer drag or under the open «Перемістити в…»
 * dialog, and the operator would watch rows jump. So `isBusy()` is asked at
 * the moment of the focus event: busy → no refetch; idle → the tree is re-read
 * like any other screen. The same answer gates the background re-reads of
 * TASK-2540 (another tab's write, a return to the tab) — see
 * `refetchesInBackground`.
 *
 * A refetch refused while busy is remembered, and `catchUp()` — called by the
 * owner once it is idle again — makes it then, once. A move cancelled after
 * another tab wrote would otherwise leave the tree stale until the next write
 * or the 5-minute staleness.
 *
 * `isBusy` is a callback, not a value, because it must be read when the event
 * fires, not when the observer was last rendered.
 */
export function useAdminCategoryTreeQuery(isBusy: () => boolean) {
  const skippedRef = useRef(false);

  const query = useCategoryControllerGetAdminTree<
    AdminCategoryTreeResponse,
    ErrorType<void>
  >({
    query: {
      refetchOnWindowFocus: () => {
        if (!isBusy()) return true;
        skippedRef.current = true;
        return false;
      },
    },
  });

  const { refetch } = query;
  const catchUp = useCallback(() => {
    // A drop starts its PATCH in the same tick the drag ends, before
    // `isPending` shows it: the flag is kept, and the next idle moment (the
    // PATCH settled) makes the re-read.
    if (!skippedRef.current || isBusy() || isReorderInFlight("categories")) {
      return;
    }
    skippedRef.current = false;
    void refetch();
  }, [isBusy, refetch]);

  return { query, catchUp };
}
