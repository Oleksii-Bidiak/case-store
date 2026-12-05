import { renderHook } from "@testing-library/react";
import { useTitlePart } from "./use-title-part";

describe("useTitlePart (TASK-2051)", () => {
  it("swaps the part and keeps the rest of the title", () => {
    document.title = "Замовлення | CaseStore";

    renderHook(() => useTitlePart("Замовлення", "Замовлення #10045"));

    expect(document.title).toBe("Замовлення #10045 | CaseStore");
  });

  it("waits while the target is not known yet", () => {
    document.title = "Замовлення | CaseStore";

    const { rerender } = renderHook(
      ({ to }: { to: string | null }) => useTitlePart("Замовлення", to),
      { initialProps: { to: null as string | null } },
    );
    expect(document.title).toBe("Замовлення | CaseStore");

    rerender({ to: "Замовлення #10045" });
    expect(document.title).toBe("Замовлення #10045 | CaseStore");
  });

  it("does not apply the swap twice", () => {
    document.title = "Замовлення #10045 | CaseStore";

    renderHook(() => useTitlePart("Замовлення", "Замовлення #10045"));

    expect(document.title).toBe("Замовлення #10045 | CaseStore");
  });

  it("leaves a title that does not carry the part alone", () => {
    document.title = "Кошик | CaseStore";

    renderHook(() => useTitlePart("Замовлення", "Замовлення #10045"));

    expect(document.title).toBe("Кошик | CaseStore");
  });

  it("gives the part back when the target goes away, so the next order starts clean", () => {
    document.title = "Замовлення | CaseStore";

    const { rerender } = renderHook(
      ({ to }: { to: string | null }) => useTitlePart("Замовлення", to),
      { initialProps: { to: "Замовлення #10001" as string | null } },
    );
    expect(document.title).toBe("Замовлення #10001 | CaseStore");

    // The next order is still loading: the tab must not keep the old number.
    rerender({ to: null });
    expect(document.title).toBe("Замовлення | CaseStore");

    rerender({ to: "Замовлення #10002" });
    expect(document.title).toBe("Замовлення #10002 | CaseStore");
  });

  it("swaps one order number for another without stacking them", () => {
    document.title = "Замовлення | CaseStore";

    const { rerender } = renderHook(
      ({ to }: { to: string }) => useTitlePart("Замовлення", to),
      { initialProps: { to: "Замовлення #10001" } },
    );
    rerender({ to: "Замовлення #10002" });

    expect(document.title).toBe("Замовлення #10002 | CaseStore");
  });

  it("gives the part back on unmount and leaves a title set by the next page alone", () => {
    document.title = "Замовлення | CaseStore";
    const first = renderHook(() =>
      useTitlePart("Замовлення", "Замовлення #10001"),
    );
    first.unmount();
    expect(document.title).toBe("Замовлення | CaseStore");

    const second = renderHook(() =>
      useTitlePart("Замовлення", "Замовлення #10001"),
    );
    document.title = "Кошик | CaseStore";
    second.unmount();
    expect(document.title).toBe("Кошик | CaseStore");
  });
});
