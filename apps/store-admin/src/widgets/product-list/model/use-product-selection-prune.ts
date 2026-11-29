"use client";

import { useEffect, useMemo, useRef } from "react";
import { useQueries } from "@tanstack/react-query";
import {
  getProductControllerAdminFindAllQueryOptions,
  type ProductControllerAdminFindAllParams,
  type ProductEntity,
} from "@/entities/product";

/** The API caps `ids` (and the page size) at 100 per request. */
export const PRUNE_CHUNK_SIZE = 100;

/** The list filter the selection was made under — no page, size or sort. */
export type ProductSelectionFilter = Omit<
  ProductControllerAdminFindAllParams,
  "page" | "limit" | "sortBy" | "sortOrder" | "ids"
>;

export interface UseProductSelectionPruneOptions {
  /** The whole kept selection, on this page or not. */
  selectedIds: ReadonlySet<string>;
  /** Ids of the rows on the current page — the page itself vouches for them. */
  pageIds: readonly string[];
  filter: ProductSelectionFilter;
  /** Off while the screen cannot bulk-act or its own page is still loading. */
  enabled: boolean;
  /** Every off-page selected row the re-check returned, for the undo snapshot. */
  onRows: (rows: readonly ProductEntity[]) => void;
  /** Selected ids that no longer exist or left the filter. */
  onPruned: (ids: string[]) => void;
}

function chunk(ids: readonly string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

/**
 * Re-checks a kept product selection against the current filter (TASK-2530).
 *
 * The selection now survives a reload and every bulk action, so it can hold
 * rows that were deleted since, or that the last bulk write moved out of the
 * filter (hidden under «Активні»). For the selected ids NOT on the current
 * page it asks the admin list for `filter + ids`, in chunks of
 * {@link PRUNE_CHUNK_SIZE}; whatever is missing from the answers is reported
 * through `onPruned`, and whatever came back through `onRows` — the undo
 * snapshot reads those rows, so a pick made before a reload is still restored
 * to its own previous value.
 *
 * The queries sit under the admin list key, so the list invalidation after
 * each bulk write re-runs them. Nothing is reported while any of them is
 * loading, refetching or failed: an error must never empty the selection.
 *
 * Returns whether a re-check is still in flight. Until it lands the undo
 * snapshot lacks those rows (or holds their values from before the last write),
 * so the caller keeps the bulk actions disabled meanwhile. A failed re-check
 * does not block them: the selection stays, the undo just covers fewer rows.
 */
export function useProductSelectionPrune({
  selectedIds,
  pageIds,
  filter,
  enabled,
  onRows,
  onPruned,
}: UseProductSelectionPruneOptions): boolean {
  const offPage = useMemo(() => {
    const onPage = new Set(pageIds);
    // Sorted, so the chunks — and their query keys — do not depend on the
    // order the operator ticked the boxes in.
    return [...selectedIds].filter((id) => !onPage.has(id)).sort();
  }, [pageIds, selectedIds]);

  const chunks = useMemo(() => chunk(offPage, PRUNE_CHUNK_SIZE), [offPage]);

  const results = useQueries({
    queries: chunks.map((ids) =>
      getProductControllerAdminFindAllQueryOptions(
        { ...filter, ids: ids.join(","), page: 1, limit: PRUNE_CHUNK_SIZE },
        { query: { enabled: enabled && ids.length > 0 } },
      ),
    ),
  });

  const settled =
    enabled &&
    results.length > 0 &&
    results.every(
      (result) => result.isSuccess && !result.isFetching && !result.isError,
    );
  // One answer is handled once: the key names the asked ids and when each
  // answer arrived, so a refetch after a bulk write is handled again.
  const answerKey = settled
    ? `${offPage.join(",")}|${results.map((r) => r.dataUpdatedAt).join(",")}`
    : "";

  const callbacks = useRef({ onRows, onPruned });
  useEffect(() => {
    callbacks.current = { onRows, onPruned };
  });

  const handledRef = useRef("");
  const answerRef = useRef({ offPage, results });
  useEffect(() => {
    answerRef.current = { offPage, results };
  });

  useEffect(() => {
    if (!answerKey || handledRef.current === answerKey) return;
    handledRef.current = answerKey;
    const answer = answerRef.current;
    const rows = answer.results.flatMap((result) => result.data?.data ?? []);
    const found = new Set(rows.map((row) => row.id));
    if (rows.length > 0) callbacks.current.onRows(rows);
    const missing = answer.offPage.filter((id) => !found.has(id));
    if (missing.length > 0) callbacks.current.onPruned(missing);
  }, [answerKey]);

  // The answer's effect above runs before the next click is handled, so once
  // nothing is in flight the snapshot already holds every kept row.
  return (
    enabled && results.some((result) => result.isPending || result.isFetching)
  );
}
