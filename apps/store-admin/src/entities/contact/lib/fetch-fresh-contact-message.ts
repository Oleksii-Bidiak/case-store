import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminContactGetQueryOptions,
  type ContactMessageEntity,
} from "@/shared/api";

/**
 * The inbox message as the server holds it NOW — for a note save refused as
 * stale (409 `STALE_WRITE`, TASK-2537). Through the detail query's own key;
 * `staleTime: 0` is mandatory — the global staleTime would otherwise hand
 * back the very version that was refused.
 */
export async function fetchFreshContactMessage(
  queryClient: QueryClient,
  messageId: string,
): Promise<ContactMessageEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminContactGetQueryOptions(messageId),
    staleTime: 0,
  });
  return response.data;
}
