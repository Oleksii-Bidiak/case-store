import { act, renderHook } from "@testing-library/react";
import { UNDO_WINDOW_MS } from "@/shared/lib/list-reorder/use-reorder-lifecycle";
import { toast } from "@/shared/ui/toast";
import type { BulkUndoPlan } from "./bulk-undo-plan";
import { useBulkUndo, type BulkUndoTexts } from "./use-bulk-undo";
import { useRegistryUndoOffer } from "./use-registry-undo-offer";

const mockAnnounceAssertive = jest.fn();
jest.mock("@/shared/ui/live-announcer", () => ({
  useAnnouncer: () => ({
    announcePolite: jest.fn(),
    announceAssertive: mockAnnounceAssertive,
  }),
}));

jest.mock("@/shared/ui/toast", () => ({
  toast: {
    undo: jest.fn(() => "undo-toast"),
    dismiss: jest.fn(),
  },
}));

const texts: BulkUndoTexts = {
  announceUndoAvailable: (count, label) => `available ${count} ${label}`,
  undoLabel: "Скасувати",
  announceUndoing: (count) => `undoing ${count}`,
  announceUndone: (count) => `undone ${count}`,
  announceUndoFailed: "failed",
  announceUndoMissing: (restored, missing) => `missing ${restored} ${missing}`,
};

const PLAN: BulkUndoPlan<string> = {
  steps: [
    { value: "NEW", ids: ["a", "b"] },
    { value: "READ", ids: ["c"] },
    { value: "ARCHIVED", ids: ["d"] },
  ],
};

/** Let the awaited steps settle (real microtasks under fake timers). */
async function flush() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

function setup(runStep: jest.Mock = jest.fn(async () => 0)) {
  const onSettled = jest.fn();
  const hook = renderHook(() =>
    useBulkUndo<string>({ runStep, onSettled, texts }),
  );
  return { ...hook, runStep, onSettled };
}

