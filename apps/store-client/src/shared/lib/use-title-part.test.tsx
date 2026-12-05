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
});
