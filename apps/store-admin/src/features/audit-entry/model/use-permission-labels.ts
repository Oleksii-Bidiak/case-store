"use client";

import { useMemo } from "react";
import { PERM } from "@/entities/permission";
import { useAuth } from "@/entities/session";
import { useGrantableCatalogue } from "@/entities/staff";
import type { AuditEntry } from "@/entities/audit";
import { auditNamesPermissions, type PermissionLabels } from "./audit-changes";

/**
 * Catalogue labels for the permission keys an entry records (`staff.update
 * Permissions`, `permissionTemplate.*`), so «Права» reads as words. Fetched only
 * for an entry that names permissions and only for a viewer who may read staff;
 * every entry on a page shares the one cached request. Until it loads — or
 * without the right — the keys stay in «Технічні деталі».
 */
export function usePermissionLabels(entry: AuditEntry): PermissionLabels {
  const { userId, can } = useAuth();
  const { catalogue } = useGrantableCatalogue(userId, {
    enabled: auditNamesPermissions(entry) && can(PERM.staffRead),
  });
  return useMemo(
    () => new Map(catalogue.map((item) => [item.key, item.label])),
    [catalogue],
  );
}
