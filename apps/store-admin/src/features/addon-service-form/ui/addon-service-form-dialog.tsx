"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  fetchFreshAddonService,
  getAddonServiceControllerAdminFindAllQueryKey,
  getAddonServiceControllerFindByIdQueryKey,
  useAdminAddonServiceControllerCreate,
  useAdminAddonServiceControllerUpdate,
  type AddonServiceEntity,
} from "@/entities/addon-service";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Skeleton,
} from "@/shared/ui";
import { dict } from "@/shared/config";
import { refusalMessage } from "@/shared/lib/refusal-message";
import { useDirtyDialogGuard } from "@/shared/lib/unsaved-changes";
import {
  addonServiceFormValuesToDto,
  mapAddonServiceToFormValues,
  placeAddonServiceSaveError,
  type AddonServiceFormValues,
} from "../model/addon-service-schema";
import {
  AddonServiceForm,
  type AddonServiceFormLock,
  type AddonServiceFormSetError,
  type AddonServiceSaveLock,
} from "./addon-service-form";

const d = dict.addonServices;

interface AddonServiceFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Edit mode: the service, or `null` while it is still loading. */
  service?: AddonServiceEntity | null;
  /** `true` = edit mode (with `service` possibly still loading). */
  isEdit?: boolean;
  /** No `addons:write`: «Переглянути» — the same dialog, nothing to save. */
  readOnly?: boolean;
}

/**
 * The add-on service form as a dialog over the list (AddonServicesProposal
 * ДП4–ДП7; owner decision for short forms — like FAQ and blog categories). Full
 * screen below md (the shared `DialogContent` does that). Creates or updates,
 * refreshes the list and closes; a refusal stays open with a toast. An edit
 * dialog is titled by the service's name.
 *
 * TASK-2537 / TASK-2538: an edit carries the service's `updatedAt` the draft
 * started from; a colleague's save in between is a 409 and the panel above
 * the buttons. Esc, the overlay, ✕ and «Скасувати» ask before dropping a
 * draft. The `service` prop is the list's row; the version fetched for the
 * panel is held here (`fetched`) until the list catches up.
 */
export function AddonServiceFormDialog({
  open,
  onOpenChange,
  service,
  isEdit = Boolean(service),
  readOnly = false,
}: AddonServiceFormDialogProps) {
  const queryClient = useQueryClient();
  const create = useAdminAddonServiceControllerCreate();
  const update = useAdminAddonServiceControllerUpdate();

  const [fetched, setFetched] = useState<AddonServiceEntity | null>(null);
  const source =
    service &&
    fetched?.id === service.id &&
    fetched.updatedAt > service.updatedAt
      ? fetched
      : service;

  const [isDirty, setIsDirty] = useState(false);
  const guardedOpenChange = useDirtyDialogGuard(open && isDirty, onOpenChange);

  const lock: AddonServiceFormLock | undefined = service
    ? {
        current: source?.updatedAt ?? service.updatedAt,
        fetchFresh: async () => {
          const fresh = await fetchFreshAddonService(queryClient, service.id);
          setFetched(fresh);
          void queryClient.invalidateQueries({
            queryKey: getAddonServiceControllerAdminFindAllQueryKey(),
          });
          return {
            version: fresh.updatedAt,
            values: mapAddonServiceToFormValues(fresh),
          };
        },
      }
    : undefined;

  const invalidate = (id?: string) => {
    void queryClient.invalidateQueries({
      queryKey: getAddonServiceControllerAdminFindAllQueryKey(),
    });
    if (id) {
      void queryClient.invalidateQueries({
        queryKey: getAddonServiceControllerFindByIdQueryKey(id),
      });
    }
  };

  const handleSubmit = (
    values: AddonServiceFormValues,
    setError: AddonServiceFormSetError,
    save: AddonServiceSaveLock,
  ) => {
    const data = addonServiceFormValuesToDto(values);
    // TASK-1984 Rule 6b: under the field when it is about one; a refusal no
    // field takes in the server's own words; the dialog stays open.
    const onError = (fallback: string) => (error: unknown) => {
      // A colleague saved first: the panel, not a toast.
      if (save.onSaveError(error)) return;
      if (placeAddonServiceSaveError(error, setError)) return;
      toast.error(refusalMessage(error) ?? fallback);
    };
    if (service) {
      update.mutate(
        {
          id: service.id,
          data: { ...data, expectedUpdatedAt: save.expectedUpdatedAt },
        },
        {
          onSuccess: (response) => {
            // The list's row is this dialog's next `service`: the version
            // just written goes in now, so a quick reopen starts from it.
            setFetched(response.data);
            invalidate(service.id);
            toast.success(d.toastUpdated);
            onOpenChange(false);
          },
          onError: onError(d.toastUpdateFailed),
        },
      );
      return;
    }
    create.mutate(
      { data },
      {
        onSuccess: () => {
          invalidate();
          toast.success(d.toastCreated);
          onOpenChange(false);
        },
        onError: onError(d.toastCreateFailed),
      },
    );
  };

  const title = isEdit ? (service?.name ?? d.heading) : d.createHeading;

  return (
    <Dialog open={open} onOpenChange={guardedOpenChange}>
      <DialogContent className="sm:max-w-150">
        <DialogHeader>
          <DialogTitle className="pr-6 break-words">{title}</DialogTitle>
          <DialogDescription className="sr-only">{d.intro}</DialogDescription>
        </DialogHeader>
        {isEdit && !service ? (
          <div className="flex flex-col gap-4" aria-busy="true">
            {Array.from({ length: 4 }, (_, index) => (
              <Skeleton key={index} className="h-10 w-full" />
            ))}
          </div>
        ) : (
          // Keyed by the service, so each open starts from that service's values.
          <AddonServiceForm
            key={service?.id ?? "new"}
            id={service?.id}
            defaultValues={
              source ? mapAddonServiceToFormValues(source) : undefined
            }
            lock={lock}
            onSubmit={handleSubmit}
            onDirtyChange={setIsDirty}
            isPending={create.isPending || update.isPending}
            submitLabel={isEdit ? dict.addonServiceForm.submit : d.createSubmit}
            onCancel={() => guardedOpenChange(false)}
            readOnly={readOnly}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
