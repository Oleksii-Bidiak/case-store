"use client";

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getAdminOrderControllerFindAllQueryKey,
  getAdminOrderControllerFindByIdQueryKey,
  getAdminOrderControllerGetAllowedTransitionsQueryKey,
  getAdminOrderControllerGetHistoryQueryKey,
  getAdminOrderMoneyControllerGetQueryKey,
  useAdminOrderControllerGetAllowedTransitions,
  useAdminOrderControllerRefuseParcel,
  type OrderRefusalReason,
} from "@/entities/order";
import { getAdminDashboardControllerGetNeedsActionQueryKey } from "@/entities/dashboard";
import { toast } from "@/shared/ui/toast";
import { dict } from "@/shared/config";
import { parcelRefusalErrorMessage } from "./parcel-refusal-error";

export interface ParcelRefusalInput {
  reason: OrderRefusalReason;
  /** The operator's remark; blank means none and is not sent. */
  note: string;
  /** The lock token of the version the decision was taken on. */
  expectedUpdatedAt: string;
}

export interface OrderParcelRefusalApi {
  /**
   * The order's lock token — the `updatedAt` the allowed-transitions read
   * reports, i.e. the same source and the same cache entry the status control
   * sends back. Undefined while that read is in flight or has failed.
   */
  expectedUpdatedAt: string | undefined;
  /**
   * Record the refusal. `onSettled` fires when the dialog has nothing left to
   * hold: the write landed, or the order moved under it.
   */
  refuseParcel: (input: ParcelRefusalInput, onSettled: () => void) => void;
  isPending: boolean;
}

/**
 * «Відмова / не забрав» (TASK-2050) — the write half.
 *
 * The shipped parcel never reached the buyer, so the order is cancelled with a
 * reason. Its stock does NOT come back here — the parcel is still travelling;
 * «Посилку повернуто на склад» (TASK-2575) credits it once it arrives. Nothing
 * is optimistic: after the server confirms, everything the status control
 * re-reads after a status write is re-read here too — the order, its history,
 * its legal moves and lock token, its money (a paid order now owes the buyer),
 * the list and the dashboard counters.
 */
export function useOrderParcelRefusal(orderId: string): OrderParcelRefusalApi {
  const queryClient = useQueryClient();
  const transitions = useAdminOrderControllerGetAllowedTransitions(orderId);
  const { mutate, isPending } = useAdminOrderControllerRefuseParcel();

  const refreshOrder = useCallback(() => {
    for (const queryKey of [
      getAdminOrderControllerFindByIdQueryKey(orderId),
      getAdminOrderControllerGetHistoryQueryKey(orderId),
      // The legal moves and the lock token moved with the order.
      getAdminOrderControllerGetAllowedTransitionsQueryKey(orderId),
      // What the «Оплата» block offers depends on the status; the Orval keys
      // are flat strings, so `findById` does not reach this one by prefix.
      getAdminOrderMoneyControllerGetQueryKey(orderId),
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  }, [orderId, queryClient]);

  const refuseParcel = useCallback(
    (input: ParcelRefusalInput, onSettled: () => void) => {
      if (isPending) return;
      const note = input.note.trim();
      mutate(
        {
          orderId,
          data: {
            reason: input.reason,
            ...(note.length > 0 ? { note } : {}),
            expectedUpdatedAt: input.expectedUpdatedAt,
          },
        },
        {
          onSuccess: () => {
            refreshOrder();
            void queryClient.invalidateQueries({
              queryKey: getAdminOrderControllerFindAllQueryKey(),
            });
            // The order left «відправлені» — the needs-action counters moved.
            void queryClient.invalidateQueries({
              queryKey: getAdminDashboardControllerGetNeedsActionQueryKey(),
            });
            onSettled();
            toast.success(dict.orders.parcelRefusalDone);
          },
          onError: (error) => {
            const { message, conflict } = parcelRefusalErrorMessage(error);
            // The card showed an order the server no longer agrees with: the
            // draft was decided against a version that is gone.
            if (conflict) {
              refreshOrder();
              onSettled();
            }
            toast.error(message);
          },
        },
      );
    },
    [isPending, mutate, orderId, queryClient, refreshOrder],
  );

  return {
    expectedUpdatedAt: transitions.data?.data?.updatedAt,
    refuseParcel,
    isPending,
  };
}
