"use client";

import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  fetchFreshDeviceBrand,
  getAdminDeviceControllerFindBrandByIdQueryKey,
  getAdminDeviceControllerFindBrandsQueryKey,
  useAdminDeviceControllerCreateBrand,
  useAdminDeviceControllerUpdateBrand,
  type DeviceBrandEntity,
} from "@/entities/device";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui";
import { dict } from "@/shared/config";
import { refusalMessage } from "@/shared/lib/refusal-message";
import { useDirtyDialogGuard } from "@/shared/lib/unsaved-changes";
import {
  deviceBrandValuesToDto,
  placeDeviceBrandSaveError,
  type DeviceBrandFormValues,
} from "../model/device-brand-schema";
import {
  DeviceBrandForm,
  type DeviceBrandFormLock,
  type DeviceBrandFormSetError,
  type DeviceBrandSaveLock,
} from "./device-brand-form";

const d = dict.devices;
const f = dict.deviceBrandForm;

interface DeviceBrandFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The brand to edit; absent = a new one. */
  brand?: DeviceBrandEntity | null;
  /** No `devices:write`: the same dialog, nothing to save. */
  readOnly?: boolean;
}

/**
 * The device-brand form as a dialog over the grid (wave 198, DevicesProposal
 * ПР6, TASK-1082 — owner decision: short forms open in place, like FAQ and
 * blog categories). Full screen below md (the shared `DialogContent`). Creates
 * or updates, refreshes the grid and closes; a refusal stays open with a toast.
 * The old `/devices/brands/new` and `/devices/brands/:id/edit` deep links open
 * this dialog over the list.
 *
 * TASK-2537 / TASK-2538: an edit carries the brand's `updatedAt` the draft
 * started from; a colleague's save in between is a 409 and the panel above
 * the buttons. Esc, the overlay, ✕ and «Скасувати» ask before dropping a
 * draft. The `brand` prop is the grid's row; the version fetched for the
 * panel is held here (`fetched`) until the grid catches up.
 */
export function DeviceBrandFormDialog({
  open,
  onOpenChange,
  brand,
  readOnly = false,
}: DeviceBrandFormDialogProps) {
  const queryClient = useQueryClient();
  const create = useAdminDeviceControllerCreateBrand();
  const update = useAdminDeviceControllerUpdateBrand();

  const [fetched, setFetched] = useState<DeviceBrandEntity | null>(null);
  const source =
    brand && fetched?.id === brand.id && fetched.updatedAt > brand.updatedAt
      ? fetched
      : brand;

  const [isDirty, setIsDirty] = useState(false);
  const guardedOpenChange = useDirtyDialogGuard(open && isDirty, onOpenChange);

  const lock: DeviceBrandFormLock | undefined = brand
    ? {
        current: source?.updatedAt ?? brand.updatedAt,
        fetchFresh: async () => {
          const fresh = await fetchFreshDeviceBrand(queryClient, brand.id);
          setFetched(fresh);
          void queryClient.invalidateQueries({
            queryKey: getAdminDeviceControllerFindBrandsQueryKey(),
          });
          return { version: fresh.updatedAt, values: brandValues(fresh) };
        },
      }
    : undefined;

  const invalidate = () => {
    void queryClient.invalidateQueries({
      queryKey: getAdminDeviceControllerFindBrandsQueryKey(),
    });
    if (brand) {
      void queryClient.invalidateQueries({
        queryKey: getAdminDeviceControllerFindBrandByIdQueryKey(brand.id),
      });
    }
  };

  const handleSubmit = (
    values: DeviceBrandFormValues,
    setError: DeviceBrandFormSetError,
    save: DeviceBrandSaveLock,
  ) => {
    // TASK-1984 Rule 6b: under the field when it is about one; a refusal no
    // field takes in the server's own words; the dialog stays open.
    const onError = (fallback: string) => (error: unknown) => {
      // A colleague saved first: the panel — checked before the slug-taken
      // 409, which shares the status.
      if (save.onSaveError(error)) return;
      if (placeDeviceBrandSaveError(error, setError)) return;
      toast.error(refusalMessage(error) ?? fallback);
    };
    if (brand) {
      update.mutate(
        {
          id: brand.id,
          data: {
            ...deviceBrandValuesToDto(values, { isUpdate: true }),
            expectedUpdatedAt: save.expectedUpdatedAt,
          },
        },
        {
          onSuccess: (response) => {
            // The grid's row is this dialog's next `brand`: the version just
            // written goes in now, so a quick reopen starts from it.
            setFetched(response.data);
            invalidate();
            toast.success(d.toastBrandUpdated);
            onOpenChange(false);
          },
          onError: onError(d.toastBrandUpdateFailed),
        },
      );
      return;
    }
    create.mutate(
      { data: deviceBrandValuesToDto(values) },
      {
        onSuccess: () => {
          invalidate();
          toast.success(d.toastBrandCreated);
          onOpenChange(false);
        },
        onError: onError(d.toastBrandCreateFailed),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={guardedOpenChange}>
      <DialogContent className="sm:max-w-120">
        <DialogHeader>
          <DialogTitle>
            {brand ? d.brandDialogTitle(brand.name) : d.createBrandHeading}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {d.sectionDescription}
          </DialogDescription>
        </DialogHeader>
        {/* Keyed by the brand, so each open starts from that brand's values. */}
        <DeviceBrandForm
          key={brand?.id ?? "new"}
          id={brand?.id}
          defaultValues={source ? brandValues(source) : undefined}
          lock={lock}
          onSubmit={handleSubmit}
          onDirtyChange={setIsDirty}
          isPending={create.isPending || update.isPending}
          submitLabel={brand ? f.submit : f.createSubmit}
          onCancel={() => guardedOpenChange(false)}
          readOnly={readOnly}
          footer={
            brand ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-sm">
                <span className="text-muted-foreground">
                  {d.brandDialogModels(brand.modelCount ?? 0)}
                </span>
                <Link
                  href={`/devices/models?deviceBrandId=${encodeURIComponent(brand.id)}`}
                  className="rounded-xs font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {d.brandDialogGoModels}
                </Link>
              </div>
            ) : null
          }
        />
      </DialogContent>
    </Dialog>
  );
}

/** A device brand onto the form's input shape. */
function brandValues(brand: DeviceBrandEntity) {
  return { name: brand.name, slug: brand.slug, isActive: brand.isActive };
}
