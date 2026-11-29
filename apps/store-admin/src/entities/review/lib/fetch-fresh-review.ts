import type { QueryClient } from "@tanstack/react-query";
import {
  AdminReviewControllerListStatus,
  ReviewAuthorVisibility,
  getAdminReviewControllerListQueryKey,
  getAdminReviewControllerListQueryOptions,
  type AdminReviewEntity,
  type AdminReviewListResponseEnvelope,
} from "@/shared/api";

/**
 * One moderation row as the server holds it NOW — for a reply refused as
 * stale (409 `STALE_WRITE`, TASK-2537). There is no single-review admin GET,
 * so it is the moderation list narrowed to that review's product and author
 * (one review per account and product), over every status and visibility, so
 * a row that changed tabs meanwhile is still found. `staleTime: 0` is
 * mandatory — the global staleTime would otherwise hand back the very version
 * that was refused. Rejects when the review is gone.
 */
export async function fetchFreshAdminReview(
  queryClient: QueryClient,
  review: Pick<AdminReviewEntity, "id" | "productId" | "userEmail">,
): Promise<AdminReviewEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminReviewControllerListQueryOptions({
      status: AdminReviewControllerListStatus.all,
      visibility: ReviewAuthorVisibility.all,
      productId: review.productId,
      search: review.userEmail,
      limit: 100,
    }),
    staleTime: 0,
  });
  const fresh = response.data.find((row) => row.id === review.id);
  if (!fresh) throw new Error("The review is no longer there");
  return fresh;
}

/**
 * Put a newer copy of one review into every cached moderation list, so the
 * row — and the reply dialog it feeds — carries the new `replyVersion` before
 * the lists refetch (the next correction must not send the replaced token).
 */
export function writeAdminReviewIntoLists(
  queryClient: QueryClient,
  next: AdminReviewEntity,
): void {
  queryClient.setQueriesData<AdminReviewListResponseEnvelope>(
    { queryKey: getAdminReviewControllerListQueryKey() },
    (list) =>
      list
        ? {
            ...list,
            data: list.data.map((row) => (row.id === next.id ? next : row)),
          }
        : list,
  );
}
