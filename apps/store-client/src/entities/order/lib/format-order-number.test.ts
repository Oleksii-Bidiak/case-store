import { formatOrderNumber } from "./format-order-number";

describe("formatOrderNumber (TASK-2051)", () => {
  it("is # + the human number", () => {
    expect(formatOrderNumber(10045)).toBe("#10045");
  });

  it("accepts the digits as a string — the public lookup returns them that way", () => {
    expect(formatOrderNumber("10045")).toBe("#10045");
  });
});
