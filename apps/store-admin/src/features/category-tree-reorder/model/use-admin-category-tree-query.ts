"use client";

import {
  useCategoryControllerGetAdminTree,
  type AdminCategoryTreeResponse,
} from "@/entities/category";
import type { ErrorType } from "@/shared/api";

/**
 * The treegrid's read query, with window-focus refetches allowed only while no
 * move is in progress (plan 158 §5, TASK-291-I, TASK-2690).
 *
 * A refetch that lands in the middle of a move would replace the tree under an
 * in-flight PATCH's optimistic override, under a half-finished keyboard
 * move-mode preview or under the open «Перемістити в…» dialog, and the operator
 * would watch rows jump. So `isBusy()` is asked at the moment of the focus
 * event: busy → no refetch; idle → the tree is re-read like any other screen.
 * The same answer gates the background re-reads of TASK-2540 (another tab's
 * write, a return to the tab) — see `refetchesInBackground`. A refetch skipped
 * while busy is not lost: every writer (reorder included) invalidates the tree
 * when it lands.
 *
 * `isBusy` is a callback, not a value, because it must be read when the event
 * fires, not when the observer was last rendered.
 */
export function useAdminCategoryTreeQuery(isBusy: () => boolean) {
  return useCategoryControllerGetAdminTree<
    AdminCategoryTreeResponse,
    ErrorType<void>
  >({
    query: { refetchOnWindowFocus: () => !isBusy() },
  });
}
