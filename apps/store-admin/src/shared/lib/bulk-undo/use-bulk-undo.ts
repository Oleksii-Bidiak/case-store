"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { UNDO_WINDOW_MS } from "@/shared/lib/list-reorder/use-reorder-lifecycle";
import { useAnnouncer } from "@/shared/ui/live-announcer";
import { countPlanIds, withoutIds, type BulkUndoPlan } from "./bulk-undo-plan";

/** What the screen reader hears around an undo. */
export interface BulkUndoTexts {
  /** Said once the write lands and an undo is on offer — names the control. */
  announceUndoAvailable: (count: number, undoLabel: string) => string;
  /** The control's own label («Скасувати останню масову дію»). */
  undoLabel: string;
  announceUndoing: (count: number) => string;
  /** Counts what was actually undone (planned minus skipped). */
  announceUndone: (count: number) => string;
  announceUndoFailed: string;
}

export interface UseBulkUndoOptions<V, P extends BulkUndoPlan<V>> {
  /**
   * Replay one step through the forward endpoint. Resolves to how many of
   * `ids` the server left as they were (a product re-show skips unready ones);
   * rejects on failure.
   */
  runStep: (value: V, ids: string[], plan: P) => Promise<number>;
  /**
   * After the replay, whether it succeeded or not — cache work for every row
   * the plan touches (lists AND the detail cards, TASK-2532).
   */
  onSettled?: (plan: P) => void;
  texts: BulkUndoTexts;
}

export interface BulkUndoApi<P> {
  /**
   * Hand over the plan snapshotted right before a bulk write (`buildBulkUndoPlan`).
   * Call it on every attempt — a cancelled or failed write simply never gets
   * `commit`ted.
   */
  prepare: (plan: P | null) => void;
  /**
   * The write succeeded: offer its undo for `UNDO_WINDOW_MS`. Returns how many
   * rows the offer would put back — `null` when nothing changed, so the caller
   * shows no «Скасувати» toast either (wave 198). `skippedIds` are rows the
   * write left untouched (a bulk show's unready products, TASK-2573): they never
   * changed, so the undo leaves them out.
   */
  commit: (skippedIds?: readonly string[]) => number | null;
  undo: () => void;
  /**
   * An undo is on offer (inside the window, not yet used). It does NOT know
   * about the caller's forward bulk writes — the caller must also gate on them
   * (`canUndo && !forwardPending`, see `useRegistryUndoOffer`): an undo replayed
   * while a newer write is in flight lands first, and that write then commits an
   * offer that can never reach the value before both.
   */
  canUndo: boolean;
  isPending: boolean;
}

interface UndoOffer<P> {
  plan: P;
  expiresAt: number;
}

/**
 * «Скасувати останню масову дію» for any registry (TASK-837 on the product
 * list, generalised in TASK-2539).
 *
 * ── How it undoes ────────────────────────────────────────────────────────────
 * There is no restore endpoint. The undo REPLAYS the forward endpoint the action
 * used, once per distinct previous value (`runStep`), under the same permission —
 * a reverse mutation, not a hidden back door. The snapshot is taken from the
 * rows on screen right before the write (`buildBulkUndoPlan`).
 *
 * ── What it does NOT promise (documented, not hidden) ────────────────────────
 * - **Not atomic.** Three previous values are three requests. If the second one
 *   fails, the first stays reverted; the finished steps are dropped from the
 *   offer so pressing «Скасувати» again retries only what is left. An atomic
 *   bulk-restore endpoint is TASK-1310.
 * - **Last action only, and only for a while.** A newer bulk action replaces the
 *   offer; after `UNDO_WINDOW_MS` (the reorder-undo window) it lapses — by then
 *   someone else may have edited the same rows, and replaying a stale snapshot
 *   over their work would be a silent revert. The deadline travels with the
 *   offer: a partial failure that trims the steps does not buy a fresh window.
 */
export function useBulkUndo<V, P extends BulkUndoPlan<V> = BulkUndoPlan<V>>(
  options: UseBulkUndoOptions<V, P>,
): BulkUndoApi<P> {
  const { announcePolite, announceAssertive } = useAnnouncer();

  // The options are a fresh object every render; read the latest at call time.
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });

  const preparedRef = useRef<P | null>(null);
  const [offer, setOffer] = useState<UndoOffer<P> | null>(null);
  const [isPending, setPending] = useState(false);

  // The offer lapses on its own.
  useEffect(() => {
    if (!offer) return;
    const timer = window.setTimeout(
      () => setOffer(null),
      Math.max(0, offer.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [offer]);

  const prepare = useCallback((plan: P | null) => {
    preparedRef.current = plan;
  }, []);

  const commit = useCallback(
    (skippedIds: readonly string[] = []) => {
      const plan = withoutIds(preparedRef.current, skippedIds);
      preparedRef.current = null;
      // `null` plan: nothing actually changed, so there is nothing to offer — and
      // an older offer is stale now either way.
      setOffer(plan ? { plan, expiresAt: Date.now() + UNDO_WINDOW_MS } : null);
      // Tell a screen-reader user the undo exists, naming the control by its
      // label (the reorder commit announcement does the same). The caller calls
      // `commit` last in its `onSuccess` — after clearing the selection — so this
      // is the message that stays in the polite region.
      if (!plan) return null;
      const count = countPlanIds(plan);
      const { texts } = optionsRef.current;
      announcePolite(texts.announceUndoAvailable(count, texts.undoLabel));
      return count;
    },
    [announcePolite],
  );

  const undo = useCallback(async () => {
    if (!offer || isPending) return;
    const { plan, expiresAt } = offer;
    const { texts } = optionsRef.current;
    setPending(true);
    const total = countPlanIds(plan);
    announcePolite(texts.announceUndoing(total));

    const remaining = [...plan.steps];
    let skipped = 0;
    try {
      while (remaining.length > 0) {
        const step = remaining[0];
        skipped += await optionsRef.current.runStep(step.value, step.ids, plan);
        remaining.shift();
      }
      setOffer(null);
      // Count what was actually undone: a product re-show skips unready ones.
      announcePolite(texts.announceUndone(total - skipped));
    } catch {
      // Keep only what is still to do: a second press retries the rest
      // instead of replaying the steps that already landed.
      setOffer(
        remaining.length > 0 && Date.now() < expiresAt
          ? { plan: { ...plan, steps: remaining }, expiresAt }
          : null,
      );
      announceAssertive(texts.announceUndoFailed);
    } finally {
      setPending(false);
      optionsRef.current.onSettled?.(plan);
    }
  }, [announceAssertive, announcePolite, isPending, offer]);

  const undoSync = useCallback(() => {
    void undo();
  }, [undo]);

  return {
    prepare,
    commit,
    undo: undoSync,
    canUndo: offer !== null && !isPending,
    isPending,
  };
}
