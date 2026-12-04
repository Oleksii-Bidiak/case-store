"use client";

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetGuestOrderQueryKey,
  getGetOrderQueryKey,
  getGetOrdersQueryKey,
  useSwitchGuestOrderToPayOnDelivery,
  useSwitchOrderToPayOnDelivery,
} from "@/entities/order";
import { dict } from "@/shared/config";
import { apiErrorCode } from "@/shared/lib/api-error";
import type { OrderDoor } from "./use-order-payment";

/**
 * Why the switch did not happen. `"refetched"` is not shown to anyone: the
 * money arrived in the meantime, and the refetched order says so itself.
 */
export type PayOnDeliveryFailure = "expired" | "refetched" | "generic";

export interface UsePayOnDeliveryResult {
  /** Resolves to `null` once the order is cash on delivery, or to the reason. */
  switchToPayOnDelivery: () => Promise<PayOnDeliveryFailure | null>;
  isSwitching: boolean;
}

/** The API's coded refusals (`PayOnDeliveryRefusedError`, TASK-2083). */
const DEADLINE_PASSED = "PAY_ON_DELIVERY_DEADLINE_PASSED";
const ALREADY_PAID = "PAY_ON_DELIVERY_ALREADY_PAID";

/**
 * usePayOnDelivery — «Оплачу при отриманні» (TASK-2083): switch an unpaid card
 * or instalment order to cash on delivery before its reservation deadline.
 *
 * The sibling of {@link useOrderPayment}, through the same door. Whatever the
 * answer, the order is read again — on success it is ON_DELIVERY now (the panel
 * goes and «Спосіб оплати» reads «При отриманні»), on «already paid» the money
 * is in, on «deadline passed» the server is about to cancel it. The account
 * door also refreshes the history list, whose cards carry «Оплатити».
 */
export function usePayOnDelivery(door: OrderDoor): UsePayOnDeliveryResult {
  const queryClient = useQueryClient();
  const account = useSwitchOrderToPayOnDelivery();
  const guest = useSwitchGuestOrderToPayOnDelivery();
  const { orderId, guestToken } = door;

  const refetchOrder = useCallback(async () => {
    if (guestToken) {
      await queryClient.invalidateQueries({
        queryKey: getGetGuestOrderQueryKey(guestToken),
      });
      return;
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: getGetOrderQueryKey(orderId) }),
      queryClient.invalidateQueries({ queryKey: getGetOrdersQueryKey() }),
    ]);
  }, [queryClient, orderId, guestToken]);

  const switchToPayOnDelivery = useCallback(async () => {
    try {
      if (guestToken) await guest.mutateAsync({ token: guestToken });
      else await account.mutateAsync({ orderId });
      await refetchOrder();
      return null;
    } catch (error) {
      const code = apiErrorCode(error);
      if (code === ALREADY_PAID) {
        await refetchOrder();
        return "refetched";
      }
      if (code === DEADLINE_PASSED) {
        void refetchOrder();
        return "expired";
      }
      return "generic";
    }
  }, [account, guest, orderId, guestToken, refetchOrder]);

  return {
    switchToPayOnDelivery,
    isSwitching: account.isPending || guest.isPending,
  };
}

/** Copy for a switch that did not happen; `null` when there is nothing to say. */
export function payOnDeliveryMessage(
  failure: PayOnDeliveryFailure,
): string | null {
  const copy = dict.order.payment;
  if (failure === "refetched") return null;
  if (failure === "expired") return copy.deadlinePassed;
  return copy.payOnDeliveryFailed;
}