beforeEach(() => {
  jest.useFakeTimers();
  (toast.undo as jest.Mock).mockClear();
  (toast.dismiss as jest.Mock).mockClear();
  mockAnnounceAssertive.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("useBulkUndo (TASK-2539)", () => {
  it("offers nothing until a prepared write is committed", () => {
    const { result } = setup();
    expect(result.current.canUndo).toBe(false);

    act(() => result.current.prepare(null));
    let count: number | null = 0;
    act(() => {
      count = result.current.commit();
    });
    expect(count).toBeNull();
    expect(result.current.canUndo).toBe(false);
  });

  it("replays one step per previous value, then settles once with the whole plan", async () => {
    const { result, runStep, onSettled } = setup();
    act(() => result.current.prepare(PLAN));
    let count: number | null = null;
    act(() => {
      count = result.current.commit();
    });
    expect(count).toBe(4);
    expect(result.current.canUndo).toBe(true);

    act(() => result.current.undo());
    await flush();

    expect(runStep.mock.calls.map(([value, ids]) => [value, ids])).toEqual([
      ["NEW", ["a", "b"]],
      ["READ", ["c"]],
      ["ARCHIVED", ["d"]],
    ]);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(PLAN);
    expect(result.current.canUndo).toBe(false);
  });

  it("leaves the rows the write skipped out of the offer", async () => {
    const { result, runStep } = setup();
    act(() => result.current.prepare(PLAN));
    act(() => {
      result.current.commit(["c"]);
    });

    act(() => result.current.undo());
    await flush();
    expect(runStep.mock.calls.map(([value]) => value)).toEqual([
      "NEW",
      "ARCHIVED",
    ]);
  });

  it("lapses after the undo window — and then replays nothing", async () => {
    const { result, runStep } = setup();
    act(() => result.current.prepare(PLAN));
    act(() => {
      result.current.commit();
    });

    act(() => jest.advanceTimersByTime(UNDO_WINDOW_MS - 1));
    expect(result.current.canUndo).toBe(true);
    act(() => jest.advanceTimersByTime(1));
    expect(result.current.canUndo).toBe(false);

    act(() => result.current.undo());
    await flush();
    expect(runStep).not.toHaveBeenCalled();
  });

  it("after a partial failure still tries the later steps, then retries only the failed one", async () => {
    const runStep = jest
      .fn()
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(0);
    const { result, onSettled } = setup(runStep);
    act(() => result.current.prepare(PLAN));
    act(() => {
      result.current.commit();
    });

    act(() => result.current.undo());
    await flush();
    // The failing READ step does not hold back ARCHIVED.
    expect(runStep.mock.calls.map(([value]) => value)).toEqual([
      "NEW",
      "READ",
      "ARCHIVED",
    ]);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(mockAnnounceAssertive).toHaveBeenLastCalledWith("failed");
    // Still on offer, with only the failed step.
    expect(result.current.canUndo).toBe(true);

    act(() => result.current.undo());
    await flush();
    expect(runStep.mock.calls.slice(3).map(([value]) => value)).toEqual([
      "READ",
    ]);
    expect(onSettled).toHaveBeenCalledTimes(2);
    expect(result.current.canUndo).toBe(false);
  });

  it("drops a step whose rows were deleted meanwhile (404) and says so", async () => {
    const gone = Object.assign(new Error("gone"), {
      response: { status: 404 },
    });
    const runStep = jest
      .fn()
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(gone)
      .mockResolvedValue(0);
    const { result } = setup(runStep);
    act(() => result.current.prepare(PLAN));
    act(() => {
      result.current.commit();
    });

    act(() => result.current.undo());
    await flush();
    expect(runStep).toHaveBeenCalledTimes(3);
    // NEW (2) and ARCHIVED (1) are back; READ (1) can never be replayed.
    expect(mockAnnounceAssertive).toHaveBeenLastCalledWith("missing 3 1");
    expect(result.current.canUndo).toBe(false);
  });

  it("a repeated write that changed nothing keeps the earlier offer", async () => {
    const { result, runStep } = setup();
    act(() => result.current.prepare(PLAN));
    act(() => {
      result.current.commit();
    });
    let count: number | null = 0;
    act(() => result.current.prepare(null));
    act(() => {
      count = result.current.commit();
    });
    expect(count).toBeNull();
    expect(result.current.canUndo).toBe(true);

    act(() => result.current.undo());
    await flush();
    expect(runStep).toHaveBeenCalledTimes(3);
  });

  it("a partial failure does not buy a fresh window", async () => {
    const runStep = jest
      .fn()
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(new Error("boom"));
    const { result } = setup(runStep);
    act(() => result.current.prepare(PLAN));
    act(() => {
      result.current.commit();
    });

    act(() => jest.advanceTimersByTime(UNDO_WINDOW_MS - 10));
    act(() => result.current.undo());
    await flush();
    expect(result.current.canUndo).toBe(true);

    act(() => jest.advanceTimersByTime(10));
    expect(result.current.canUndo).toBe(false);
  });
});

describe("useRegistryUndoOffer (TASK-2539)", () => {
  function setupOffer(forwardPending: boolean) {
    const runStep = jest.fn(async () => 0);
    return renderHook(
      ({ pending }: { pending: boolean }) => {
        const bulkUndo = useBulkUndo<string>({ runStep, texts });
        const offer = useRegistryUndoOffer({
          bulkUndo,
          forwardPending: pending,
          label: "Скасувати останню масову дію",
          itemForms: ["рядок", "рядки", "рядків"],
        });
        return { bulkUndo, offer, runStep };
      },
      { initialProps: { pending: forwardPending } },
    );
  }

  it("toasts the counted change and enables the «⋯» item", () => {
    const { result } = setupOffer(false);
    expect(result.current.offer.overflowItem.disabled).toBe(true);

    act(() => result.current.bulkUndo.prepare(PLAN));
    act(() => result.current.offer.offerUndo((label) => `Змінено: ${label}`));

    expect(toast.undo).toHaveBeenCalledWith(
      "Змінено: 4 рядки",
      expect.objectContaining({ onUndo: expect.any(Function) }),
    );
    expect(result.current.offer.overflowItem).toMatchObject({
      label: "Скасувати останню масову дію",
      disabled: false,
    });
  });

  it("is gated on the screen's forward writes, in the menu and the toast", async () => {
    const { result, rerender } = setupOffer(false);
    act(() => result.current.bulkUndo.prepare(PLAN));
    act(() => result.current.offer.offerUndo((label) => label));
    const { onUndo } = (toast.undo as jest.Mock).mock.calls[0][1] as {
      onUndo: () => void;
    };

    rerender({ pending: true });
    expect(result.current.offer.undoAvailable).toBe(false);
    expect(result.current.offer.overflowItem.disabled).toBe(true);
    act(() => onUndo());
    await flush();
    expect(result.current.runStep).not.toHaveBeenCalled();

    rerender({ pending: false });
    act(() => onUndo());
    await flush();
    expect(result.current.runStep).toHaveBeenCalledTimes(3);
  });

  it("the menu item dismisses the toast before replaying", async () => {
    const { result } = setupOffer(false);
    act(() => result.current.bulkUndo.prepare(PLAN));
    act(() => result.current.offer.offerUndo((label) => label));

    act(() => result.current.offer.overflowItem.onSelect?.());
    await flush();
    expect(toast.dismiss).toHaveBeenCalledWith("undo-toast");
    expect(result.current.runStep).toHaveBeenCalledTimes(3);
  });

  it("offers no toast when nothing changed", () => {
    const { result } = setupOffer(false);
    act(() => result.current.bulkUndo.prepare(null));
    act(() => result.current.offer.offerUndo((label) => label));
    expect(toast.undo).not.toHaveBeenCalled();
  });
});
