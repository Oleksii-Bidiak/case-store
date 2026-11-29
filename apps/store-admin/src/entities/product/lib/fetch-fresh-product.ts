import type { QueryClient } from "@tanstack/react-query";
import {
  getProductControllerFindByIdQueryOptions,
  type ProductEntity,
} from "@/shared/api";

/**
 * The product as the server holds it NOW — for a save refused as stale (409
 * `STALE_WRITE`, TASK-2537) and for the section versions a just-created
 * product is written against. Going through the detail query's own key moves
 * the cache the edit page reads; `staleTime: 0` is mandatory — the global
 * staleTime would otherwise hand back the very version that was refused.
 */
export async function fetchFreshProduct(
  queryClient: QueryClient,
  productId: string,
): Promise<ProductEntity> {
  const response = await queryClient.fetchQuery({
    ...getProductControllerFindByIdQueryOptions(productId),
    staleTime: 0,
  });
  return response.data;
}
