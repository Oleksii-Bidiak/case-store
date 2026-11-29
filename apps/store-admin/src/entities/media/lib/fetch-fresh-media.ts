import type { QueryClient } from "@tanstack/react-query";
import {
  getMediaControllerFindByIdQueryOptions,
  type MediaAssetDetailEntity,
} from "@/shared/api";

/**
 * The media asset as the server holds it NOW — for an alt / tags save refused
 * as stale (409 `STALE_WRITE`, TASK-2537). Through the detail query's own key,
 * so the dialog's cache moves too; `staleTime: 0` is mandatory — the global
 * staleTime would otherwise hand back the very version that was refused.
 */
export async function fetchFreshMediaAsset(
  queryClient: QueryClient,
  assetId: string,
): Promise<MediaAssetDetailEntity> {
  const response = await queryClient.fetchQuery({
    ...getMediaControllerFindByIdQueryOptions(assetId),
    staleTime: 0,
  });
  return response.data;
}
