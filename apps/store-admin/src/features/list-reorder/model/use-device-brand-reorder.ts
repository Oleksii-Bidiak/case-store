"use client";

/**
 * Device-brand reorder (TASK-295) — ONE global bucket, so the payload is a bare
 * `{ orderedIds }` naming every brand in the list. Since wave 198 (TASK-1082)
 * it posts the «Скасувати» toast after a move, like the other flat lists.
 */

import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getAdminDeviceControllerFindBrandsQueryKey,
  getAdminDeviceControllerFindBrandsQueryOptions,
  useAdminDeviceControllerReorderBrands,
  type AdminDeviceBrandListResponse,
  type DeviceBrandEntity,
  type ReorderDeviceBrandsDto,
} from "@/entities/device";
import {
  flatReorderPayload,
  flatReorderStrings,
  freshListRead,
  isFlatReorderConflict,
  type ReorderLifecycleApi,
} from "@/shared/lib/list-reorder";
import type { TreeItem } from "@/shared/lib/sortable-tree";
import { useUndoToastReorder } from "./use-undo-toast-reorder";

const BRANDS_KEY = getAdminDeviceControllerFindBrandsQueryKey();

export function deviceBrandsToItems(brands: DeviceBrandEntity[]): TreeItem[] {
  return brands.map((brand) => ({
    id: brand.id,
    parentId: null,
    label: brand.name,
  }));
}

export interface UseDeviceBrandReorderOptions {
  /** The COMPLETE brand list (a filtered one would 409). */
  items: TreeItem[];
  onFocusRow?: (id: string) => void;
}

export function useDeviceBrandReorder({
  items,
  onFocusRow,
}: UseDeviceBrandReorderOptions): ReorderLifecycleApi {
  const queryClient = useQueryClient();
  const reorder = useAdminDeviceControllerReorderBrands();
  const { mutate: rawMutate } = reorder;

  // TASK-2606: the full new order plus the order it was made from.
  const toPayload = useCallback(
    (from: TreeItem[], to: TreeItem[]): ReorderDeviceBrandsDto | null =>
      flatReorderPayload(from, to),
    [],
  );

  const mutate = useCallback(
    (
      payload: ReorderDeviceBrandsDto,
      callbacks: {
        onSuccess: (response: AdminDeviceBrandListResponse) => void;
        onError: (error: unknown) => void;
        onSettled: () => void;
      },
    ) => {
      rawMutate({ data: payload }, callbacks);
    },
    [rawMutate],
  );

  const refetch = useCallback(
    () =>
      queryClient
        .fetchQuery(
          freshListRead(getAdminDeviceControllerFindBrandsQueryOptions()),
        )
        .then((fresh: AdminDeviceBrandListResponse) =>
          deviceBrandsToItems(fresh?.data ?? []),
        ),
    [queryClient],
  );

  const strings = useMemo(() => flatReorderStrings, []);

  return useUndoToastReorder<
    ReorderDeviceBrandsDto,
    AdminDeviceBrandListResponse
  >({
    resource: "device-brands",
    items,
    toPayload,
    mutate,
    isPending: reorder.isPending,
    queryKey: BRANDS_KEY,
    refetch,
    strings,
    onFocusRow,
    isConflict: isFlatReorderConflict,
  });
}
