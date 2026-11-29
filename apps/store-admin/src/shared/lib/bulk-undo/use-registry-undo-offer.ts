"use client";

import { useCallback, useEffect, useRef } from "react";
import { countLabel, type PluralForms } from "@/shared/lib/plural";
import { toast } from "@/shared/ui/toast";
import type { RowActionItem } from "@/shared/ui/data-registry";
import type { BulkUndoApi } from "./use-bulk-undo";

export interface UseRegistryUndoOfferOptions {
  /** The screen's `useBulkUndo` (or an adapter with the same three members). */
  bulkUndo: Pick<BulkUndoApi<unknown>, "commit" | "undo" | "canUndo">;
  /**
   * Any of the screen's forward bulk writes (or the undo itself) is in flight.
   * An undo replayed while a newer forward write is pending would land first
   * and let that write commit an offer that can never be reached (TASK-837).
   */
  forwardPending: boolean;
  /** The overflow item's label — «Скасувати останню масову дію». */
  label: string;
  /** What the toast counts: «товар / товари / товарів». */
  itemForms: PluralForms;
}

export interface RegistryUndoOffer {
  /**
   * Commit the prepared undo and offer it in a toast, naming what changed:
   * `message` gets the counted label («3 товари»). `written` (a bulk show,
   * TASK-2573) leaves the rows the server skipped out of the undo and puts the
   * server's own count in the toast. No toast when nothing changed.
   */
  offerUndo: (
    message: (label: string) => string,
    written?: { count: number; skippedIds: readonly string[] },
  ) => void;
  /** Dismiss the toast and replay the undo — the overflow item's action. */
  runUndo: () => void;
  /** `canUndo && !forwardPending`. */
  undoAvailable: boolean;
  /** The persistent «⋯» item for `RegistryBulkBar` (`overflowWhenIdle`). */
  overflowItem: RowActionItem;
}

/**
 * The wiring every registry with an undoable bulk action repeats around
 * `useBulkUndo` (TASK-2539, lifted from the product list's TASK-837 code):
 * the «Скасувати» toast, the persistent «⋯» item for when the toast is gone
 * (a toast takes no focus and expires), and the click-time check that a
 * used-up or superseded offer is not replayed from a toast that outlived it.
 */
export function useRegistryUndoOffer({
  bulkUndo,
  forwardPending,
  label,
  itemForms,
}: UseRegistryUndoOfferOptions): RegistryUndoOffer {
  const undoToastId = useRef<string | number | null>(null);
  const undoAvailable = bulkUndo.canUndo && !forwardPending;
  const latestUndo = useRef({ run: bulkUndo.undo, available: false });
  useEffect(() => {
    latestUndo.current = { run: bulkUndo.undo, available: undoAvailable };
  });

  const { commit, undo } = bulkUndo;

  const offerUndo = useCallback(
    (
      message: (countedLabel: string) => string,
      written?: { count: number; skippedIds: readonly string[] },
    ) => {
      const planned = commit(written?.skippedIds);
      if (planned === null) return;
      const count = written?.count ?? planned;
      undoToastId.current = toast.undo(message(countLabel(count, itemForms)), {
        onUndo: () => {
          // Read at CLICK time: the toast outlives renders, and a used-up or
          // superseded offer must not replay a stale snapshot.
          const latest = latestUndo.current;
          if (latest.available) latest.run();
        },
      });
    },
    [commit, itemForms],
  );

  const runUndo = useCallback(() => {
    if (undoToastId.current !== null) toast.dismiss(undoToastId.current);
    undo();
  }, [undo]);

  return {
    offerUndo,
    runUndo,
    undoAvailable,
    overflowItem: { label, onSelect: runUndo, disabled: !undoAvailable },
  };
}
