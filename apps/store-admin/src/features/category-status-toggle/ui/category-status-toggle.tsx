"use client";

import { useRef, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { StatusToggleButton } from "@/shared/ui/status-toggle-button";
import { dict } from "@/shared/config";
import { whenReorderSettled } from "@/shared/lib/reorder-lock";
import { isStaleWriteError } from "@/shared/lib";
import { toast } from "@/shared/ui/toast";
import {
  getAdminCategoryControllerFindAllWithProductCountQueryKey,
  getCategoryControllerGetAdminTreeQueryKey,
  useAdminCategoryControllerActivate,
  useAdminCategoryControllerDeactivate,
} from "@/entities/category";
import { useStatusToggle } from "@/features/bulk-status";

export interface UseCategoryStatusToggleOptions {
  categoryId: string;
  isActive: boolean;
  /** The category's `updatedAt` as the tree shows it (TASK-2673, Rule 8d). */
  updatedAt: string;
  /** Row name — only needed for the blast-radius confirmation copy. */
  name?: string;
  /**
   * How many descendants this category has, computed from the tree ALREADY in
   * memory (no extra request). `0` (a leaf) ⇒ NO confirmation at all.
   */
  descendantCount?: number;
  /** Called when the operator cancels the confirmation — restores focus (§7.5). */
  onCancel?: () => void;
}

export interface CategoryStatusToggleApi {
  toggle: () => void;
  isPending: boolean;
  /** The blast-radius prompt (TASK-812) — render once in the caller's JSX. */
  confirmDialog: ReactNode;
}

/**
 * Activate/deactivate a category, with the mandatory blast-radius warning
 * (plan 158 §3.11).
 *
 * The mechanism is BINDING: a confirmation BEFORE the write — an AlertDialog
 * since TASK-812 (`window.confirm` before it), NOT a toast. A toast fires AFTER
 * the write and therefore cannot satisfy "state the blast radius BEFORE it
 * commits". `findCategoryTree` filters `isActive` at EVERY level, so
 * deactivating a parent hides its still-ACTIVE children from the storefront —
 * and the tree UI puts those children right on screen, making the operator MORE
 * likely to believe they are unaffected.
 *
 * Cancel ⇒ ZERO mutation calls. A LEAF shows no confirmation at all.
 *
 * Exported as a hook as well as a button so the per-row "Дії" menu
 * (`features/category-tree-row-actions`) routes its Активувати/Деактивувати item
 * through the SAME blast-radius guard instead of re-deriving it. A hook caller
 * must render the returned `confirmDialog`.
 */
export function useCategoryStatusToggle({
  categoryId,
  isActive,
  updatedAt,
  name = "",
  descendantCount = 0,
  onCancel,
}: UseCategoryStatusToggleOptions): CategoryStatusToggleApi {
  const queryClient = useQueryClient();
  const activate = useAdminCategoryControllerActivate();
  const deactivate = useAdminCategoryControllerDeactivate();

  const refetchTree = async (): Promise<void> => {
    // §3.11: NOTHING invalidates the admin-tree query key today, so a
    // status toggle would leave the treegrid stale until a hard reload.
    // Deferred while a reorder PATCH is in flight: refetching mid-move
    // pulls the PRE-move server tree in under the optimistic override.
    // TASK-2673: deferred, not skipped — skipping left the row on the
    // version its own toggle replaced (a false 409 on the next click) and
    // a stale toast claiming a re-read that never happened.
    // Keyed by resource (TASK-295): a banner or brand reorder elsewhere in
    // the app must NOT defer the category tree's invalidation.
    await whenReorderSettled("categories");
    await queryClient.invalidateQueries({
      queryKey: getCategoryControllerGetAdminTreeQueryKey(),
    });
  };

  return useStatusToggle({
    id: categoryId,
    isActive,
    expectedUpdatedAt: updatedAt,
    activate,
    deactivate,
    confirmDeactivate:
      descendantCount > 0
        ? {
            description: dict.categories.tree.deactivateConfirm(
              name,
              descendantCount,
            ),
            // Wave 198: the same verb the row's badge and menu use.
            confirmLabel: dict.categories.tree.hideConfirm,
            destructive: true,
          }
        : null,
    onCancel,
    onWritten: () => {
      void queryClient.invalidateQueries({
        queryKey: getAdminCategoryControllerFindAllWithProductCountQueryKey(),
      });
      // TASK-2673: awaited — the toggle stays disabled until the tree carries
      // the new `updatedAt`, so a second click cannot send the replaced one.
      return refetchTree();
    },
    // TASK-2673 (forms.md Rule 8d): a colleague changed the category since the
    // tree loaded → re-read it and say so. Any other failure says so too — it
    // used to fail silently.
    onFailed: (_next, error) => {
      if (isStaleWriteError(error)) {
        toast.error(dict.categories.toastStatusStale);
        return refetchTree();
      }
      toast.error(dict.categories.toastStatusFailed);
    },
  });
}

export interface CategoryStatusToggleProps {
  categoryId: string;
  isActive: boolean;
  updatedAt: string;
  name?: string;
  descendantCount?: number;
}

/**
 * One-click activate/deactivate control rendered in the category tree.
 * Cancelling the blast-radius confirmation returns focus to THIS button (§7.5).
 */
export function CategoryStatusToggle({
  categoryId,
  isActive,
  updatedAt,
  name,
  descendantCount,
}: CategoryStatusToggleProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);

  const { toggle, isPending, confirmDialog } = useCategoryStatusToggle({
    categoryId,
    isActive,
    updatedAt,
    name,
    descendantCount,
    onCancel: () => buttonRef.current?.focus(),
  });

  return (
    <>
      <StatusToggleButton
        ref={buttonRef}
        isActive={isActive}
        isPending={isPending}
        onToggle={toggle}
        activateLabel={dict.statusToggle.categoryActivate}
        deactivateLabel={dict.statusToggle.categoryDeactivate}
      />
      {confirmDialog}
    </>
  );
}
