import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminGetDiscountQueryOptions,
  type DiscountEntity,
} from "@/shared/api";

/**
 * The promo code as the server holds it NOW — for an edit refused as stale
 * (409 `STALE_WRITE`, TASK-2537). The twin of `fetchFreshReturn`: going
 * through the detail query's own key moves the cache the edit page reads.
 * `staleTime: 0` is mandatory — the global staleTime would otherwise hand
 * back the very version that was refused.
 */
export async function fetchFreshDiscount(
  queryClient: QueryClient,
  discountId: string,
): Promise<DiscountEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminGetDiscountQueryOptions(discountId),
    staleTime: 0,
  });
  return response.data;
}
