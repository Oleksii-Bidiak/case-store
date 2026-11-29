import {
  buildBulkUndoPlan,
  countPlanIds,
  planIds,
  withoutIds,
} from "./bulk-undo-plan";

interface Row {
  id: string;
  status: string | null;
}

const rows: Row[] = [
  { id: "a", status: "NEW" },
  { id: "b", status: "READ" },
  { id: "c", status: "NEW" },
  { id: "d", status: null },
];
const readStatus = (row: Row) => row.status;

describe("buildBulkUndoPlan (TASK-837 → TASK-2539)", () => {
  it("groups the selection by previous value, in selection order", () => {
    expect(
      buildBulkUndoPlan(["a", "b", "c", "d"], rows, readStatus, "ARCHIVED"),
    ).toEqual({
      steps: [
        { value: "NEW", ids: ["a", "c"] },
        { value: "READ", ids: ["b"] },
        { value: null, ids: ["d"] },
      ],
    });
  });

  it("skips rows that already hold the new value", () => {
    expect(buildBulkUndoPlan(["a", "b", "c"], rows, readStatus, "NEW")).toEqual(
      { steps: [{ value: "READ", ids: ["b"] }] },
    );
  });

  it("returns null when nothing would change", () => {
    expect(buildBulkUndoPlan(["a", "c"], rows, readStatus, "NEW")).toBeNull();
    expect(buildBulkUndoPlan([], rows, readStatus, "NEW")).toBeNull();
  });

  it("skips ids that are not on the page instead of guessing", () => {
    const plan = buildBulkUndoPlan(["b", "zzz"], rows, readStatus, "NEW");
    expect(plan).toEqual({ steps: [{ value: "READ", ids: ["b"] }] });
    expect(countPlanIds(plan!)).toBe(1);
  });

  it("normalises the next value before comparing it", () => {
    const trim = (value: string | null) => value?.trim() ?? null;
    expect(
      buildBulkUndoPlan(["a", "c"], rows, readStatus, " NEW ", trim),
    ).toBeNull();
  });

  it("works for booleans", () => {
    const flags = [
      { id: "x", isActive: true },
      { id: "y", isActive: false },
    ];
    expect(
      buildBulkUndoPlan(["x", "y"], flags, (row) => row.isActive, false),
    ).toEqual({ steps: [{ value: true, ids: ["x"] }] });
  });
});

describe("withoutIds (TASK-2573)", () => {
  const plan = buildBulkUndoPlan(["a", "b", "c"], rows, readStatus, "ARCHIVED");

  it("drops the excluded ids, and steps left empty", () => {
    expect(withoutIds(plan, ["b", "c"])).toEqual({
      steps: [{ value: "NEW", ids: ["a"] }],
    });
  });

  it("keeps the caller's extra plan fields", () => {
    const tagged = { kind: "status" as const, steps: plan!.steps };
    expect(withoutIds(tagged, ["b"])).toEqual({
      kind: "status",
      steps: [{ value: "NEW", ids: ["a", "c"] }],
    });
  });

  it("is null once every id is excluded", () => {
    expect(withoutIds(plan, ["a", "b", "c"])).toBeNull();
  });

  it("returns the plan as-is when nothing is excluded", () => {
    expect(withoutIds(plan, [])).toBe(plan);
    expect(withoutIds(null, ["a"])).toBeNull();
  });
});

describe("countPlanIds / planIds", () => {
  it("counts and lists every id the plan touches", () => {
    const plan = buildBulkUndoPlan(["a", "b", "c"], rows, readStatus, "X")!;
    expect(countPlanIds(plan)).toBe(3);
    expect(planIds(plan)).toEqual(["a", "c", "b"]);
  });
});
