import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { WriteMessage } from "./cross-tab-sync";
import {
  CROSS_TAB_REFRESH_DEBOUNCE_MS,
  useCrossTabRefresh,
} from "./use-cross-tab-refresh";

// The channel itself is covered in `cross-tab-sync.test.ts`; here the other
// tab is a captured listener, so the debounce runs on fake timers.
let deliver: ((message: WriteMessage) => void) | null = null;
const unsubscribe = jest.fn();
jest.mock("./cross-tab-sync", () => ({
  ...jest.requireActual("./cross-tab-sync"),
  subscribeToWrites: (listener: (message: WriteMessage) => void) => {
    deliver = listener;
    return () => {
      deliver = null;
      unsubscribe();
    };
  },
}));

const otherTabWrote = () => deliver?.({ type: "written", at: Date.now() });

function setup(visibility: DocumentVisibilityState) {
  jest.spyOn(document, "visibilityState", "get").mockReturnValue(visibility);
  const queryClient = new QueryClient();
  const invalidate = jest
    .spyOn(queryClient, "invalidateQueries")
    .mockResolvedValue();
  const refetch = jest.spyOn(queryClient, "refetchQueries").mockResolvedValue();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useCrossTabRefresh(), { wrapper });
  return { invalidate, refetch, ...hook };
}

describe("useCrossTabRefresh (TASK-2540)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    // The previous test's hook unmounts in RTL's cleanup, after its afterEach.
    unsubscribe.mockClear();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("marks the whole cache stale and refetches what is on screen in a visible tab", () => {
    const { invalidate, refetch } = setup("visible");

    act(() => {
      otherTabWrote();
      jest.advanceTimersByTime(CROSS_TAB_REFRESH_DEBOUNCE_MS);
    });

    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledWith({ refetchType: "none" });
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(refetch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "active" }),
      { cancelRefetch: false },
    );
  });

  it("only marks stale in a hidden tab — the focus refetch does the rest", () => {
    const { invalidate, refetch } = setup("hidden");

    act(() => {
      otherTabWrote();
      jest.advanceTimersByTime(CROSS_TAB_REFRESH_DEBOUNCE_MS);
    });

    expect(invalidate).toHaveBeenCalledWith({ refetchType: "none" });
    expect(refetch).not.toHaveBeenCalled();
  });

  it("folds a burst (a multi-step undo) into one refresh", () => {
    const { invalidate, refetch } = setup("visible");

    act(() => {
      for (let step = 0; step < 5; step += 1) {
        otherTabWrote();
        jest.advanceTimersByTime(CROSS_TAB_REFRESH_DEBOUNCE_MS - 50);
      }
    });
    expect(refetch).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("unsubscribes on unmount and drops a pending refresh", () => {
    const { refetch, unmount } = setup("visible");

    act(() => {
      otherTabWrote();
    });
    unmount();
    act(() => {
      jest.advanceTimersByTime(CROSS_TAB_REFRESH_DEBOUNCE_MS);
    });

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(refetch).not.toHaveBeenCalled();
  });
});
