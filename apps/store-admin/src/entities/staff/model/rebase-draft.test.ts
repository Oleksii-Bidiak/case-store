import { rebasePermissionDraft } from "./rebase-draft";

const sorted = (set: Set<string>) => [...set].sort();

describe("rebasePermissionDraft (TASK-2463)", () => {
  it("keeps a tick the operator added when the server set moves", () => {
    const next = rebasePermissionDraft(
      new Set(["orders:read", "payments:read"]),
      ["orders:read"],
      ["orders:read", "returns:read"],
    );
    expect(sorted(next)).toEqual([
      "orders:read",
      "payments:read",
      "returns:read",
    ]);
  });

  it("keeps an untick the operator made", () => {
    const next = rebasePermissionDraft(
      new Set(["returns:read"]),
      ["orders:read", "returns:read"],
      ["orders:read", "returns:read", "reviews:read"],
    );
    expect(sorted(next)).toEqual(["returns:read", "reviews:read"]);
  });

  it("follows the server in the boxes the operator never touched", () => {
    const next = rebasePermissionDraft(
      new Set(["orders:read", "payments:read"]),
      ["orders:read", "returns:read"],
      ["orders:read"],
    );
    // returns:read was unticked by the operator AND removed by the colleague.
    expect(sorted(next)).toEqual(["orders:read", "payments:read"]);
  });

  it("is the server set itself for a clean draft", () => {
    const next = rebasePermissionDraft(
      new Set(["orders:read"]),
      ["orders:read"],
      ["returns:read"],
    );
    expect(sorted(next)).toEqual(["returns:read"]);
  });
});
