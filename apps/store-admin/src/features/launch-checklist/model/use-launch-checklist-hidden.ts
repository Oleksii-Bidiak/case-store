"use client";

import { useQueryClient } from "@tanstack/react-query";
import {
  getAdminLaunchChecklistControllerGetQueryKey,
  useAdminLaunchChecklistControllerSetHidden,
} from "@/entities/dashboard";
import { toast } from "@/shared/ui/toast";

interface Messages {
  /** Toast on success; none when omitted. */
  success?: string;
  /** Toast when the write is refused. */
  error: string;
}

/**
 * «Сховати» / «Показати список» (TASK-2528): one flag per shop. The answer is
 * the whole checklist, so it goes straight into the cache the dashboard block
 * reads — the block disappears or comes back without a refetch.
 */
export function useSetLaunchChecklistHidden() {
  const queryClient = useQueryClient();
  const mutation = useAdminLaunchChecklistControllerSetHidden();

  const setHidden = (
    hidden: boolean,
    messages: Messages,
    onSuccess?: () => void,
  ) =>
    mutation.mutate(
      { data: { hidden } },
      {
        onSuccess: (response) => {
          queryClient.setQueryData(
            getAdminLaunchChecklistControllerGetQueryKey(),
            response,
          );
          if (messages.success) toast.success(messages.success);
          onSuccess?.();
        },
        onError: () => {
          toast.error(messages.error);
        },
      },
    );

  return { setHidden, isPending: mutation.isPending };
}
