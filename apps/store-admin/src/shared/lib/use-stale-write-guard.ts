"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { isStaleWriteError } from "./api-error-message";
import { useEditLockToken } from "./use-edit-lock-token";

/** The record as it is on the server now, after a stale save. */
export interface StaleWriteFresh<T> {
  /** Its lock token — `updatedAt`, or a collection's version. */
  version: string;
  /** Its values mapped to form values, when the caller needs them to reset. */
  values?: T;
}

/** Which answer is being fetched for. */
export type StaleWriteBusy = "reload" | "keepMine" | null;

export interface StaleWriteGuardOptions<T> {
  /**
   * The form holds unsaved edits. With RHF pass "some field is in
   * `dirtyFields`", not `formState.isDirty` (see `useEditLockToken`).
   */
  isDirty: boolean;
  /** The token the record carries now (`entity.updatedAt` / list version). */
  current: string;
  /** Optional base snapshot, handed straight to `useEditLockToken`. */
  snapshot?: T;
  /**
   * Fetch the record past the cache. Callers implement it as
   * `queryClient.fetchQuery({ queryKey, queryFn, staleTime: 0 })` — the
   * `staleTime: 0` is mandatory: the global staleTime is 5 minutes, and
   * without it `fetchQuery` hands back the very version that was refused.
   */
  fetchFresh: () => Promise<StaleWriteFresh<T>>;
  /**
   * Put the form on the fresh version, dropping the draft and the dirty
   * flags. With RHF that is `reset(fresh.values, { keepDirtyValues: false })`
   * — a form-level `resetOptions.keepDirtyValues` otherwise keeps the edits.
   */
  resetTo: (fresh: StaleWriteFresh<T>) => void;
}

export interface StaleWriteGuard<T = undefined> {
  /** The optimistic-lock token to send with the save. */
  token: string;
  /** The values of the version `token` names (`useEditLockToken().base`). */
  base: T;
  /** A save was refused as stale: «Зберегти» must stay disabled until decided. */
  conflict: boolean;
  /** An answer is waiting for the fresh version. */
  busy: StaleWriteBusy;
  /** The fresh version could not be fetched; the panel offers a retry. */
  fetchFailed: boolean;
  /**
   * Call first in the save mutation's `onError`. `true` — it was a stale 409
   * and the panel now handles it (show no toast); `false` — not ours, handle
   * it as before. Never moves the token.
   */
  onSaveError: (error: unknown) => boolean;
  /** Drop the draft and show the colleague's version. */
  reload: () => Promise<void>;
  /**
   * Keep the draft and judge the next save against the fresh version — the
   * operator has decided their edits win. Untouched fields refresh through
   * the form's own `values` + `keepDirtyValues` once the cache moves.
   */
  keepMine: () => Promise<void>;
  /**
   * After a successful save: hold the server's new `updatedAt`. `nextBase` is
   * that version's values for a form that keeps a `snapshot` (omitted, the
   * base follows the live snapshot) — e.g. a sibling write that moved the
   * record's version without touching the form's fields (the SEO logo).
   */
  rebaseAfterSave: (newUpdatedAt: string | undefined, nextBase?: T) => void;
  /** Props for `StaleWritePanel` (or FormActionsBar's `conflict`). */
  panel: {
    busy: StaleWriteBusy;
    fetchFailed: boolean;
    onReload: () => void;
    onKeepMine: () => void;
  } | null;
}

