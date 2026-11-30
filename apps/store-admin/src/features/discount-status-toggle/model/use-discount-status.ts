"use client";

import { useCallback, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import { useConfirmDialog } from "@/shared/ui";
import { dict } from "@/shared/config";
import { isStaleWriteError, replaceListItem } from "@/shared/lib";
import {
  getAdminGetDiscountQueryKey,
  getAdminListDiscountsQueryKey,
  useAdminDeactivateDiscount,
  useAdminUpdateDiscount,
  type DiscountEntity,
} from "@/entities/discount";

const d = dict.discounts;

export interface DiscountStatusApi {
  /** «Вимкнути…» — asks with the consequences first (ПК6), then soft-deactivates. */
  requestDeactivate: (discount: DiscountEntity) => void;
  /** «Увімкнути» — the safe direction, one step, no prompt. */
  activate: (discount: DiscountEntity) => void;
  isPending: boolean;
  /** Render once in the caller's JSX. */
  confirmDialog: ReactNode;
}

/**
 * The on/off pair of a promo code, for the registry's «⋯» (DiscountsProposal
 * ПК1/ПК6, TASK-1085).
 *
 * It replaces the status cell's asymmetric «Деактивувати» button / «Неактивний»
 * badge. Nothing was dropped and both directions now live in one place:
 *
 * - OFF is the same soft-deactivate the button sent (`DELETE
 *   /admin/discounts/:id`), now behind an AlertDialog that says what happens to
 *   carts and orders — the button switched a live code off on one click.
 * - ON was only reachable through the edit form's checkbox; it is the same
 *   `PATCH { isActive: true }` that form sends, offered from the list too.
 *
 * Both endpoints sit behind `discounts:write`; the caller gates the menu items.
 */
export function useDiscountStatus(): DiscountStatusApi {
  const queryClient = useQueryClient();
  const deactivate = useAdminDeactivateDiscount();
  const update = useAdminUpdateDiscount();
  const { confirm, confirmDialog } = useConfirmDialog();

  const isPending = deactivate.isPending || update.isPending;

  const invalidate = useCallback(
    (id: string) => {
      // Prefix match: every page, search and view counter of the list.
      void queryClient.invalidateQueries({
        queryKey: getAdminListDiscountsQueryKey(),
      });
      void queryClient.invalidateQueries({
        queryKey: getAdminGetDiscountQueryKey(id),
      });
    },
    [queryClient],
  );

  // TASK-2673 (forms.md Rule 8d): both writes answer the full discount. Putting it
  // into the list cache at once means «вимкнути → увімкнути» on the same row,
  // before the refetch lands, sends the NEW `updatedAt` — not a false 409.
  const writeRow = useCallback(
    (row: DiscountEntity) => {
      replaceListItem(queryClient, getAdminListDiscountsQueryKey(), row);
    },
    [queryClient],
  );

  const requestDeactivate = useCallback(
    (discount: DiscountEntity) => {
      void (async () => {
        const confirmed = await confirm({
          title: d.disableTitle(discount.code),
          description: d.disableDescription,
          confirmLabel: d.disableConfirm,
        });
        if (!confirmed) return;
        deactivate.mutate(
          // TASK-2673: the row's version as the list showed it.
          {
            id: discount.id,
            params: { expectedUpdatedAt: discount.updatedAt },
          },
          {
            onSuccess: (response) => {
              writeRow(response.data);
              invalidate(discount.id);
              toast.success(d.toastDeactivated);
            },
            // The stale text names no direction, so it serves both toggles.
            onError: (error) => {
              if (isStaleWriteError(error)) {
                invalidate(discount.id);
                toast.error(d.toastActivateStale);
                return;
              }
              toast.error(d.toastDeactivateFailed);
            },
          },
        );
      })();
    },
    [confirm, deactivate, invalidate, writeRow],
  );

  const activate = useCallback(
    (discount: DiscountEntity) => {
      update.mutate(
        {
          id: discount.id,
          data: { isActive: true, expectedUpdatedAt: discount.updatedAt },
        },
        {
          onSuccess: (response) => {
            writeRow(response.data);
            invalidate(discount.id);
            toast.success(d.toastActivated);
          },
          // TASK-2537: a colleague edited the code since the list was read. A
          // toggle holds no draft, so no panel — re-read the list and say so.
          onError: (error) => {
            if (isStaleWriteError(error)) {
              invalidate(discount.id);
              toast.error(d.toastActivateStale);
              return;
            }
            toast.error(d.toastActivateFailed);
          },
        },
      );
    },
    [invalidate, update, writeRow],
  );

  return { requestDeactivate, activate, isPending, confirmDialog };
}
