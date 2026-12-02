"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  CarouselForm,
  carouselFormValuesToUpdateDto,
  type CarouselFormInput,
  type CarouselFormLock,
  placeCarouselSaveError,
  type CarouselFormSetError,
  type CarouselFormValues,
  type CarouselSaveLock,
} from "@/features/carousel-form";
import type { CarouselPickedItem } from "@/features/carousel-item-picker";
import {
  getAdminCarouselControllerFindAllQueryKey,
  getAdminCarouselControllerFindByIdQueryKey,
  getAdminCarouselControllerGetItemsQueryKey,
  useAdminCarouselControllerDelete,
  useAdminCarouselControllerFindById,
  useAdminCarouselControllerGetItems,
  useAdminCarouselControllerSetItems,
  useAdminCarouselControllerUpdate,
  DuplicateCarouselItemsError,
  fetchFreshCarousel,
  fetchFreshCarouselItems,
  useDuplicateCarousel,
  type CarouselEntity,
} from "@/entities/carousel";
import { useAuth } from "@/entities/session";
import { PERM } from "@/entities/permission";
import { Badge, RowActionsMenu, useConfirmDialog } from "@/shared/ui";
import { dict } from "@/shared/config";
import { refusalMessage } from "@/shared/lib/refusal-message";
import { formatDate, toKyivDateTimeLocal } from "@/shared/lib";
import { useStaleWriteGuard } from "@/shared/lib/use-stale-write-guard";
import { CarouselFormSkeleton } from "./carousel-form-skeleton";
import {
  AutoSourcePanel,
  ManualItemsPanel,
  itemsPayload,
  sameItemOrder,
  toPickedItems,
} from "./carousel-source-panels";
import { CarouselHomeRow } from "./carousel-home-row";
import { CarouselReadOnly } from "./carousel-read-only";

const d = dict.carousels;

interface EditCarouselViewProps {
  carouselId: string;
}

/**
 * Edit-carousel body (CarouselsProposal КР5–КР7): the carousel's own title as
 * the heading with its status and place, «⋯» with «Дублювати» / «Видалити…»,
 * then the form. The item list is part of the form's ONE «Зберегти»: the saved
 * list is read from `GET …/items`, edits live in a draft over it, and saving
 * writes the carousel first and the list right after — each only if it
 * changed (an untouched page still re-saves the carousel).
 *
 * The draft is an OVERLAY, not a seeded copy (forms.md): `null` means «the
 * saved list», so a background refetch shows through until the operator
 * touches the list, and «Скасувати зміни» is simply `null` again.
 *
 * ── A colleague saved first (TASK-2537) ─────────────────────────────────────
 * Two writes, two tokens: the carousel goes with its `updatedAt` (`lock`, the
 * panel in the bar), the item list with its own `meta.version` (the panel
 * above the list). Neither write moves the other's token, so the one
 * «Зберегти» never refuses its own second step; each answer goes straight
 * into its cache, so the next save does not send the version it replaced.
 * The carousel is written only when its own fields changed (TASK-2706): every
 * PUT moves `updatedAt`, so a list-only save must not — or a colleague's open
 * page would refuse in the bar instead of showing the panel above the list.
 * «Залишити мої зміни» on the list keeps the operator's whole list — the list
 * is one value, there is no per-product merge.
 */
