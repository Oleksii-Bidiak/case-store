import type { QueryClient, QueryKey } from "@tanstack/react-query";

interface ListEnvelope<T> {
  data: T[];
}

function isListEnvelope<T>(value: unknown): value is ListEnvelope<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { data?: unknown }).data)
  );
}

/**
 * Write a fresh copy of one row into every cached page of a `{ data: T[] }` list
 * (TASK-2673, forms.md Rule 8d).
 *
 * A row action (publish / unpublish) answers with the row itself. Putting it into
 * the cache at once means a second click on the same row, before the list refetch
 * lands, sends the NEW `updatedAt` — not the one the server has just replaced,
 * which would be a false 409.
 *
 * `queryKey` is a prefix: every page, filter and counter variant under it is
 * patched. A cache entry without the row, or not shaped as a list, is untouched.
 * Pure — no "use client", safe in the `shared/lib` barrel.
 */
export function replaceListItem<T extends { id: string }>(
  queryClient: QueryClient,
  queryKey: QueryKey,
  item: T,
): void {
  queryClient.setQueriesData<unknown>({ queryKey }, (old: unknown) => {
    if (!isListEnvelope<T>(old)) return old;
    if (!old.data.some((row) => row.id === item.id)) return old;
    return {
      ...old,
      data: old.data.map((row) => (row.id === item.id ? item : row)),
    };
  });
}
