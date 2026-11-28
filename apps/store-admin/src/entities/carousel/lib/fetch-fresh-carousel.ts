import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminCarouselControllerFindByIdQueryOptions,
  getAdminCarouselControllerGetItemsQueryOptions,
  type CarouselEntity,
  type CarouselItemListResponse,
} from "@/shared/api";

/**
 * The carousel as the server holds it NOW — for a save refused as stale (409
 * `STALE_WRITE`, TASK-2537). Through the detail query's own key; `staleTime: 0`
 * is mandatory — the global staleTime would otherwise hand back the very
 * version that was refused.
 */
export async function fetchFreshCarousel(
  queryClient: QueryClient,
  carouselId: string,
): Promise<CarouselEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminCarouselControllerFindByIdQueryOptions(carouselId),
    staleTime: 0,
  });
  return response.data;
}

/**
 * The carousel's hand-picked list as the server holds it NOW, with its
 * `meta.version` — the collection's own lock token (TASK-2537), independent
 * of the carousel's `updatedAt`. Also how a list is written right after a
 * create or a duplicate: the new carousel's version is read first, never
 * guessed (TASK-2668 records that the create should return it).
 */
export function fetchFreshCarouselItems(
  queryClient: QueryClient,
  carouselId: string,
): Promise<CarouselItemListResponse> {
  return queryClient.fetchQuery({
    ...getAdminCarouselControllerGetItemsQueryOptions(carouselId),
    staleTime: 0,
  });
}
