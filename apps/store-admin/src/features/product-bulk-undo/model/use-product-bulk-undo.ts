"use client";

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  invalidateProductCards,
  skippedProductsMessage,
  useProductControllerSetStatusMany,
} from "@/entities/product";
import { invalidateProductGroupCards } from "@/entities/product-group";
import { toast } from "@/shared/ui/toast";
import {
  useProductControllerSetColorMany,
  useProductControllerSetGroupMany,
} from "@/shared/api";
import { planIds, useBulkUndo } from "@/shared/lib/bulk-undo";
import { dict } from "@/shared/config";
import {
  buildBulkUndoPlan,
  type BulkUndoKind,
  type BulkUndoPlan,
  type BulkUndoRow,
  type BulkUndoValue,
} from "./bulk-undo-plan";

const t = dict.products.bulk;

export interface ProductBulkUndoApi {
  /**
   * Snapshot the rows' current values right before a bulk write. Call it on
   * every attempt — a cancelled or failed write simply never gets `commit`ted.
   */
  prepare: <K extends BulkUndoKind>(
    kind: K,
    ids: readonly string[],
    rows: readonly BulkUndoRow[],
    nextValue: BulkUndoValue<K>,
  ) => void;
  /**
   * The write succeeded: offer its undo for `UNDO_WINDOW_MS`. Returns how many
   * products the offer would put back — `null` when nothing changed, so the
   * caller shows no «Скасувати» toast either (wave 198). `skippedIds` are
   * products the write left untouched (a bulk show's unready ones, TASK-2573):
   * they never changed, so the undo leaves them out.
   */
  commit: (skippedIds?: readonly string[]) => number | null;
  undo: () => void;
  /**
   * An undo is on offer (inside the window, not yet used). It does NOT know
   * about the caller's forward bulk writes — the caller must also gate on them
   * (`canUndo && !forwardPending`).
   */
  canUndo: boolean;
  isPending: boolean;
}

/**
 * «Скасувати» for the product list's bulk actions — activate / deactivate,
 * move-to-group and set-colour (TASK-837, AD-PROD-33). The mechanism — replay
 * per previous value, not atomic, last action only, `UNDO_WINDOW_MS` — is the
 * shared `useBulkUndo` (TASK-2539); this is the product adapter: which endpoint
 * each kind replays and what the replay must refresh.
 *
 * ── Product-specific limits (documented, not hidden) ─────────────────────────
 * - **Colour undo is lossy.** The snapshot reads the colour AXIS in
 *   `attributes`; the endpoint writes both the axis and the «Колір» spec. So a
 *   product whose spec and axis disagreed comes back with both equal to the
 *   axis value; the axis key may come back under the group's preferred spelling
 *   (`Колір` vs `color`); a colour the write added to the SELECT's option list
 *   stays there; and a colour definition the write had to create on a root
 *   category is not removed.
 * - **A group created for the move stays.** Undoing a move puts the products
 *   back in their previous groups; a group the move dialog created on the way
 *   is not deleted (it is simply left empty).
 * - **Re-showing skips unready products** (TASK-2573): undoing a bulk HIDE goes
 *   through the same show endpoint, which leaves unready products hidden — the
 *   toast names them and the announcement counts only what came back.
 *
 * Every replay refreshes the list AND the open cards of the products it touched
 * (and, for a move, the group cards) — TASK-2532.
 */
export function useProductBulkUndo(): ProductBulkUndoApi {
  const queryClient = useQueryClient();
  const statusMutation = useProductControllerSetStatusMany();
  const groupMutation = useProductControllerSetGroupMany();
  const colorMutation = useProductControllerSetColorMany();

  const core = useBulkUndo<boolean | string | null, BulkUndoPlan>({
    texts: {
      announceUndoAvailable: t.announceUndoAvailable,
      undoLabel: t.undo,
      announceUndoing: t.announceUndoing,
      announceUndone: t.announceUndone,
      announceUndoFailed: t.announceUndoFailed,
      announceUndoMissing: dict.common.registry.undoMissing,
    },
    /** Resolves to how many of `ids` the server left as they were. */
    runStep: async (value, ids, plan) => {
      switch (plan.kind) {
        case "status": {
          const response = await statusMutation.mutateAsync({
            data: { ids, isActive: value as boolean },
          });
          // Undoing a bulk HIDE re-shows through the same endpoint, which
          // leaves unready products hidden (TASK-2573) — say which.
          const skipped = response.data.skipped ?? [];
          if (skipped.length > 0) toast.error(skippedProductsMessage(skipped));
          return skipped.length;
        }
        case "group":
          await groupMutation.mutateAsync({
            data: { ids, groupId: value as string | null },
          });
          return 0;
        case "color":
          await colorMutation.mutateAsync({
            data: { ids, color: value as string | null },
          });
          return 0;
      }
    },
    onSettled: (plan) => {
      invalidateProductCards(queryClient, planIds(plan));
      if (plan.kind === "group") invalidateProductGroupCards(queryClient);
    },
  });

  const { prepare: preparePlan } = core;
  const prepare = useCallback(
    <K extends BulkUndoKind>(
      kind: K,
      ids: readonly string[],
      rows: readonly BulkUndoRow[],
      nextValue: BulkUndoValue<K>,
    ) => {
      preparePlan(buildBulkUndoPlan(kind, ids, rows, nextValue));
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
