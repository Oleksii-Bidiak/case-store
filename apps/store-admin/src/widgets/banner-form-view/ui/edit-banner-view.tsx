"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  BannerForm,
  bannerFormValuesToUpdateDto,
  type BannerFormInput,
  placeBannerSaveError,
  type BannerFormLock,
  type BannerFormSetError,
  type BannerFormValues,
  type BannerSaveLock,
} from "@/features/banner-form";
import {
  bannerDisplayState,
  fetchFreshBanner,
  bannerWriteErrorMessage,
  bannerWindowLines,
  duplicateBannerPayload,
  getAdminBannerControllerFindAllQueryKey,
  getAdminBannerControllerFindByIdQueryKey,
  useAdminBannerControllerCreate,
  useAdminBannerControllerDelete,
  useAdminBannerControllerFindById,
  useAdminBannerControllerUpdate,
  type BannerDisplayState,
  type BannerEntity,
} from "@/entities/banner";
import { useAuth } from "@/entities/session";
import { PERM } from "@/entities/permission";
import { Badge, RowActionsMenu, useConfirmDialog } from "@/shared/ui";
import { dict } from "@/shared/config";
import { refusalMessage } from "@/shared/lib/refusal-message";
import { toKyivDateTimeLocal } from "@/shared/lib";
import { BannerFormSkeleton } from "./banner-form-skeleton";
import { BannerReadOnly } from "./banner-read-only";

const d = dict.banners;

const STATE_BADGE: Record<
  BannerDisplayState,
  "default" | "outline" | "secondary"
> = {
  live: "default",
  scheduled: "outline",
  ended: "secondary",
  draft: "secondary",
};

interface EditBannerViewProps {
  bannerId: string;
}

/**
 * Edit-banner body (BannersProposal БН5/БН9): the banner's own title as the
 * heading, its display state and placement · window under it, «⋯» with
 * «Дублювати» and «Видалити…», then the form. Fetches the banner by UUID to
 * pre-populate the form; a missing banner (404) redirects back to the list.
 *
 * TASK-2537 / TASK-2538: the save carries the `updatedAt` the draft started
 * from; a colleague's save in between is a 409 and the panel in the bar.
 * Leaving with an unsaved edit asks first.
 */
