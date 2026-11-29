import type { QueryClient } from "@tanstack/react-query";

/**
 * Every product-group card in the cache (`/api/product-groups/:id`), after a
 * bulk move into or out of groups or its undo (TASK-2532): a group card lists
 * its members, and the move changed them in at least two groups. By predicate
 * rather than per id because the undo replays several previous groups and the
 * caller would otherwise have to track them all. The list is left alone — it is
 * keyed `/api/product-groups` without the trailing slash.
 */
export function invalidateProductGroupCards(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    predicate: (query) => {
      const [url] = query.queryKey as [unknown];
      return typeof url === "string" && url.startsWith("/api/product-groups/");
    },
  });
}
