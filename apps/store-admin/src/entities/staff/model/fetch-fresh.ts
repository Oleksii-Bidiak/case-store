import type { QueryClient } from "@tanstack/react-query";
import {
  getGetPermissionTemplateQueryOptions,
  getGetStaffPermissionsQueryOptions,
  type PermissionTemplateEntity,
  type StaffPermissionsEntity,
} from "@/shared/api";

/**
 * A person's permissions as the server holds them NOW — for a write refused
 * as stale (409 `STALE_WRITE`, TASK-2537), and for the wizard, which needs the
 * `version` of a person it has just created. Going through the detail query's
 * own key moves the cache the grid reads. `staleTime: 0` is mandatory — the
 * global staleTime would otherwise hand back the very version that was
 * refused.
 */
export async function fetchFreshStaffPermissions(
  queryClient: QueryClient,
  userId: string,
): Promise<StaffPermissionsEntity> {
  const response = await queryClient.fetchQuery({
    ...getGetStaffPermissionsQueryOptions(userId),
    staleTime: 0,
  });
  return response.data;
}

/** A permission template as the server holds it NOW (TASK-2537). */
export async function fetchFreshPermissionTemplate(
  queryClient: QueryClient,
  templateId: string,
): Promise<PermissionTemplateEntity> {
  const response = await queryClient.fetchQuery({
    ...getGetPermissionTemplateQueryOptions(templateId),
    staleTime: 0,
  });
  return response.data;
}
