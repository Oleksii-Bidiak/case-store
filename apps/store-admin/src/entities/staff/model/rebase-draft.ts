/**
 * Carry an unsaved grid of ticks onto a newer server set (TASK-2463).
 *
 * The draft is the operator's DELTA over the set they started from (`base`):
 * the boxes they ticked and the ones they unticked. When the server set moves
 * under an open, dirty form (another tab saved, a background refetch), that
 * delta is replayed on the new set — the operator's ticks survive and the
 * boxes they never touched follow the server, the per-box twin of RHF's
 * `keepDirtyValues` (forms.md Rule 2a). Before this the grid re-seeded from
 * the server on every change and silently wiped the unsaved ticks.
 *
 * Whether the save then overwrites the colleague is not decided here: the
 * optimistic-lock token stays on the version the operator started from, so
 * the save is still refused as stale (TASK-2537) until they answer the panel.
 */
export function rebasePermissionDraft(
  draft: ReadonlySet<string>,
  base: readonly string[],
  server: readonly string[],
): Set<string> {
  const before = new Set(base);
  const next = new Set(server);
  for (const key of draft) {
    if (!before.has(key)) next.add(key);
  }
  for (const key of before) {
    if (!draft.has(key)) next.delete(key);
  }
  return next;
}
