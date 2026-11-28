"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  DeviceModelForm,
  deviceModelValuesToDto,
  placeDeviceModelSaveError,
  type DeviceModelFormLock,
  type DeviceModelFormSetError,
  type DeviceModelFormInput,
  type DeviceModelFormValues,
  type DeviceModelSaveLock,
} from "@/features/device-model-form";
import {
  fetchFreshDeviceModel,
  getAdminDeviceControllerFindModelsQueryKey,
  getAdminDeviceControllerFindModelByIdQueryKey,
  useAdminDeviceControllerFindModelById,
  useAdminDeviceControllerUpdateModel,
  useLiveCompatPages,
} from "@/entities/device";
import { PERM } from "@/entities/permission";
import { useProductControllerAdminFindAll } from "@/entities/product";
import { useAuth } from "@/entities/session";
import { Badge, ErrorState } from "@/shared/ui";
import { dict } from "@/shared/config";
import { refusalMessage } from "@/shared/lib/refusal-message";
import { DeviceModelFormSkeleton } from "./device-model-form-skeleton";

const d = dict.devices;

interface EditDeviceModelViewProps {
  modelId: string;
}

/**
 * Edit-device-model page (wave 198, DevicesProposal ПР7, ПР11, TASK-1082).
 *
 * Header: «← Пристрої · Моделі», the model's name and its site status — the
 * same header in the loading and error states. Body: the sectioned form with
 * the live compatibility pages of this model, and the side panel —
 * «Сумісних товарів» (the products registry's own `meta.total`, a link into
 * «Товари» filtered by the device, for a session with `products:read`) and
 * «Сторінок на сайті». Without `devices:write` the same page is view-only.
 *
 * TASK-2537: the save carries the model's `updatedAt` the operator started
 * editing from; a colleague's save in between is a 409 and the panel in the
 * bar. A missing model (404) redirects back to the list.
 */
export function EditDeviceModelView({ modelId }: EditDeviceModelViewProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can, arePermissionsLoading } = useAuth();
  const canWrite = can(PERM.devicesWrite);
  const canOpenProducts = can(PERM.productsRead);

  const { data, isLoading, isError, error, refetch, isFetching } =
    useAdminDeviceControllerFindModelById(modelId);
  const update = useAdminDeviceControllerUpdateModel();
  const compat = useLiveCompatPages();
  const products = useProductControllerAdminFindAll(
    { deviceModelId: modelId, page: 1, limit: 1 },
    { query: { enabled: canOpenProducts } },
  );

  const isNotFound = error?.response?.status === 404;

  useEffect(() => {
    if (isNotFound) {
      router.replace("/devices/models");
    }
  }, [isNotFound, router]);

  const model = data?.data;

  // TASK-2537: the version the form is judged against, and the way back to
  // the server's one when a colleague saved first.
  const lock: DeviceModelFormLock | undefined = model
    ? {
        current: model.updatedAt,
        fetchFresh: async () => {
          const fresh = await fetchFreshDeviceModel(queryClient, modelId);
          return {
            version: fresh.updatedAt,
            values: mapModelToFormValues(fresh),
          };
        },
      }
    : undefined;

  const handleSubmit = (
    values: DeviceModelFormValues,
    setError: DeviceModelFormSetError,
    save: DeviceModelSaveLock,
  ) => {
    update.mutate(
      {
        id: modelId,
        data: {
          ...deviceModelValuesToDto(values, { isUpdate: true }),
          expectedUpdatedAt: save.expectedUpdatedAt,
        },
      },
      {
        onSuccess: () => {
          void queryClient.invalidateQueries({
            queryKey: getAdminDeviceControllerFindModelsQueryKey(),
          });
          void queryClient.invalidateQueries({
            queryKey: getAdminDeviceControllerFindModelByIdQueryKey(modelId),
          });
          toast.success(d.toastModelUpdated);
          router.push("/devices/models");
        },
        // TASK-1984 Rule 6b: under the field when it is about one; a refusal
        // no field takes in the server's own words.
        onError: (error) => {
          // A colleague saved first: the panel in the bar, not a toast —
          // checked before the slug-taken 409, which shares the status.
          if (save.onSaveError(error)) return;
          if (placeDeviceModelSaveError(error, setError)) return;
          toast.error(refusalMessage(error) ?? d.toastModelUpdateFailed);
        },
      },
    );
  };

  // TASK-667: no view flashing for a writer while the rights load.
  if (isLoading || arePermissionsLoading) {
    return <DeviceModelFormSkeleton withAside />;
  }

  const livePages = compat.isLoading
    ? undefined
    : (compat.byModel.get(modelId) ?? []);
  const productsTotal = products.data?.meta?.total;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link
          href="/devices/models"
          className="w-fit text-sm text-muted-foreground hover:text-foreground"
        >
          {d.backToModels}
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-display text-2xl font-semibold tracking-tight text-foreground">
            {model?.name ?? d.editModelHeading}
          </h2>
          {model ? (
            <Badge variant={model.isActive ? "default" : "secondary"}>
              {model.isActive ? d.statusActive : d.statusInactive}
            </Badge>
          ) : null}
        </div>
      </div>

      {isError || !model ? (
        isNotFound ? null : (
          <ErrorState
            variant="card"
            message={d.loadOneError}
            onRetry={() => void refetch()}
            isRetrying={isFetching}
          />
        )
      ) : (
        <DeviceModelForm
          id={modelId}
          defaultValues={mapModelToFormValues(model)}
          lock={lock}
          onSubmit={handleSubmit}
          isPending={update.isPending}
          readOnly={!canWrite}
          livePages={livePages}
          aside={
            <div className="flex flex-col gap-2 rounded-lg border bg-card p-4 text-sm shadow-card">
              {canOpenProducts ? (
                <Fact label={d.asideCompatProducts}>
                  {productsTotal === undefined ? (
                    <span className="text-muted-foreground">—</span>
                  ) : (
                    <Link
                      href={`/products?deviceModelId=${encodeURIComponent(modelId)}`}
                      className="rounded-xs font-medium text-primary tabular-nums outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      {productsTotal} →
                    </Link>
                  )}
                </Fact>
              ) : null}
              <Fact label={d.asidePages}>
                <span className="tabular-nums">
                  {livePages === undefined ? "—" : livePages.length}
                </span>
              </Fact>
              {/* TASK-1955: the model's assortment next to its series. */}
              <Link
                href={`/devices/models/${encodeURIComponent(modelId)}/coverage`}
                className="mt-1 w-fit rounded-xs font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {dict.deviceCoverage.linkLong} →
              </Link>
            </div>
          }
        />
      )}
    </div>
  );
}

/** One «label … value» line of the side panel. */
function Fact({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/** Map a fetched model onto the form's string-based input shape. */
function mapModelToFormValues(model: {
  deviceBrandId: string;
  name: string;
  slug: string;
  series?: string | null;
  releaseYear?: number | null;
  isActive: boolean;
  metaTitle?: string | null;
  metaDescription?: string | null;
  description?: string | null;
}): Partial<DeviceModelFormInput> {
  return {
    deviceBrandId: model.deviceBrandId,
    name: model.name,
    slug: model.slug,
    series: model.series ?? "",
    releaseYear: model.releaseYear != null ? String(model.releaseYear) : "",
    isActive: model.isActive,
    // TASK-490 — the compat-landing copy. `?? ""` so a cleared override seeds
    // an empty (not an uncontrolled) input, same as `series` above.
    metaTitle: model.metaTitle ?? "",
    metaDescription: model.metaDescription ?? "",
    description: model.description ?? "",
  };
}
