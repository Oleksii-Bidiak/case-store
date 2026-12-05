import { formatShortId } from "./short-id";

describe("formatShortId", () => {
  it("is # + the first 8 characters of the id, upper-cased", () => {
    expect(formatShortId("7c1e9a42-5b1d-4e8a-9c6f-2d7b8e1a4c50")).toBe(
      "#7C1E9A42",
    );
  });

  it("does not pad or ellipsise a short id", () => {
    expect(formatShortId("ab12")).toBe("#AB12");
  });
});
