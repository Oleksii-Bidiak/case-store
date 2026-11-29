/** One replay request: set `value` on exactly these ids. */
export interface BulkUndoStep<V> {
  value: V;
  ids: string[];
}

/**
 * The inverse of one bulk write: one step per distinct PREVIOUS value. A screen
 * may extend it with its own fields (the product list adds `kind`); the helpers
 * below keep them.
 */
export interface BulkUndoPlan<V> {
  steps: BulkUndoStep<V>[];
}

/**
 * Build the inverse of a bulk write BEFORE it runs (TASK-837, generalised for
 * every registry in TASK-2539).
 *
 * The rows are read off the screen the operator is looking at — the same objects
 * the selection was made from — and grouped by their PREVIOUS value
 * (`readPrevious`), because the only undo the API offers is the forward endpoint
 * itself: «put these back to X» is one request per distinct X. Rows that already
 * held the new value are left out: nothing changed for them, so there is nothing
 * to put back, and a write would only bump `updatedAt`.
 *
 * `normalise` is applied to `nextValue` before it is compared — the product
 * colour is written trimmed, so « Чорний» over «Чорний» changes nothing.
 *
 * Returns `null` when no selected row would change — there is nothing to undo,
 * so the screen should not offer to.
 *
 * Ids missing from `rows` are skipped rather than guessed at: this only happens
 * if the list refetched between the click and the snapshot, and inventing a
 * previous value would be worse than not restoring one.
 */
export function buildBulkUndoPlan<R extends { id: string }, V>(
  ids: readonly string[],
  rows: readonly R[],
  readPrevious: (row: R) => V,
  nextValue: V,
  normalise?: (value: V) => V,
): BulkUndoPlan<V> | null {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const next = normalise ? normalise(nextValue) : nextValue;
  // Map keys keep insertion order, so the replay order is stable and testable.
  const groups = new Map<V, string[]>();

  for (const id of ids) {
    const row = byId.get(id);
    if (!row) continue;
    const previous = readPrevious(row);
    if (previous === next) continue;
    const bucket = groups.get(previous);
    if (bucket) bucket.push(id);
    else groups.set(previous, [id]);
  }

  if (groups.size === 0) return null;
  return {
    steps: [...groups].map(([value, stepIds]) => ({ value, ids: stepIds })),
  };
}

/**
 * The plan minus ids the forward write did NOT touch (TASK-2573): a bulk show
 * leaves unready products hidden and reports them as skipped — they never
 * changed, so the undo must not write them either. Steps left empty are
 * dropped; `null` when nothing is left to undo. Extra plan fields are kept.
 */
export function withoutIds<P extends BulkUndoPlan<unknown>>(
  plan: P | null,
  excluded: readonly string[],
): P | null {
  if (!plan || excluded.length === 0) return plan;
  const skip = new Set(excluded);
  const steps = plan.steps
    .map((step) => ({ ...step, ids: step.ids.filter((id) => !skip.has(id)) }))
    .filter((step) => step.ids.length > 0);
  return steps.length > 0 ? { ...plan, steps } : null;
}

/** How many rows an undo plan touches. */
export function countPlanIds(plan: BulkUndoPlan<unknown>): number {
  return plan.steps.reduce((sum, step) => sum + step.ids.length, 0);
}

/** Every id an undo plan touches, in replay order. */
export function planIds(plan: BulkUndoPlan<unknown>): string[] {
  return plan.steps.flatMap((step) => step.ids);
}
