import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminBlogControllerFindByIdQueryOptions,
  getAdminBlogControllerFindCategoryQueryOptions,
  type BlogCategoryEntity,
  type BlogPostEntity,
} from "@/shared/api";

/**
 * The blog post / category as the server holds it NOW — for a save refused as
 * stale (409 `STALE_WRITE`, TASK-2537). Through the detail queries' own keys,
 * so the screen reading them follows; `staleTime: 0` is mandatory — the
 * global staleTime would otherwise hand back the very version that was
 * refused.
 */
export async function fetchFreshBlogPost(
  queryClient: QueryClient,
  id: string,
): Promise<BlogPostEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminBlogControllerFindByIdQueryOptions(id),
    staleTime: 0,
  });
  return response.data;
}

export async function fetchFreshBlogCategory(
  queryClient: QueryClient,
  id: string,
): Promise<BlogCategoryEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminBlogControllerFindCategoryQueryOptions(id),
    staleTime: 0,
  });
  return response.data;
}
