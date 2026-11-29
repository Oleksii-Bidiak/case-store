"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useDebouncedCallback } from "@/shared/lib/use-debounced-callback";
import { refetchesInBackground, subscribeToWrites } from "./cross-tab-sync";

/**
 * A burst of writes in another tab is ONE refresh here: a multi-step undo
 * sends a request per previous value, and each posts its own message.
 */
export const CROSS_TAB_REFRESH_DEBOUNCE_MS = 300;

/**
 * Another admin tab wrote something (TASK-2540): mark this tab's whole cache
 * stale and, if the operator is looking at this tab, refetch what is on
 * screen. A hidden tab only marks — the default `refetchOnWindowFocus`
 * refetches its active queries when the operator comes back, so N background
 * tabs do not all hit the API (and the refresh lock) at once.
 *
 * Safe for an open edit form: forms seed through `values` + `keepDirtyValues`
 * and hold their lock token from the first dirty render (forms.md Rule 2a,
 * 8b), so a refetch refreshes only pristine fields and a save over the other
 * tab's write still meets the 409 panel. Mount once, under the
 * QueryClientProvider (`app/providers.tsx`).
 */
export function useCrossTabRefresh(): void {
  const queryClient = useQueryClient();

  const refresh = useDebouncedCallback(() => {
    void queryClient.invalidateQueries({ refetchType: "none" });
    if (document.visibilityState !== "visible") return;
    void queryClient.refetchQueries(
      { type: "active", predicate: refetchesInBackground },
      { cancelRefetch: false },
    );
  }, CROSS_TAB_REFRESH_DEBOUNCE_MS);

  useEffect(() => subscribeToWrites(() => refresh()), [refresh]);
}
