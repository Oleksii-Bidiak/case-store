"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  GroupPositionsSection,
  ProductGroupForm,
  placeProductGroupSaveError,
  productGroupFormValuesToDto,
  type ProductGroupFormLock,
  type ProductGroupFormSetError,
  type ProductGroupFormInput,
  type ProductGroupFormValues,
  type ProductGroupSaveLock,
} from "@/features/product-group-form";
import {
  fetchFreshProductGroup,
  getProductGroupControllerFindAllQueryKey,
  getProductGroupControllerFindByIdQueryKey,
  useProductGroupControllerFindById,
  useProductGroupControllerUpdate,
  type ProductGroupDetailEntity,
} from "@/entities/product-group";
import { useAuth } from "@/entities/session";
import { PERM } from "@/entities/permission";
import { Badge, ErrorState } from "@/shared/ui";
import { dict } from "@/shared/config";
import { refusalMessage } from "@/shared/lib/refusal-message";
import { ProductGroupFormSkeleton } from "./product-group-form-skeleton";

const g = dict.productGroups;

const LIST_PATH = "/product-groups";

interface EditProductGroupViewProps {
  groupId: string;
}

/**
 * The group page (wave 198, ProductGroupsProposal ГТ3–ГТ5, ГТ9; TASK-1084):
 * the group's name as the title with its flag, the sectioned form, and the
 * positions managed in place. Without `products:write` (TASK-1011) the page
 * is read-only and offers no membership changes. A missing group (404) goes
 * back to the list.
 *
 * «Видалити групу…» from the artboard is not here: the API has no delete for
 * a group (API tail).
 */
export function EditProductGroupView({ groupId }: EditProductGroupViewProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const canWrite = can(PERM.productsWrite);

  const { data, isLoading, isError, error, refetch, isFetching } =
    useProductGroupControllerFindById(groupId);
  const update = useProductGroupControllerUpdate();

  const isNotFound = error?.response?.status === 404;

  useEffect(() => {
    if (isNotFound) router.replace(LIST_PATH);
  }, [isNotFound, router]);

  const group = data?.data;

  // TASK-2537: the version the form is judged against, and the way back to
  // the server's one when a colleague saved first.
  const lock: ProductGroupFormLock | undefined = group
    ? {
        current: group.updatedAt,
        fetchFresh: async () => {
          const fresh = await fetchFreshProductGroup(queryClient, groupId);
          return {
            version: fresh.updatedAt,
            values: mapGroupToFormValues(fresh),
          };
        },
      }
    : undefined;

  const handleSubmit = (
    values: ProductGroupFormValues,
    setError: ProductGroupFormSetError,
    save: ProductGroupSaveLock,
  ) => {
    update.mutate(
      {
        id: groupId,
        data: {
          ...productGroupFormValuesToDto(values),
          expectedUpdatedAt: save.expectedUpdatedAt,
        },
      },
      {
        onSuccess: () => {
          void queryClient.invalidateQueries({
            queryKey: getProductGroupControllerFindAllQueryKey(),
          });
          void queryClient.invalidateQueries({
            queryKey: getProductGroupControllerFindByIdQueryKey(groupId),
          });
          toast.success(g.toastUpdated);
          router.push(LIST_PATH);
        },
        // TASK-1984 Rule 6b: under the field when it is about one; a refusal
        // no field takes in the server's own words.
        onError: (error) => {
          // A colleague saved first: the panel in the bar, not a toast.
          if (save.onSaveError(error)) return;
          if (placeProductGroupSaveError(error, setError)) return;
          toast.error(refusalMessage(error) ?? g.toastUpdateFailed);
        },
      },
    );
  };

  if (isLoading) return <ProductGroupFormSkeleton />;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Link
          href={LIST_PATH}
          className="w-fit rounded-xs text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {g.back}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-display text-2xl font-semibold tracking-tight break-words text-foreground">
            {group?.name ?? g.editHeading}
          </h2>
          {group ? (
            <Badge variant={group.isActive ? "default" : "secondary"}>
              {group.isActive ? g.statusActive : g.statusInactive}
            </Badge>
          ) : null}
        </div>
      </div>

      {isError && !isNotFound ? (
        <ErrorState
          variant="card"
          message={g.loadOneError}
          onRetry={() => void refetch()}
          isRetrying={isFetching}
        />
      ) : group ? (
        <ProductGroupForm
          id={groupId}
          defaultValues={mapGroupToFormValues(group)}
          lock={lock}
          positions={group.positions}
          onSubmit={handleSubmit}
          isPending={update.isPending}
          cancelHref={LIST_PATH}
          readOnly={!canWrite}
          renderPositions={(axes, problems) => (
            <GroupPositionsSection
              groupId={groupId}
              positions={group.positions}
              axes={axes}
              problems={problems}
              canWrite={canWrite}
            />
          )}
        />
      ) : null}
    </div>
  );
}

/** Map a fetched group entity onto the form's input shape. */
function mapGroupToFormValues(
  group: ProductGroupDetailEntity,
): Partial<ProductGroupFormInput> {
  return {
    name: group.name,
    axes: [...group.axes]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((axis) => ({ name: axis.name })),
    isActive: group.isActive,
  };
}
