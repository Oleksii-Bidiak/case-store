import { collectionVersion } from '../common/concurrency';

/**
 * The version and the advisory lock of the search-synonym list (TASK-2537). The list is
 * written WHOLE and has no version column, so its version is a fingerprint of the stored
 * groups ({@link collectionVersion}) — each with its position, so a re-order is a change.
 * An empty table (never saved: search runs on the built-in dictionary) is a list too, with
 * a version of its own, so the very first save is guarded like every other.
 *
 * EVERY writer of `search_synonym_groups` takes the lock inside its transaction — today
 * `PUT /admin/search/synonyms` alone. One global list → one lock with no scope. No reorder
 * uses this namespace.
 */
export const SEARCH_SYNONYMS_LOCK_RESOURCE = 'search-synonyms';

/** One item per stored group: its position and its terms as stored. */
export function synonymListItems(groups: readonly (readonly string[])[]): string[] {
  return groups.map((terms, position) => `${position}=${JSON.stringify(terms)}`);
}

export function synonymListVersionOf(groups: readonly (readonly string[])[]): string {
  return collectionVersion(synonymListItems(groups));
}
