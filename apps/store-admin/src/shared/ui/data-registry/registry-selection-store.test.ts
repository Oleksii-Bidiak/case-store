import { act, renderHook } from "@testing-library/react";
import { clearRegistrySettings } from "./registry-settings-store";
import {
  REGISTRY_SELECTION_VERSION,
  SELECTION_TTL_MS,
  createLocalStorageRegistrySelectionStore,
  registrySelectionStorageKey,
  type RegistrySelectionStore,
} from "./registry-selection-store";
import { useRegistrySelection } from "./use-registry-selection";

/**
 * A kept registry selection (TASK-2530): per table AND per user, dropped when
 * stale, foreign or malformed, and swept on sign-out together with the
 * registry settings.
 */

const KEY = "admin.registry.selection.products.user-1";

function makeStore(start = 1_000_000) {
  let now = start;
  const store = createLocalStorageRegistrySelectionStore({ now: () => now });
  return {
    store,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

beforeEach(() => localStorage.clear());

describe("registry selection store", () => {
  it("keys the record by table and user under the registry prefix", () => {
    expect(registrySelectionStorageKey("products", "user-1")).toBe(KEY);

    const { store } = makeStore();
    store.save("products", "user-1", "f", ["a", "b"]);

    expect(JSON.parse(localStorage.getItem(KEY) ?? "null")).toEqual({
      v: REGISTRY_SELECTION_VERSION,
      resetKey: "f",
      ids: ["a", "b"],
      savedAt: 1_000_000,
    });
    // Another user on the same browser sees nothing.
    expect(store.load("products", "user-2", "f")).toBeNull();
    expect(store.load("products", "user-1", "f")).toEqual(["a", "b"]);
  });

  it("expires 12 hours after the last change, and forgets the record", () => {
    const { store, advance } = makeStore();
    store.save("products", "user-1", "f", ["a"]);

    advance(SELECTION_TTL_MS);
    expect(store.load("products", "user-1", "f")).toEqual(["a"]);

    // A change restarts the clock.
    store.save("products", "user-1", "f", ["a", "b"]);
    advance(SELECTION_TTL_MS + 1);
    expect(store.load("products", "user-1", "f")).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("drops a record saved under another filter", () => {
    const { store } = makeStore();
    store.save("products", "user-1", "old-filter", ["a"]);

    expect(store.load("products", "user-1", "new-filter")).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it.each([
    [
      "another version",
      JSON.stringify({ v: 2, resetKey: "f", ids: ["a"], savedAt: 1_000_000 }),
    ],
    ["not JSON", "{oops"],
    [
      "ids not a list",
      JSON.stringify({ v: 1, resetKey: "f", ids: "a", savedAt: 1_000_000 }),
    ],
    [
      "an empty id",
      JSON.stringify({ v: 1, resetKey: "f", ids: [""], savedAt: 1_000_000 }),
    ],
    ["no savedAt", JSON.stringify({ v: 1, resetKey: "f", ids: ["a"] })],
  ])("drops %s", (_, raw) => {
    localStorage.setItem(KEY, raw);
    const { store } = makeStore();

    expect(store.load("products", "user-1", "f")).toBeNull();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("an empty save, or remove(), forgets the record", () => {
    const { store } = makeStore();
    store.save("products", "user-1", "f", ["a"]);
    store.save("products", "user-1", "f", []);
    expect(localStorage.getItem(KEY)).toBeNull();

    store.save("products", "user-1", "f", ["a"]);
    store.remove("products", "user-1");
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("is wiped on sign-out with the registry settings", () => {
    const { store } = makeStore();
    store.save("products", "user-1", "f", ["a"]);
    localStorage.setItem("admin.registry.products", "{}");
    localStorage.setItem("unrelated", "keep");

    clearRegistrySettings();

    expect(localStorage.getItem(KEY)).toBeNull();
    expect(localStorage.getItem("admin.registry.products")).toBeNull();
    expect(localStorage.getItem("unrelated")).toBe("keep");
  });

  it("keeps working when storage throws", () => {
    const getItem = jest
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("denied");
      });
    const setItem = jest
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("quota");
      });
    const { store } = makeStore();

    expect(() => store.save("products", "user-1", "f", ["a"])).not.toThrow();
    expect(store.load("products", "user-1", "f")).toBeNull();
    getItem.mockRestore();
    setItem.mockRestore();
  });
});

/* ── useRegistrySelection + persist ───────────────────────────────────── */

function memoryStore(initial: string[] | null = null) {
  let ids = initial;
  const store: RegistrySelectionStore & {
    load: jest.Mock;
    save: jest.Mock;
    remove: jest.Mock;
  } = {
    load: jest.fn(() => ids),
    save: jest.fn(
      (_t: string, _u: string, _k: string, next: readonly string[]) => {
        ids = next.length > 0 ? [...next] : null;
      },
    ),
    remove: jest.fn(() => {
      ids = null;
    }),
  };
  return store;
}

const ROWS = ["a", "b"] as const;

describe("useRegistrySelection — persist (TASK-2530)", () => {
  it("restores the kept ids after mount, without saving the restore back", () => {
    const store = memoryStore(["a", "z"]);
    const { result } = renderHook(() =>
      useRegistrySelection({
        rowIds: ROWS,
        resetKey: "f",
        persist: { tableId: "products", userId: "user-1", store },
      }),
    );

    expect(store.load).toHaveBeenCalledWith("products", "user-1", "f");
    expect([...result.current.selectedIds]).toEqual(["a", "z"]);
    expect(result.current.isPersisted).toBe(true);
    expect(store.save).not.toHaveBeenCalled();
  });

  it("saves every change and clear() forgets the record", () => {
    const store = memoryStore();
    const { result } = renderHook(() =>
      useRegistrySelection({
        rowIds: ROWS,
        resetKey: "f",
        persist: { tableId: "products", userId: "user-1", store },
      }),
    );

    act(() => result.current.toggle("a"));
    expect(store.save).toHaveBeenLastCalledWith("products", "user-1", "f", [
      "a",
    ]);
    act(() => result.current.togglePage());
    expect(store.save).toHaveBeenLastCalledWith("products", "user-1", "f", [
      "a",
      "b",
    ]);
    act(() => result.current.deselect(["a"]));
    expect(store.save).toHaveBeenLastCalledWith("products", "user-1", "f", [
      "b",
    ]);

    act(() => result.current.clear());
    expect(store.save).toHaveBeenLastCalledWith("products", "user-1", "f", []);
    expect(result.current.selectedCount).toBe(0);
  });

  it("a resetKey change clears the selection and removes the record", () => {
    const store = memoryStore();
    const { result, rerender } = renderHook(
      ({ resetKey }) =>
        useRegistrySelection({
          rowIds: ROWS,
          resetKey,
          persist: { tableId: "products", userId: "user-1", store },
        }),
      { initialProps: { resetKey: "f1" } },
    );
    act(() => result.current.toggle("a"));

    rerender({ resetKey: "f2" });

    expect(result.current.selectedCount).toBe(0);
    expect(store.remove).toHaveBeenCalledWith("products", "user-1");
    expect(store.load).toHaveBeenLastCalledWith("products", "user-1", "f2");
  });

  it("without a user nothing is read or written", () => {
    const store = memoryStore(["a"]);
    const { result } = renderHook(() =>
      useRegistrySelection({
        rowIds: ROWS,
        persist: { tableId: "products", userId: null, store },
      }),
    );

    act(() => result.current.toggle("b"));

    expect(store.load).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
    expect(result.current.isPersisted).toBe(false);
    expect([...result.current.selectedIds]).toEqual(["b"]);
  });

  it("without persist it touches no storage at all", () => {
    const setItem = jest.spyOn(Storage.prototype, "setItem");
    const { result } = renderHook(() =>
      useRegistrySelection({ rowIds: ROWS, resetKey: "f" }),
    );

    act(() => result.current.toggle("a"));

    expect(setItem).not.toHaveBeenCalled();
    expect(result.current.isPersisted).toBe(false);
    setItem.mockRestore();
  });
});