export function EditCarouselView({ carouselId }: EditCarouselViewProps) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const { data, isLoading, isError, error } =
    useAdminCarouselControllerFindById(carouselId);
  const itemsQuery = useAdminCarouselControllerGetItems(carouselId);
  const update = useAdminCarouselControllerUpdate();
  const setItems = useAdminCarouselControllerSetItems();
  const remove = useAdminCarouselControllerDelete();
  const { duplicate, isPending: isDuplicating } = useDuplicateCarousel();
  const { confirm, confirmDialog } = useConfirmDialog();
  const { can, arePermissionsLoading } = useAuth();
  const canWrite = can(PERM.carouselsWrite);

  const isNotFound = error?.response?.status === 404;

  useEffect(() => {
    if (isNotFound) {
      router.replace("/carousels");
    }
  }, [isNotFound, router]);

  const carousel = data?.data;
  const savedItems = useMemo(
    () => toPickedItems(itemsQuery.data?.data ?? []),
    [itemsQuery.data],
  );
  const [draftItems, setDraftItems] = useState<CarouselPickedItem[] | null>(
    null,
  );
  const items = draftItems ?? savedItems;
  const itemsDirty =
    draftItems !== null && !sameItemOrder(draftItems, savedItems);

  // TASK-2537: the item list's own version, held from the first edit of it.
  const itemsStale = useStaleWriteGuard({
    isDirty: itemsDirty,
    current: itemsQuery.data?.meta?.version ?? "",
    fetchFresh: async () => {
      const fresh = await fetchFreshCarouselItems(queryClient, carouselId);
      return { version: fresh.meta.version };
    },
    // The fetch put the colleague's list into the cache: «the saved list».
    resetTo: () => setDraftItems(null),
  });

  // TASK-2537: the version the carousel's own fields are judged against, and
  // the way back to the server's one when a colleague saved first.
  const lock: CarouselFormLock | undefined = carousel
    ? {
        current: carousel.updatedAt,
        fetchFresh: async () => {
          const fresh = await fetchFreshCarousel(queryClient, carouselId);
          return {
            version: fresh.updatedAt,
            values: mapCarouselToFormValues(fresh),
          };
        },
      }
    : undefined;

  const invalidate = () => {
    void queryClient.invalidateQueries({
      queryKey: getAdminCarouselControllerFindAllQueryKey(),
    });
    void queryClient.invalidateQueries({
      queryKey: getAdminCarouselControllerFindByIdQueryKey(carouselId),
    });
    void queryClient.invalidateQueries({
      queryKey: getAdminCarouselControllerGetItemsQueryKey(carouselId),
    });
  };

  const handleSubmit = async (
    values: CarouselFormValues,
    setError: CarouselFormSetError,
    save: CarouselSaveLock,
  ): Promise<boolean> => {
    const writeItems = values.source === "MANUAL" && itemsDirty;
    // TASK-2706: the carousel itself only when its own fields changed (as the
    // product card does) — every PUT moves `updatedAt`, so a list-only save
    // that still wrote it would make a colleague's open page stale in the bar
    // instead of above the list. Nothing changed at all still writes it.
    if (save.isDirty || !writeItems) {
      try {
        const response = await update.mutateAsync({
          id: carouselId,
          data: {
            ...carouselFormValuesToUpdateDto(values),
            expectedUpdatedAt: save.expectedUpdatedAt,
          },
        });
        // The new `updatedAt` into the cache the token is read from: the form
        // turns pristine once this resolves, and its next edit must not start
        // from the version this save just replaced.
        queryClient.setQueryData(
          getAdminCarouselControllerFindByIdQueryKey(carouselId),
          response,
        );
      } catch (error) {
        // A colleague saved first: the panel in the bar — checked before any
        // field mapping, which shares the status.
        if (save.onSaveError(error)) return false;
        // TASK-1984 Rule 6b: a refused field lands under it; anything else is
        // a toast in the server's words.
        if (!placeCarouselSaveError(error, setError)) {
          toast.error(refusalMessage(error) ?? d.toastUpdateFailed);
        }
        return false;
      }
    }

    if (writeItems) {
      try {
        const response = await setItems.mutateAsync({
          id: carouselId,
          data: { ...itemsPayload(items), expectedVersion: itemsStale.token },
        });
        // The echoed version, into the cache the list's token is read from.
        queryClient.setQueryData(
          getAdminCarouselControllerGetItemsQueryKey(carouselId),
          response,
        );
      } catch (error) {
        // A colleague changed the list: its panel above the list says so.
        // The carousel DID save — its form takes the new baseline.
        if (itemsStale.onSaveError(error)) return true;
        invalidate();
        toast.error(d.toastItemsFailed);
        return true;
      }
    }

    invalidate();
    setDraftItems(null);
    toast.success(d.toastUpdated);
    router.push("/carousels");
    return true;
  };

  const handleDuplicate = async (source: CarouselEntity) => {
    try {
      const copyId = await duplicate(source);
      toast.success(d.toastDuplicated);
      router.push(`/carousels/${copyId}/edit`);
    } catch (error) {
      if (error instanceof DuplicateCarouselItemsError) {
        toast.error(d.toastDuplicateItemsFailed);
        router.push(`/carousels/${error.copyId}/edit`);
        return;
      }
      toast.error(d.toastDuplicateFailed);
    }
  };

  const handleDelete = async (source: CarouselEntity) => {
    const confirmed = await confirm({
      title: d.deleteTitle(source.title),
      description: d.deleteDescription(source.title),
      confirmLabel: d.deleteConfirmLabel,
      destructive: true,
    });
    if (!confirmed) return;
    remove.mutate(
      { id: source.id },
      {
        onSuccess: () => {
          void queryClient.invalidateQueries({
            queryKey: getAdminCarouselControllerFindAllQueryKey(),
          });
          toast.success(d.toastDeleted);
          router.push("/carousels");
        },
        onError: () => toast.error(d.toastDeleteFailed),
      },
    );
  };

  // TASK-667: no read-only view flashing for a writer while the rights load.
  if (isLoading || arePermissionsLoading) return <CarouselFormSkeleton />;

  const busy =
    update.isPending || setItems.isPending || remove.isPending || isDuplicating;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Link
            href="/carousels"
            className="text-sm text-muted-foreground hover:text-foreground"
          >
            {d.back}
          </Link>
          <h2 className="font-display text-2xl font-semibold tracking-tight text-foreground">
            {carousel?.title || d.editHeading}
          </h2>
          {carousel && (
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge carousel={carousel} />
            </div>
          )}
        </div>
        {carousel && canWrite && (
          <RowActionsMenu
            label={dict.common.registry.rowActionsAria(carousel.title)}
            className="mt-6 size-11 border md:size-9"
            items={[
              {
                label: d.duplicate,
                onSelect: () => void handleDuplicate(carousel),
                disabled: busy,
              },
              {
                label: d.deleteAction,
                onSelect: () => void handleDelete(carousel),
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
      ) : carousel && !canWrite ? (
        <CarouselReadOnly
          carousel={carousel}
          items={savedItems}
          itemsLoading={itemsQuery.isLoading}
        />
      ) : carousel ? (
        <CarouselForm
          id={carouselId}
          defaultValues={mapCarouselToFormValues(carousel)}
          lock={lock}
          onSubmit={handleSubmit}
          isPending={update.isPending || setItems.isPending}
          submitLabel={dict.common.save}
          extraDirtySections={itemsDirty ? [dict.carouselItems.heading] : []}
          onDiscardExtra={() => setDraftItems(null)}
          homePlacement={<CarouselHomeRow carouselId={carouselId} />}
          renderItemsSection={(source) =>
            source === "MANUAL" ? (
              <ManualItemsPanel
                items={items}
                onChange={setDraftItems}
                isLoading={itemsQuery.isLoading}
                isError={itemsQuery.isError}
                conflict={itemsStale.panel}
              />
            ) : (
              <AutoSourcePanel source={source} saved={carousel} />
            )
          }
        />
      ) : null}

      {confirmDialog}
    </div>
  );
}

/** «Опубліковано» / «Заплановано на …» / «Чернетка» (TASK-430 keeps the date). */
function StatusBadge({ carousel }: { carousel: CarouselEntity }) {
  if (carousel.status === "SCHEDULED") {
    return (
      <Badge variant="outline">
        {carousel.scheduledAt
          ? d.statusScheduledOn(formatDate(carousel.scheduledAt))
          : d.statusLabels.SCHEDULED}
      </Badge>
    );
  }
  return (
    <Badge variant={carousel.status === "PUBLISHED" ? "default" : "secondary"}>
      {d.statusLabels[carousel.status]}
    </Badge>
  );
}

/** Map a fetched carousel entity onto the form's string-based input shape. */
function mapCarouselToFormValues(
  carousel: CarouselEntity,
): Partial<CarouselFormInput> {
  return {
    title: carousel.title,
    source: carousel.source,
    categoryId: carousel.categoryId ?? "",
    itemLimit: String(carousel.itemLimit),
    status: carousel.status,
    // Seed the datetime-local input ("YYYY-MM-DDTHH:mm") from the ISO instant,
    // in KYIV time — the carousel list renders the same instant through the
    // Kyiv-pinned formatter. See `shared/lib/format/datetime-local.ts`.
    scheduledAt: carousel.scheduledAt
      ? toKyivDateTimeLocal(carousel.scheduledAt)
      : "",
  };
}
