import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import {
  RETURN_REFETCH_AFTER_MS,
  useRefetchOnReturn,
} from "./use-refetch-on-return";

let visibility: DocumentVisibilityState = "visible";

function switchTo(next: DocumentVisibilityState, afterMs = 0) {
  act(() => {
    jest.advanceTimersByTime(afterMs);
    visibility = next;
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function setup(initial: DocumentVisibilityState = "visible") {
  visibility = initial;
  jest
    .spyOn(document, "visibilityState", "get")
    .mockImplementation(() => visibility);
  const queryClient = new QueryClient();
  const invalidate = jest
    .spyOn(queryClient, "invalidateQueries")
    .mockResolvedValue();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useRefetchOnReturn(), { wrapper });
  return { invalidate, ...hook };
}

describe("useRefetchOnReturn (TASK-2540)", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("does nothing on the initial load", () => {
    const { invalidate } = setup();
    act(() => {
      jest.advanceTimersByTime(RETURN_REFETCH_AFTER_MS * 2);
    });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("re-reads the active queries after an absence of 30 s or more", () => {
    const { invalidate } = setup();

    switchTo("hidden");
    switchTo("visible", RETURN_REFETCH_AFTER_MS);

    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ type: "active" }),
      { cancelRefetch: false },
    );
  });

  it("ignores a quick glance at another tab", () => {
    const { invalidate } = setup();

    switchTo("hidden");
    switchTo("visible", RETURN_REFETCH_AFTER_MS - 1);

    expect(invalidate).not.toHaveBeenCalled();
  });

  it("measures each absence on its own", () => {
    const { invalidate } = setup();

    switchTo("hidden");
    switchTo("visible", RETURN_REFETCH_AFTER_MS);
    switchTo("hidden", 60_000);
    switchTo("visible", 1_000);

    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("counts a tab opened in the background from its mount", () => {
    const { invalidate } = setup("hidden");

    switchTo("visible", RETURN_REFETCH_AFTER_MS);

    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("stops listening on unmount", () => {
    const { invalidate, unmount } = setup();

    switchTo("hidden");
    unmount();
    switchTo("visible", RETURN_REFETCH_AFTER_MS);

    expect(invalidate).not.toHaveBeenCalled();
  });
});
