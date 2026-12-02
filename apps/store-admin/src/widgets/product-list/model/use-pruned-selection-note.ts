"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  SELECTION_TTL_MS,
  localStorageRegistrySelectionStore,
} from "@/shared/ui";

/**
 * The «N … знято з вибору» line of a kept selection (TASK-2709).
 *
 * The selection survives a reload (TASK-2530) and is re-checked against the
 * filter; ids that left it are dropped AND the drop is saved with the
 * selection. The drop often happens before the reload — this tab refetches
 * when the operator comes back to it, or another tab on the same list saves
 * its own re-check into the same record — so after F5 there is nothing left to
 * drop and a count kept in memory alone says nothing. The count is therefore
 * remembered next to the selection: per table and user, under the selection's
 * `resetKey`, with the same lifetime.
 *
 * It accumulates (`add`) until the selection is cleared (`clear`) or the
 * filter changes — the same moments the selection itself is forgotten. A
 * record under another filter, an expired one or a malformed one is dropped,
 * and so is one whose selection is gone (every pick dropped or unticked): the
 * line is said once on the idle bar, but never comes back after a reload.
 * The key sits under `admin.registry.`, so the sign-out sweep wipes it too.
 */

const STORAGE_PREFIX = "admin.registry.selection-pruned.";

interface StoredNote {
  resetKey: string;
  count: number;
  /** Epoch ms of the last change. */
  savedAt: number;
}

function storageKey(tableId: string, userId: string): string {
  return `${STORAGE_PREFIX}${tableId}.${userId}`;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function remove(key: string): void {
  try {
    storage()?.removeItem(key);
  } catch {
    // Nothing to forget.
  }
}

function load(key: string, resetKey: string): number {
  try {
    const raw = storage()?.getItem(key);
    if (!raw) return 0;
    const note = JSON.parse(raw) as Partial<StoredNote> | null;
    const now = Date.now();
    const valid =
      note !== null &&
      typeof note === "object" &&
      note.resetKey === resetKey &&
      typeof note.count === "number" &&
      Number.isInteger(note.count) &&
      note.count > 0 &&
      typeof note.savedAt === "number" &&
      note.savedAt <= now &&
      now - note.savedAt <= SELECTION_TTL_MS;
    if (!valid) {
      remove(key);
      return 0;
    }
    return note.count as number;
  } catch {
    return 0;
  }
}

function save(key: string, resetKey: string, count: number): void {
  if (count <= 0) {
    remove(key);
    return;
  }
  const note: StoredNote = { resetKey, count, savedAt: Date.now() };
  try {
    storage()?.setItem(key, JSON.stringify(note));
  } catch {
    // Quota, private mode, disabled storage — keep working, stop remembering.
  }
}

export interface PrunedSelectionNote {
  /** How many kept picks were dropped since the selection was made. */
  count: number;
  /** `n` more picks were dropped. */
  add: (n: number) => void;
  /** The selection was cleared — the line goes with it. */
  clear: () => void;
}

export function usePrunedSelectionNote({
  tableId,
  userId,
  resetKey,
}: {
  tableId: string;
  /** `null` (not known yet / signed out) = nothing remembered. */
  userId: string | null;
  /** The selection's reset key — the list filter. */
  resetKey: string;
}): PrunedSelectionNote {
  const [note, setNote] = useState({ resetKey, count: 0 });
  // A new filter starts a new selection — and so drops the old line
  // (render-time guard, forms.md rule 1a).
  if (note.resetKey !== resetKey) setNote({ resetKey, count: 0 });

  // Restored after mount (the server render cannot see storage) and whenever
  // the user or the filter changes; a record under another filter is dropped.
  useEffect(() => {
    if (!userId) return;
    const key = storageKey(tableId, userId);
    if (!localStorageRegistrySelectionStore.load(tableId, userId, resetKey)) {
      remove(key);
      return;
    }
    const count = load(key, resetKey);
    // Storage is read after mount on purpose — reading it during render would
    // not match the server's (storage-less) render. Same as the selection's
    // own restore in `use-registry-selection.ts`.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (count > 0) setNote({ resetKey, count });
  }, [tableId, userId, resetKey]);

  // Written after the operator-side changes only, never after the restore.
  const dirtyRef = useRef(false);
  useEffect(() => {
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    if (userId) save(storageKey(tableId, userId), note.resetKey, note.count);
  }, [note, tableId, userId]);

  const add = useCallback((n: number) => {
    if (n <= 0) return;
    dirtyRef.current = true;
    setNote((current) => ({ ...current, count: current.count + n }));
  }, []);

  const clear = useCallback(() => {
    dirtyRef.current = true;
    setNote((current) => ({ ...current, count: 0 }));
  }, []);

  return { count: note.resetKey === resetKey ? note.count : 0, add, clear };
}
