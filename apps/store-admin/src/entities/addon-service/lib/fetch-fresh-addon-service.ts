import type { QueryClient } from "@tanstack/react-query";
import {
  getAddonServiceControllerFindByIdQueryOptions,
  getAddonServiceControllerGetCategoryTemplateQueryOptions,
  type AddonServiceEntity,
  type CategoryTemplateIds,
} from "@/shared/api";

/**
 * The add-on service as the server holds it NOW — for a save refused as stale
 * (409 `STALE_WRITE`, TASK-2537). Through the detail query's own key;
 * `staleTime: 0` is mandatory — the global staleTime would otherwise hand
 * back the very version that was refused.
 */
export async function fetchFreshAddonService(
  queryClient: QueryClient,
  serviceId: string,
): Promise<AddonServiceEntity> {
  const response = await queryClient.fetchQuery({
    ...getAddonServiceControllerFindByIdQueryOptions(serviceId),
    staleTime: 0,
  });
  return response.data;
}

/**
 * A category's OWN add-on template as the server holds it NOW, with its
 * `templateVersion` (TASK-2537) — through the template query's own key, so
 * the category card's picker follows it.
 */
export async function fetchFreshCategoryTemplate(
  queryClient: QueryClient,
  categoryId: string,
): Promise<CategoryTemplateIds> {
  const response = await queryClient.fetchQuery({
    ...getAddonServiceControllerGetCategoryTemplateQueryOptions(categoryId),
    staleTime: 0,
  });
  return response.data;
}