/**
 * What an admin edit form does when its save is refused as stale (TASK-2537).
 *
 * `useEditLockToken` makes the server answer 409 `STALE_WRITE` instead of
 * letting an operator overwrite a colleague's save. This hook is the other
 * half: the 409 opens a conflict (`conflict: true`, «Зберегти» disabled) and
 * the operator picks one of two answers, both of which fetch the fresh
 * version first:
 *
 * - `reload` — reset the form onto it and let go of the token;
 * - `keepMine` — keep the draft and hold the fresh token, so the next
 *   «Зберегти» is a deliberate overwrite.
 *
 * The token moves only on the operator's answer, never inside `onSaveError`:
 * rebasing in `onError` was exactly how the second click silently overwrote
 * the colleague (TASK-1972, `use-stale-draft-review`). Orders keep their
 * field-by-field review in `useStaleDraftReview`; this is the plain variant
 * for every other form.
 *
 * A fetch that settles after the conflict was closed, a newer answer began,
 * the form turned clean or the component unmounted is ignored (`attempt`, the
 * same pattern as `useStaleDraftReview.begin`).
 *
 * Client-only; import directly (`@/shared/lib/use-stale-write-guard`), like
 * `use-edit-lock-token`.
 */
export function useStaleWriteGuard<T = undefined>({
  isDirty,
  current,
  snapshot,
  fetchFresh,
  resetTo,
}: StaleWriteGuardOptions<T>): StaleWriteGuard<T> {
  const { token, base, rebase } = useEditLockToken<T>(
    isDirty,
    current,
    snapshot,
  );
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<StaleWriteBusy>(null);
  const [fetchFailed, setFetchFailed] = useState(false);
  // Which fetch may still answer: bumped by every answer, close, clean form
  // and unmount.
  const attempt = useRef(0);

  // The callbacks are read through a ref so `reload` / `keepMine` stay stable
  // while the caller passes fresh closures every render.
  const callbacks = useRef({ fetchFresh, resetTo });
  useEffect(() => {
    callbacks.current = { fetchFresh, resetTo };
  });

  // A form that TURNED clean (the operator discarded the draft) has nothing
  // left to protect: close the conflict (render-time, forms.md Rule 1a) and
  // disown any fetch still on its way. Only the transition counts — a stale
  // 409 on a form that was never dirty still deserves the panel.
  const [syncedDirty, setSyncedDirty] = useState(isDirty);
  if (isDirty !== syncedDirty) {
    setSyncedDirty(isDirty);
    if (!isDirty) {
      setConflict(false);
      setBusy(null);
      setFetchFailed(false);
    }
  }
  useEffect(() => {
    if (!isDirty) attempt.current += 1;
  }, [isDirty]);

  useEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );

  const onSaveError = useCallback((error: unknown) => {
    if (!isStaleWriteError(error)) return false;
    attempt.current += 1;
    setConflict(true);
    setBusy(null);
    setFetchFailed(false);
    return true;
  }, []);

  const answer = useCallback(
    async (kind: Exclude<StaleWriteBusy, null>) => {
      attempt.current += 1;
      const mine = attempt.current;
      setBusy(kind);
      setFetchFailed(false);
      let fresh: StaleWriteFresh<T>;
      try {
        fresh = await callbacks.current.fetchFresh();
      } catch {
        if (attempt.current === mine) {
          setBusy(null);
          setFetchFailed(true);
        }
        return;
      }
      if (attempt.current !== mine) return;
      if (kind === "reload") {
        callbacks.current.resetTo(fresh);
        rebase(undefined);
      } else {
        rebase(fresh.version, fresh.values);
      }
      attempt.current += 1;
      setBusy(null);
      setConflict(false);
    },
    [rebase],
  );

  const reload = useCallback(() => answer("reload"), [answer]);
  const keepMine = useCallback(() => answer("keepMine"), [answer]);

  const rebaseAfterSave = useCallback(
    (newUpdatedAt: string | undefined, nextBase?: T) =>
      rebase(newUpdatedAt, nextBase),
    [rebase],
  );

  return {
    token,
    base,
    conflict,
    busy,
    fetchFailed,
    onSaveError,
    reload,
    keepMine,
    rebaseAfterSave,
    panel: conflict
      ? {
          busy,
          fetchFailed,
          onReload: () => void reload(),
          onKeepMine: () => void keepMine(),
        }
      : null,
  };
}
