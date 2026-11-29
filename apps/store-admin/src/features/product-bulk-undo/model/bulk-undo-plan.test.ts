import { buildBulkUndoPlan, withoutIds } from "./bulk-undo-plan";

// The generic grouping rules are tested in `shared/lib/bulk-undo`; this covers
// what the product adapter adds: the three kinds, the colour axis, the tag.
const rows = [
  { id: "a", isActive: true, groupId: "g1", attributes: { Колір: "Чорний" } },
  { id: "b", isActive: false, groupId: null, attributes: {} },
  {
    id: "c",
    isActive: false,
    groupId: "g1",
    attributes: { color: " Чорний " },
  },
];

describe("buildBulkUndoPlan — products (TASK-837)", () => {
  it("tags the plan with its kind and groups by previous isActive", () => {
    expect(buildBulkUndoPlan("status", ["a", "b", "c"], rows, true)).toEqual({
      kind: "status",
      steps: [{ value: false, ids: ["b", "c"] }],
    });
  });

  it("keeps null as its own group for groups and colours", () => {
    expect(buildBulkUndoPlan("group", ["a", "b", "c"], rows, "g2")).toEqual({
      kind: "group",
      steps: [
        { value: "g1", ids: ["a", "c"] },
        { value: null, ids: ["b"] },
      ],
    });
    expect(buildBulkUndoPlan("color", ["a", "b", "c"], rows, "Білий")).toEqual({
      kind: "color",
      steps: [
        { value: "Чорний", ids: ["a", "c"] },
        { value: null, ids: ["b"] },
      ],
    });
  });

  it("compares colours trimmed, so re-applying the same colour offers nothing", () => {
    expect(buildBulkUndoPlan("color", ["a", "c"], rows, " Чорний")).toBeNull();
  });

  it("does not trim a group id", () => {
    expect(buildBulkUndoPlan("group", ["a"], rows, " g1")).toEqual({
      kind: "group",
      steps: [{ value: "g1", ids: ["a"] }],
    });
  });

  it("keeps the kind when skipped products are dropped (TASK-2573)", () => {
    const plan = buildBulkUndoPlan("group", ["a", "b", "c"], rows, "g2");
    expect(withoutIds(plan, ["b", "c"])).toEqual({
      kind: "group",
      steps: [{ value: "g1", ids: ["a"] }],
    });
  });
});
