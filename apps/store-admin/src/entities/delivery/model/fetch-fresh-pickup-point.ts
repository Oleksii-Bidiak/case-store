import type { QueryClient } from "@tanstack/react-query";
import { getListAdminPickupPointsQueryOptions } from "@/shared/api/generated/delivery/delivery";
import type { AdminPickupPointDto } from "@/shared/api";

/**
 * The pickup point as the server holds it NOW — for a save refused as stale
 * (409 `STALE_WRITE`, TASK-2537). There is no GET by id: the admin list is
 * re-read through its own key (the table follows it), `staleTime: 0` being
 * mandatory — the global staleTime would otherwise hand back the very
 * version that was refused. A point deleted meanwhile rejects, and the panel
 * offers a retry.
 */
export async function fetchFreshPickupPoint(
  queryClient: QueryClient,
  id: string,
): Promise<AdminPickupPointDto> {
  const response = await queryClient.fetchQuery({
    ...getListAdminPickupPointsQueryOptions(),
    staleTime: 0,
  });
  const point = response.data.find((candidate) => candidate.id === id);
  if (!point) throw new Error(`Pickup point ${id} is gone`);
  return point;
}
