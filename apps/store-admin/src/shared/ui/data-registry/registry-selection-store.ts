"use client";

/**
 * A registry's selection, remembered in this browser (TASK-2530).
 *
 * Opt-in per screen (`persistSelection` on `useDataRegistry`): the product
 * list keeps what the operator ticked across a reload and across bulk actions,
 * so a long pick is not lost to an accidental F5.
 *
 * ── Key ─────────────────────────────────────────────────────────────────────
 * `admin.registry.selection.<tableId>.<userId>`: under the same prefix as the
 * registry settings, so the sign-out sweep (`clearRegistrySettings`) wipes it
 * too, and per user, so two staff members on one machine never share a pick.
 *
 * ── What is dropped ─────────────────────────────────────────────────────────
 * A record of another version, a malformed one, one older than
 * {@link SELECTION_TTL_MS} since its last change, and one saved under another
 * `resetKey` (another filter — ids picked under one filter are not what the
 * operator thinks they act on under another). A dropped record is also removed.
 *
 * Every storage access is guarded: a browser without storage simply does not
 * remember, exactly like the settings store.
 */

export const REGISTRY_SELECTION_VERSION = 1;

/** A kept selection expires 12 hours after its last change. */
export const SELECTION_TTL_MS = 12 * 60 * 60 * 1000;

const STORAGE_PREFIX = "admin.registry.selection.";

export interface StoredRegistrySelection {
  v: typeof REGISTRY_SELECTION_VERSION;
  resetKey: string;
  ids: string[];
  /** Epoch ms of the last change. */
  savedAt: number;
}

export interface RegistrySelectionStore {
  /** The kept ids, or `null` when nothing valid is stored for `resetKey`. */
  load(tableId: string, userId: string, resetKey: string): string[] | null;
  /** Remember `ids`; an empty list removes the record instead. */
  save(
    tableId: string,
    userId: string,
    resetKey: string,
    ids: readonly string[],
  ): void;
  remove(tableId: string, userId: string): void;
}

export function registrySelectionStorageKey(
  tableId: string,
  userId: string,
  prefix = STORAGE_PREFIX,
): string {
  return `${prefix}${tableId}.${userId}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseRecord(raw: string): StoredRegistrySelection | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (
      !isRecord(value) ||
      value.v !== REGISTRY_SELECTION_VERSION ||
      typeof value.resetKey !== "string" ||
      typeof value.savedAt !== "number" ||
      !Number.isFinite(value.savedAt) ||
      !Array.isArray(value.ids) ||
      !value.ids.every((id) => typeof id === "string" && id !== "")
    ) {
      return null;
    }
    return value as unknown as StoredRegistrySelection;
  } catch {
    return null;
  }
}

export interface LocalStorageRegistrySelectionStoreOptions {
  prefix?: string;
  /** Clock, for tests. */
  now?: () => number;
}

/** localStorage adapter. Every access is guarded — see the header. */
export function createLocalStorageRegistrySelectionStore({
  prefix = STORAGE_PREFIX,
  now = Date.now,
}: LocalStorageRegistrySelectionStoreOptions = {}): RegistrySelectionStore {
  const storage = (): Storage | null => {
    try {
      return typeof window === "undefined" ? null : window.localStorage;
    } catch {
      return null;
    }
  };
  const remove = (tableId: string, userId: string) => {
    try {
      storage()?.removeItem(
        registrySelectionStorageKey(tableId, userId, prefix),
      );
    } catch {
      // Nothing to forget.
    }
  };
  return {
    load(tableId, userId, resetKey) {
      try {
        const raw = storage()?.getItem(
          registrySelectionStorageKey(tableId, userId, prefix),
        );
        if (!raw) return null;
        const record = parseRecord(raw);
        const fresh =
          record !== null &&
          record.resetKey === resetKey &&
          now() - record.savedAt <= SELECTION_TTL_MS &&
          record.savedAt <= now();
        if (!fresh || record.ids.length === 0) {
          remove(tableId, userId);
          return null;
        }
        return [...new Set(record.ids)];
      } catch {
        return null;
      }
    },
    save(tableId, userId, resetKey, ids) {
      if (ids.length === 0) {
        remove(tableId, userId);
        return;
      }
      const record: StoredRegistrySelection = {
        v: REGISTRY_SELECTION_VERSION,
        resetKey,
        ids: [...ids],
        savedAt: now(),
      };
      try {
        storage()?.setItem(
          registrySelectionStorageKey(tableId, userId, prefix),
          JSON.stringify(record),
        );
      } catch {
        // Quota, private mode, disabled storage — keep working, stop remembering.
      }
    },
    remove,
  };
}

export const localStorageRegistrySelectionStore =
  createLocalStorageRegistrySelectionStore();