export function EditBannerView({ bannerId }: EditBannerViewProps) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const { data, isLoading, isError, error, dataUpdatedAt } =
    useAdminBannerControllerFindById(bannerId);
  const update = useAdminBannerControllerUpdate();
  const create = useAdminBannerControllerCreate();
  const remove = useAdminBannerControllerDelete();
  const { confirm, confirmDialog } = useConfirmDialog();
  const { can, arePermissionsLoading } = useAuth();
  const canWrite = can(PERM.bannersWrite);

  const isNotFound = error?.response?.status === 404;

  useEffect(() => {
    if (isNotFound) {
      router.replace("/banners");
    }
  }, [isNotFound, router]);

  const banner = data?.data;

  const invalidateList = () =>
    queryClient.invalidateQueries({
      queryKey: getAdminBannerControllerFindAllQueryKey(),
    });

  // TASK-2537: the version the draft is judged against, and the way back to
  // the server's one when a colleague saved first.
  const lock: BannerFormLock | undefined = banner
    ? {
        current: banner.updatedAt,
        fetchFresh: async () => {
          const fresh = await fetchFreshBanner(queryClient, bannerId);
          return {
            version: fresh.updatedAt,
            values: mapBannerToFormValues(fresh),
          };
        },
      }
    : undefined;

  const handleSubmit = (
    values: BannerFormValues,
    setError: BannerFormSetError,
    save: BannerSaveLock,
  ) => {
    update.mutate(
      {
        id: bannerId,
        data: {
          ...bannerFormValuesToUpdateDto(values),
          expectedUpdatedAt: save.expectedUpdatedAt,
        },
      },
      {
        onSuccess: (response) => {
          void invalidateList();
          // The version just written: a quick way back to this banner must
          // not start from the one it replaced.
          queryClient.setQueryData(
            getAdminBannerControllerFindByIdQueryKey(bannerId),
            response,
          );
          toast.success(d.toastUpdated);
          router.push("/banners");
        },
        onError: (error) => {
          // A colleague saved first: the panel in the bar — checked before
          // the slot-limit 409, which shares the status.
          if (save.onSaveError(error)) return;
          // TASK-1984 Rule 6b: a refused field lands under it; the slot limit
          // and anything else are a toast, in the server's words if it has any.
          if (placeBannerSaveError(error, setError)) return;
          toast.error(
            bannerWriteErrorMessage(error) ??
              refusalMessage(error) ??
              d.toastUpdateFailed,
          );
        },
      },
    );
  };

  const handleDuplicate = (source: BannerEntity) => {
    create.mutate(
      { data: duplicateBannerPayload(source) },
      {
        onSuccess: (response) => {
          void invalidateList();
          toast.success(d.toastDuplicated);
          router.push(`/banners/${response.data.id}/edit`);
        },
        onError: () => toast.error(d.toastDuplicateFailed),
      },
    );
  };

  const handleDelete = async (source: BannerEntity) => {
    const confirmed = await confirm({
      title: d.deleteTitle(source.title),
      description: d.deleteDescription,
      confirmLabel: d.deleteConfirmLabel,
      destructive: true,
    });
    if (!confirmed) return;
    remove.mutate(
      { id: source.id },
      {
        onSuccess: () => {
          void invalidateList();
          toast.success(d.toastDeleted);
          router.push("/banners");
        },
        onError: () => toast.error(d.toastDeleteFailed),
      },
    );
  };

  // TASK-667: no read-only view flashing for a writer while the rights load.
  if (isLoading || arePermissionsLoading) return <BannerFormSkeleton />;

  const busy = update.isPending || create.isPending || remove.isPending;
  const state = banner ? bannerDisplayState(banner, dataUpdatedAt) : null;
  const windowLine = banner
    ? bannerWindowLines(banner, dataUpdatedAt).primary
    : undefined;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Link
            href="/banners"
            className="text-sm text-muted-foreground hover:text-foreground"
          >
            {d.back}
          </Link>
          <h2 className="font-display text-2xl font-semibold tracking-tight text-foreground">
            {banner?.title || d.editHeading}
          </h2>
          {banner && state && (
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={STATE_BADGE[state]}>
                {d.displayStates[state]}
              </Badge>
              <span className="text-xs text-muted-foreground">
                {[d.placements[banner.placement], windowLine]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
          )}
        </div>
        {banner && canWrite && (
          <RowActionsMenu
            label={dict.common.registry.rowActionsAria(banner.title)}
            className="mt-6 size-11 border md:size-9"
            items={[
              {
                label: d.duplicate,
                onSelect: () => handleDuplicate(banner),
                disabled: busy,
              },
              {
                label: d.deleteAction,
                onSelect: () => void handleDelete(banner),
                destructive: true,
                separatorBefore: true,
                disabled: busy,
              },
            ]}
          />
        )}
      </div>

      {isError && !isNotFound ? (
        <p role="alert" className="text-sm text-destructive">
          {d.loadOneError}
        </p>
      ) : banner && !canWrite ? (
        <BannerReadOnly banner={banner} />
      ) : banner ? (
        <BannerForm
          id={bannerId}
          defaultValues={mapBannerToFormValues(banner)}
          lock={lock}
          onSubmit={handleSubmit}
          isPending={update.isPending}
          submitLabel={dict.common.save}
        />
      ) : null}

      {confirmDialog}
    </div>
  );
}

/** Map a fetched banner entity onto the form's string-based input shape. */
function mapBannerToFormValues(banner: BannerEntity): Partial<BannerFormInput> {
  return {
    placement: banner.placement,
    title: banner.title,
    subtitle: banner.subtitle ?? "",
    imageUrl: banner.imageUrl ?? "",
    ctaLabel: banner.ctaLabel ?? "",
    ctaHref: banner.ctaHref ?? "",
    theme: banner.theme ?? "",
    status: banner.status,
    // Seed the datetime-local input ("YYYY-MM-DDTHH:mm") from the ISO instant,
    // in KYIV time — the list next door renders the same instant through the
    // Kyiv-pinned `formatDateTime`, and a browser-zone seed made the two screens
    // disagree on any machine outside Kyiv.
    scheduledAt: banner.scheduledAt
      ? toKyivDateTimeLocal(banner.scheduledAt)
      : "",
    // TASK-429: the window END must be seeded too. Without it the field renders
    // empty on every edit and the next save — which always carries `status` —
    // would silently WIPE a live window.
    scheduledUntil: banner.scheduledUntil
      ? toKyivDateTimeLocal(banner.scheduledUntil)
      : "",
  };
}
