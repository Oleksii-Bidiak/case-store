import { dict } from "@/shared/config";
import { resolveUiKey, resolveUiText, ui, ui3 } from "./ui";

describe("ui", () => {
  it("names a string leaf by its key and takes the text from the dictionary", () => {
    expect(ui("returns", "createAction")).toEqual({
      key: "returns.createAction",
      text: dict.returns.createAction,
    });
  });

  it("applies a function leaf to its arguments and keeps them", () => {
    expect(ui("returns", "decideHeading", false)).toEqual({
      key: "returns.decideHeading",
      text: dict.returns.decideHeading(false),
      args: [false],
    });
    expect(ui("returns", "restockUnits", 2).text).toBe(
      dict.returns.restockUnits(2),
    );
  });

  it("rejects a key that is not a leaf, at compile time", () => {
    // @ts-expect-error — `paymentLabels` is an object, not a name on screen.
    expect(() => ui("orderStatus", "paymentLabels")).toThrow();
    // @ts-expect-error — no such key in the block.
    expect(() => ui("returns", "noSuchKey")).toThrow();
  });
});

describe("ui3", () => {
  it("names a third-level leaf", () => {
    expect(ui3("orderStatus", "paymentLabels", "REFUNDED")).toEqual({
      key: "orderStatus.paymentLabels.REFUNDED",
      text: dict.orderStatus.paymentLabels.REFUNDED,
    });
  });

  it("names a string leaf of a sub-block that also holds functions", () => {
    expect(ui3("common", "registry", "filters")).toEqual({
      key: "common.registry.filters",
      text: dict.common.registry.filters,
    });
    // @ts-expect-error — a function leaf is not a name ui3 may take…
    void (() => ui3("common", "registry", "filtersApplied"));
    // @ts-expect-error — …and neither is a key the sub-block does not have.
    expect(() => ui3("common", "registry", "noSuchKey")).toThrow();
  });
});

describe("resolveUiKey / resolveUiText", () => {
  it("walks a dotted path through the dictionary", () => {
    expect(resolveUiKey("returns.createAction")).toBe(
      dict.returns.createAction,
    );
    expect(resolveUiKey("orderStatus.paymentLabels.PAID")).toBe(
      dict.orderStatus.paymentLabels.PAID,
    );
    expect(typeof resolveUiKey("returns.decideHeading")).toBe("function");
  });

  it("is undefined for a path that is not there", () => {
    expect(resolveUiKey("returns.nope")).toBeUndefined();
    expect(resolveUiKey("returns.createAction.deeper")).toBeUndefined();
    expect(resolveUiKey("nope")).toBeUndefined();
  });

  it("recomputes a stored label's text, function leaves included", () => {
    expect(resolveUiText(ui("returns", "restockUnits", 3))).toBe(
      dict.returns.restockUnits(3),
    );
    expect(resolveUiText({ key: "returns.nope", text: "x" })).toBeUndefined();
    expect(resolveUiText({ key: "orderStatus.paymentLabels", text: "x" })).toBe(
      undefined,
    );
  });
});
