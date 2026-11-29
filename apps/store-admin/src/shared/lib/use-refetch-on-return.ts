"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { refetchesInBackground } from "./cross-tab-sync";

/** Away at least this long ⇒ what is on screen is re-read on return. */
export const RETURN_REFETCH_AFTER_MS = 30_000;

/**
 * Coming back to a tab after a while re-reads what is on screen (TASK-2540).
 *
 * The cross-tab message covers writes made in THIS browser; a colleague on
 * another device posts nothing here, and with the global 5-minute `staleTime`
 * the focus refetch is a no-op on data that is merely a few minutes old. So a
 * tab hidden for {@link RETURN_REFETCH_AFTER_MS} or longer invalidates its
 * active queries when it becomes visible again — the open card and list show
 * the colleague's write without a reload. A quick glance at another tab costs
 * nothing, and nothing fires on the initial load: only a `visibilitychange`
 * does. `cancelRefetch: false` joins a focus refetch already in flight
 * instead of cancelling it. Mount once, under the QueryClientProvider.
 */
export function useRefetchOnReturn(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    let hiddenAt: number | null =
      document.visibilityState === "hidden" ? Date.now() : null;

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt ??= Date.now();
        return;
      }
      if (document.visibilityState !== "visible" || hiddenAt === null) return;
      const away = Date.now() - hiddenAt;
      hiddenAt = null;
      if (away < RETURN_REFETCH_AFTER_MS) return;
      void queryClient.invalidateQueries(
        { type: "active", predicate: refetchesInBackground },
        { cancelRefetch: false },
      );
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [queryClient]);
}
