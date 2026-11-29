"use client";

import * as React from "react";
import {
  localStorageRegistrySelectionStore,
  type RegistrySelectionStore,
} from "./registry-selection-store";

/**
 * Selection for the registry (wave 198): a set of ids that SURVIVES paging.
 *
 * This deliberately differs from `shared/lib/use-row-selection`, which counts
 * only the current page (TASK-353, written when the first consumer was a bulk
 * hard-delete of reviews). The owner's registry keeps the selection while the
 * operator pages — «Вибір зберігається, коли гортаєте сторінки» is printed in
 * the bulk bar for exactly that reason — so the count shown and the ids a bulk
 * action receives are the WHOLE set, and the bar says so in words. The header
 * checkbox stays per page: it answers «is this page in the selection?».
 *
 * `resetKey`: when it changes (a new filter or search), the selection is
 * dropped — ids picked under one filter are not what the operator thinks they
 * are acting on under another.
 *
 * `persist` (TASK-2530, opt-in): the selection is also remembered in this
 * browser per table and user (`registry-selection-store.ts`), restored after
 * mount (the server render cannot see storage — a restore during render would
 * mismatch the hydration) and written after every CHANGE, never after the
 * restore. `clear()` and a `resetKey` change forget the record. Without a
 * `userId` nothing is remembered.
 */

export interface RegistrySelectionPersistOptions {
  tableId: string;
  /** The signed-in user; `null` (not known yet / signed out) = no persistence. */
  userId: string | null;
  /** Defaults to this browser's localStorage. */
  store?: RegistrySelectionStore;
}

export interface UseRegistrySelectionOptions {
  /** Ids of the rows on the CURRENT page, in render order. */
  rowIds: readonly string[];
  /** Clears the selection whenever it changes. */
  resetKey?: string;
  /** Remember the selection across reloads — see the header. */
  persist?: RegistrySelectionPersistOptions;
}

export interface RegistrySelection {
  /** Every selected id, on this page or not. */
  selectedIds: ReadonlySet<string>;
  selectedCount: number;
  isSelected: (id: string) => boolean;
  toggle: (id: string) => void;
  /** Tri-state over the current page. */
  pageChecked: boolean | "indeterminate";
  /** Add the whole page, or remove it when it is entirely selected already. */
  togglePage: () => void;
  clear: () => void;
  /** Drop these ids (rows that no longer exist or left the filter). */
  deselect: (ids: readonly string[]) => void;
  /** Whether this selection is remembered across reloads (`persist` + user). */
  isPersisted: boolean;
}

export function useRegistrySelection({
  rowIds,
  resetKey,
  persist,
}: UseRegistrySelectionOptions): RegistrySelection {
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );

  // Render-time guard (forms.md rule 1a) rather than an effect: the stale
  // selection must not survive even one paint under the new filter.
  const [syncedKey, setSyncedKey] = React.useState(resetKey);
  if (resetKey !== syncedKey) {
    setSyncedKey(resetKey);
    setSelected(new Set());
  }

  /* ── persistence (opt-in) ─────────────────────────────────────────── */

  const tableId = persist?.tableId;
  const userId = persist?.userId ?? null;
  const isPersisted = Boolean(tableId && userId);
  const persistStore = persist?.store ?? localStorageRegistrySelectionStore;
  const storeRef = React.useRef(persistStore);
  React.useEffect(() => {
    storeRef.current = persistStore;
  });
  // Set by every operator change; the save effect writes only then, so the
  // initial empty set and the restore itself never overwrite the record.
  const dirtyRef = React.useRef(false);
  const storedResetKey = resetKey ?? "";

  // A new filter forgets the remembered pick (the guard above has dropped it
  // from memory already). Declared before the restore, which then finds nothing.
  const lastResetKeyRef = React.useRef(storedResetKey);
  React.useEffect(() => {
    if (lastResetKeyRef.current === storedResetKey) return;
    lastResetKeyRef.current = storedResetKey;
    dirtyRef.current = false;
    if (tableId && userId) storeRef.current.remove(tableId, userId);
  }, [storedResetKey, tableId, userId]);

  React.useEffect(() => {
    if (!tableId || !userId) return;
    const ids = storeRef.current.load(tableId, userId, storedResetKey);
    if (ids && ids.length > 0) {
      dirtyRef.current = false;
      setSelected(new Set(ids));
    }
  }, [tableId, userId, storedResetKey]);

  React.useEffect(() => {
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    if (!tableId || !userId) return;
    storeRef.current.save(tableId, userId, storedResetKey, [...selected]);
  }, [selected, tableId, userId, storedResetKey]);

  /* ── changes ──────────────────────────────────────────────────────── */

  const change = React.useCallback(
    (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => {
      dirtyRef.current = true;
      setSelected(update);
    },
    [],
  );

  const toggle = React.useCallback(
    (id: string) => {
      change((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    },
    [change],
  );

  const onPage = rowIds.filter((id) => selected.has(id)).length;
  const pageChecked: boolean | "indeterminate" =
    rowIds.length > 0 && onPage === rowIds.length
      ? true
      : onPage > 0
        ? "indeterminate"
        : false;

  const togglePage = React.useCallback(() => {
    change((current) => {
      const next = new Set(current);
      const all = rowIds.length > 0 && rowIds.every((id) => current.has(id));
      for (const id of rowIds) {
        if (all) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }, [change, rowIds]);

  const clear = React.useCallback(() => change(() => new Set()), [change]);

  const deselect = React.useCallback(
    (ids: readonly string[]) => {
      change((current) => {
        if (!ids.some((id) => current.has(id))) return current;
        const next = new Set(current);
        for (const id of ids) next.delete(id);
        return next;
      });
    },
    [change],
  );

  const isSelected = React.useCallback(
    (id: string) => selected.has(id),
    [selected],
  );

  return {
    selectedIds: selected,
    selectedCount: selected.size,
    isSelected,
    toggle,
    pageChecked,
    togglePage,
    clear,
    deselect,
    isPersisted,
  };
}
