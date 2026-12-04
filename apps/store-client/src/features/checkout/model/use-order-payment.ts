"use client";

import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetGuestOrderQueryKey,
  getGetOrderQueryKey,
  getGetOrdersQueryKey,
} from "@/entities/order";
import {
  usePaymentControllerCreateCheckout,
  usePaymentControllerCreateGuestCheckout,
} from "@/entities/payment";
import { dict } from "@/shared/config";
import { apiErrorCode, apiErrorStatus } from "@/shared/lib/api-error";
import { submitPaymentHandoff } from "../lib/payment-handoff";
import { rememberPaymentAttempt } from "../lib/payment-attempt";

/**
 * Which door an order is reached by (TASK-2033): the account's, by the order id
 * behind the session, or a guest's, by the link token from the e-mail. The
 * guest door still carries the order id — the note that this browser went off
 * to pay (`rememberPaymentAttempt`) is keyed by it on every page.
 */
export interface OrderDoor {
  orderId: string;
  /** Present → the guest door (`/api/…/guest/:token/…`), no session needed. */
  guestToken?: string;
}

/**
 * Why a handoff could not be started. Each maps to copy that describes the
 * *order*, never the money — a failed handoff means no payment was attempted,
 * so there is nothing to be uncertain about.
 */
export type PaymentStartFailure =
  | "unavailable" // 503 — provider not configured
  | "account" //     401 — the endpoint requires a session
  | "expired" //     409 PAYMENT_CHECKOUT_RESERVATION_EXPIRED — the deadline passed
  | "conflict" //    409 — already paid, or no longer payable
  | "generic";

export interface UseOrderPaymentResult {
  /**
   * Open a payment attempt for the order behind `door` and hand the browser to
   * the provider.
   *
   * Resolves to `null` on success — by then the browser is already navigating
   * away — and to the reason on failure.
   */
  startPayment: (door: OrderDoor) => Promise<PaymentStartFailure | null>;
  isStarting: boolean;
  failure: PaymentStartFailure | null;
  reset: () => void;
}

/** The deadline passed: the server cancels the order within a minute (TASK-2081). */
const RESERVATION_EXPIRED = "PAYMENT_CHECKOUT_RESERVATION_EXPIRED";

function classify(error: unknown): PaymentStartFailure {
  // The coded refusal first — read from the body's `error`, never the prose.
  if (apiErrorCode(error) === RESERVATION_EXPIRED) return "expired";
  const status = apiErrorStatus(error);
  if (status === 503) return "unavailable";
  if (status === 401 || status === 403) return "account";
  if (status === 409) return "conflict";
  return "generic";
}

/**
 * useOrderPayment — start (or restart) an online payment for an existing order.
 *
 * **Every call opens a NEW payment attempt, and that is the point.** The provider
 * refuses a second payment under an identifier it has already seen, so retrying a
 * declined card cannot mean "resend the old handoff" — it means asking the server
 * for a fresh `Payment` with a fresh id (docs/payments-liqpay.md §3, step 9).
 * Nothing here caches or reuses a previous response; the mutation is fired again
 * and the returned fields are submitted as they arrive.
 *
 * Shared by checkout (first attempt), the order pages (retry) and the order
 * history so all go through the same code and cannot drift into different
 * behaviour. The door is per call: checkout learns the order id only once the
 * order is placed. A guest door (TASK-2033) asks the token endpoint, which sends
 * the shopper back from LiqPay to `/orders/guest/<token>`.
 */
export function useOrderPayment(): UseOrderPaymentResult {
  const [failure, setFailure] = useState<PaymentStartFailure | null>(null);
  const queryClient = useQueryClient();
  const account = usePaymentControllerCreateCheckout();
  const guest = usePaymentControllerCreateGuestCheckout();

  const startPayment = useCallback(
    async (door: OrderDoor): Promise<PaymentStartFailure | null> => {
      setFailure(null);
      try {
        const response = door.guestToken
          ? await guest.mutateAsync({ token: door.guestToken })
          : await account.mutateAsync({ orderId: door.orderId });
        const handoff = response?.data;

        if (!handoff?.url || !handoff.fields) {
          setFailure("generic");
          return "generic";
        }

        // Written before the navigation, not after: once `submit()` runs the
        // page is on its way out and nothing further of ours will execute.
        rememberPaymentAttempt(door.orderId, handoff.paymentId);
        submitPaymentHandoff(handoff);
        return null;
      } catch (error) {
        const reason = classify(error);
        setFailure(reason);
        // The server knows something this page does not (the deadline passed,
        // the money landed): read the order again so the buttons follow it.
        if (reason === "expired" || reason === "conflict") {
          void (door.guestToken
            ? queryClient.invalidateQueries({
                queryKey: getGetGuestOrderQueryKey(door.guestToken),
              })
            : Promise.all([
                queryClient.invalidateQueries({
                  queryKey: getGetOrderQueryKey(door.orderId),
                }),
                queryClient.invalidateQueries({
                  queryKey: getGetOrdersQueryKey(),
                }),
              ]));
        }
        return reason;
      }
    },
    [account, guest, queryClient],
  );

  return {
    startPayment,
    isStarting: account.isPending || guest.isPending,
    failure,
    reset: useCallback(() => setFailure(null), []),
  };
}

/** Copy for a handoff failure raised while placing an order. */
export function checkoutHandoffMessage(failure: PaymentStartFailure): string {
  const copy = dict.checkout.payment;
  if (failure === "unavailable") return copy.errorUnavailable;
  if (failure === "account") return copy.errorAccount;
  if (failure === "conflict" || failure === "expired") {
    return copy.errorConflict;
  }
  return copy.errorGeneric;
}

/** Copy for a handoff failure raised while retrying from the order page. */
export function retryHandoffMessage(failure: PaymentStartFailure): string {
  const copy = dict.order.payment;
  if (failure === "unavailable") return copy.retryUnavailable;
  if (failure === "expired") return copy.deadlinePassed;
  if (failure === "conflict") return copy.retryConflict;
  return copy.retryGeneric;
}
