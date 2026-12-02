"use client";

import { useAdminLaunchChecklistControllerGet } from "@/entities/dashboard";
import { useAuth } from "@/entities/session";
import { Button } from "@/shared/ui";
import { dict } from "@/shared/config";
import { isLaunchComplete } from "../model/steps";
import { useSetLaunchChecklistHidden } from "../model/use-launch-checklist-hidden";

interface LaunchChecklistRestoreProps {
  /** After the list is back — the help sheet closes so the block is seen. */
  onRestored?: () => void;
}

/**
 * «Показати список «Запуск магазину»» in «Довідка розділу» of the dashboard
 * (TASK-2528): the way back after «Сховати». Offered to the owner and admins
 * only, and only while the list is hidden and a step is still open — a list
 * with nothing left is not shown on the dashboard either.
 *
 * Mounted with the sheet, so the checklist is asked for only once the sheet
 * is open on the dashboard (and it is the dashboard block's cached answer).
 */
export function LaunchChecklistRestore({
  onRestored,
}: LaunchChecklistRestoreProps) {
  const { isAdmin, arePermissionsLoading } = useAuth();
  const allowed = isAdmin && !arePermissionsLoading;
  const { data } = useAdminLaunchChecklistControllerGet({
    query: { enabled: allowed },
  });
  const { setHidden, isPending } = useSetLaunchChecklistHidden();

  const checklist = data?.data;
  if (!allowed || !checklist) return null;
  if (!checklist.hidden || isLaunchComplete(checklist.steps)) return null;

  return (
    <div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={isPending}
        onClick={() =>
          setHidden(
            false,
            { error: dict.header.sectionHelpLaunchRestoreError },
            onRestored,
          )
        }
      >
        {dict.header.sectionHelpLaunchRestore}
      </Button>
    </div>
  );
}
