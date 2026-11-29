import { act, renderHook } from "@testing-library/react";

import {
  useStaleWriteGuard,
  type StaleWriteFresh,
} from "./use-stale-write-guard";

type Values = { name: string };

const STALE = { response: { status: 409, data: { error: "STALE_WRITE" } } };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(fetchFresh: () => Promise<StaleWriteFresh<Values>>) {
  const resetTo = jest.fn<void, [StaleWriteFresh<Values>]>();
  const hook = renderHook(
    ({ isDirty, current }: { isDirty: boolean; current: string }) =>
      useStaleWriteGuard<Values>({ isDirty, current, fetchFresh, resetTo }),
    { initialProps: { isDirty: true, current: "v1" } },
  );
  return { ...hook, resetTo };
}

describe("useStaleWriteGuard (TASK-2537)", () => {
  it("handles only a stale 409, and never moves the token there", () => {
    const fetchFresh = jest.fn();
    const { result, rerender } = setup(fetchFresh);
    // A colleague's save lands in the cache: the held token must not follow.
    rerender({ isDirty: true, current: "v2" });
    expect(result.current.token).toBe("v1");

    let handled = true;
    act(() => {
      handled = result.current.onSaveError({
        response: { status: 409, data: { error: "SLUG_TAKEN" } },
      });
    });
    expect(handled).toBe(false);
    expect(result.current.conflict).toBe(false);

    act(() => {
      handled = result.current.onSaveError({
        response: { status: 500, data: { error: "STALE_WRITE" } },
      });
    });
    expect(handled).toBe(false);

    act(() => {
      handled = result.current.onSaveError(STALE);
    });
    expect(handled).toBe(true);
    expect(result.current.conflict).toBe(true);
    expect(result.current.panel).not.toBeNull();
    expect(result.current.token).toBe("v1");
    expect(fetchFresh).not.toHaveBeenCalled();
  });

  it("reload resets the form onto the fresh version and closes", async () => {
    const fresh = { version: "v2", values: { name: "колеги" } };
    const { result, rerender, resetTo } = setup(() => Promise.resolve(fresh));
    act(() => {
      result.current.onSaveError(STALE);
    });

    await act(() => result.current.reload());
    // The caller's reset leaves the form clean.
    rerender({ isDirty: false, current: "v2" });

    expect(resetTo).toHaveBeenCalledWith(fresh);
    expect(result.current.conflict).toBe(false);
    expect(result.current.token).toBe("v2");
  });

  it("keepMine keeps the draft and moves the token onto the fresh version", async () => {
    const { result, resetTo } = setup(() =>
      Promise.resolve({ version: "v2", values: { name: "колеги" } }),
    );
    act(() => {
      result.current.onSaveError(STALE);
    });

    await act(() => result.current.keepMine());

    expect(resetTo).not.toHaveBeenCalled();
    expect(result.current.conflict).toBe(false);
    // Still dirty, now judged against v2 — the next save is a deliberate
    // overwrite.
    expect(result.current.token).toBe("v2");
  });

  it("shows busy while fetching and fetchFailed when the fetch fails, staying open", async () => {
    const pending = deferred<StaleWriteFresh<Values>>();
    const { result } = setup(() => pending.promise);
    act(() => {
      result.current.onSaveError(STALE);
    });

    let done!: Promise<void>;
    act(() => {
      done = result.current.keepMine();
    });
    expect(result.current.busy).toBe("keepMine");

    await act(async () => {
      pending.reject(new Error("Network Error"));
      await done;
    });

    expect(result.current.busy).toBeNull();
    expect(result.current.fetchFailed).toBe(true);
    expect(result.current.conflict).toBe(true);
    expect(result.current.token).toBe("v1");
  });

  it("ignores a fetch that settles after unmount", async () => {
    const pending = deferred<StaleWriteFresh<Values>>();
    const { result, unmount, resetTo } = setup(() => pending.promise);
    act(() => {
      result.current.onSaveError(STALE);
    });
    let done!: Promise<void>;
    act(() => {
      done = result.current.reload();
    });

    unmount();
    pending.resolve({ version: "v2", values: { name: "колеги" } });
    await done;

    expect(resetTo).not.toHaveBeenCalled();
  });

  it("closes, and disowns the fetch, when the operator discards the draft", async () => {
    const pending = deferred<StaleWriteFresh<Values>>();
    const { result, rerender, resetTo } = setup(() => pending.promise);
    act(() => {
      result.current.onSaveError(STALE);
    });
    let done!: Promise<void>;
    act(() => {
      done = result.current.reload();
    });

    rerender({ isDirty: false, current: "v1" });
    expect(result.current.conflict).toBe(false);

    await act(async () => {
      pending.resolve({ version: "v2", values: { name: "колеги" } });
      await done;
    });
    expect(resetTo).not.toHaveBeenCalled();
  });

  it("still opens for a stale 409 on a form that was never dirty", () => {
    const { result, rerender } = setup(jest.fn());
    rerender({ isDirty: false, current: "v1" });

    act(() => {
      result.current.onSaveError(STALE);
    });
    rerender({ isDirty: false, current: "v1" });

    expect(result.current.conflict).toBe(true);
  });

  it("rebaseAfterSave holds the base it is given while the draft stays dirty", () => {
    // A sibling write (the SEO logo) moved the version without touching the
    // form's fields: the base must stay that version's values, not follow a
    // later refetch that carries a colleague's save.
    const { result, rerender } = renderHook(
      ({ current, snapshot }: { current: string; snapshot: Values }) =>
        useStaleWriteGuard<Values>({
          isDirty: true,
          current,
          snapshot,
          fetchFresh: jest.fn(),
          resetTo: jest.fn(),
        }),
      { initialProps: { current: "v1", snapshot: { name: "початкова" } } },
    );

    act(() => {
      result.current.rebaseAfterSave("v2", { name: "початкова" });
    });
    rerender({ current: "v3", snapshot: { name: "колеги" } });

    expect(result.current.token).toBe("v2");
    expect(result.current.base).toEqual({ name: "початкова" });
  });
});
