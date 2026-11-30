"use client";

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getProductControllerAdminFindAllQueryKey,
  getProductControllerFindByIdQueryKey,
  productNotReadyMessage,
  useProductControllerActivate,
  useProductControllerDeactivate,
} from "@/entities/product";
import { toast } from "@/shared/ui/toast";
import {
  apiErrorMessage,
  isStaleWriteError,
  replaceListItem,
} from "@/shared/lib";
import { dict } from "@/shared/config";

/** The part of a registry row the toggle needs (TASK-2673). */
export interface ProductStatusRow {
  id: string;
  isActive: boolean;
  /** The row's version as the list showed it. */
  updatedAt: string;
}

export interface ProductStatusSetterApi {
  /** Show (`true`) or hide (`false`) one product. */
  setActive: <T extends ProductStatusRow>(
    product: T,
    isActive: boolean,
  ) => void;
  isPending: boolean;
}

/**
 * Show / hide ONE product from a row's «⋯» menu (wave 198, ProductsProposal).
 *
 * Replaces the per-row `ProductStatusToggle` button: the registry row carries a
 * read-only status badge and the write lives in «⋯», so the hook takes the row
 * at CALL time — one instance serves the whole page instead of one mutation
 * pair per row. Same endpoints and the same invalidation as before; nothing is
 * written optimistically, and a failure now says so instead of failing silent.
 *
 * TASK-2673 (forms.md Rule 8d): the write carries the row's `updatedAt`; the
 * answer's status and version go into the cached row at once, so a second click
 * before the refetch sends the new version. A stale 409 re-reads the list.
 *
 * Hiding a single product does not confirm — it never did, and putting it back
 * is the same menu item, one click away.
 */
export function useProductStatusSetter(): ProductStatusSetterApi {
  const queryClient = useQueryClient();
  const activate = useProductControllerActivate();
  const deactivate = useProductControllerDeactivate();
  const isPending = activate.isPending || deactivate.isPending;
  const activateMutate = activate.mutate;
  const deactivateMutate = deactivate.mutate;

  const setActive = useCallback(
    <T extends ProductStatusRow>(product: T, isActive: boolean) => {
      const mutate = isActive ? activateMutate : deactivateMutate;
      const invalidateList = () =>
        queryClient.invalidateQueries({
          queryKey: getProductControllerAdminFindAllQueryKey(),
        });
      mutate(
        { id: product.id, data: { expectedUpdatedAt: product.updatedAt } },
        {
          onSuccess: (response) => {
            // The list row is richer than the answer (image, deletion info):
            // only the status and the version move.
            replaceListItem(
              queryClient,
              getProductControllerAdminFindAllQueryKey(),
              {
                ...product,
                isActive: response.data.isActive,
                updatedAt: response.data.updatedAt,
              },
            );
            void invalidateList();
            void queryClient.invalidateQueries({
              queryKey: getProductControllerFindByIdQueryKey(product.id),
            });
          },
          onError: (error) => {
            if (isStaleWriteError(error)) {
              void invalidateList();
              toast.error(dict.products.rowStatusStale);
              return;
            }
            // TASK-2573: a readiness refusal names what is missing — never
            // the server's English sentence.
            toast.error(
              productNotReadyMessage(error) ??
                apiErrorMessage(error) ??
                dict.products.rowStatusFailed,
            );
          },
        },
      );
    },
    [activateMutate, deactivateMutate, queryClient],
  );

  return { setActive, isPending };
}
