import { readColorAxis } from "@/shared/lib/color-axis";
import {
  buildBulkUndoPlan as buildPlan,
  type BulkUndoStep as Step,
} from "@/shared/lib/bulk-undo";

/** The three bulk writes on the product list that can be taken back. */
export type BulkUndoKind = "status" | "group" | "color";

/** The value each kind writes: `isActive`, `groupId`, colour. */
export type BulkUndoValue<K extends BulkUndoKind> = K extends "status"
  ? boolean
  : string | null;

/** One replay request: set `value` on exactly these ids. */
export type BulkUndoStep<K extends BulkUndoKind = BulkUndoKind> = Step<
  BulkUndoValue<K>
>;

/** The shared plan (`shared/lib/bulk-undo`) tagged with the endpoint it replays. */
export interface BulkUndoPlan<K extends BulkUndoKind = BulkUndoKind> {
  kind: K;
  steps: BulkUndoStep<K>[];
}

/** The fields of a list row the snapshot reads. */
export interface BulkUndoRow {
  id: string;
  isActive: boolean;
  groupId?: string | null;
  attributes?: unknown;
}

function previousValue(
  kind: BulkUndoKind,
  row: BulkUndoRow,
): boolean | string | null {
  switch (kind) {
    case "status":
      return row.isActive;
    case "group":
      return row.groupId ?? null;
    case "color":
      return readColorAxis(row.attributes);
  }
}

/** The colour is written trimmed, so it is compared trimmed. */
function normalise(
  kind: BulkUndoKind,
): ((value: boolean | string | null) => boolean | string | null) | undefined {
  return kind === "color"
    ? (value) => (typeof value === "string" ? value.trim() : value)
    : undefined;
}

/**
 * The product adapter over the shared `buildBulkUndoPlan` (TASK-837 → TASK-2539):
 * reads `isActive`, `groupId` or the colour AXIS (`readColorAxis`) as the
 * previous value, and tags the plan with its `kind` so the undo knows which
 * forward endpoint to replay. See the shared builder for the rules.
 */
export function buildBulkUndoPlan<K extends BulkUndoKind>(
  kind: K,
  ids: readonly string[],
  rows: readonly BulkUndoRow[],
  nextValue: BulkUndoValue<K>,
): BulkUndoPlan<K> | null {
  const plan = buildPlan<BulkUndoRow, boolean | string | null>(
    ids,
    rows,
    (row) => previousValue(kind, row),
    nextValue,
    normalise(kind),
  );
  if (!plan) return null;
  return { kind, steps: plan.steps as BulkUndoStep<K>[] };
}

export { countPlanIds, withoutIds } from "@/shared/lib/bulk-undo";
