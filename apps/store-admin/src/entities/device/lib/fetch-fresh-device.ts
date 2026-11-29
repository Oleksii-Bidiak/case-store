import type { QueryClient } from "@tanstack/react-query";
import {
  getAdminDeviceControllerFindBrandByIdQueryOptions,
  getAdminDeviceControllerFindModelByIdQueryOptions,
  type DeviceBrandEntity,
  type DeviceModelEntity,
} from "@/shared/api";

/**
 * The device brand / model as the server holds it NOW — for a save refused as
 * stale (409 `STALE_WRITE`, TASK-2537). Through the detail queries' own keys;
 * `staleTime: 0` is mandatory — the global staleTime would otherwise hand
 * back the very version that was refused.
 */
export async function fetchFreshDeviceBrand(
  queryClient: QueryClient,
  brandId: string,
): Promise<DeviceBrandEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminDeviceControllerFindBrandByIdQueryOptions(brandId),
    staleTime: 0,
  });
  return response.data;
}

export async function fetchFreshDeviceModel(
  queryClient: QueryClient,
  modelId: string,
): Promise<DeviceModelEntity> {
  const response = await queryClient.fetchQuery({
    ...getAdminDeviceControllerFindModelByIdQueryOptions(modelId),
    staleTime: 0,
  });
  return response.data;
}
