"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import type { UseFormSetError } from "react-hook-form";
import {
  useCreateOrder,
  type CreateOrderDto,
  type CreatedOrderEntity,
  type OrderEntity,
} from "@/entities/order";
import { getGetCartQueryKey } from "@/entities/cart";
import { getGetDeliveryMethodsQueryKey } from "@/entities/delivery";
import { useAppliedDiscount, clearAppliedDiscount } from "@/entities/discount";
import { useAuth } from "@/entities/session";
import { getGetWishlistQueryKey } from "@/entities/wishlist";
import { dict } from "@/shared/config";
import { apiErrorCode, apiErrorMessage, apiErrorStatus } from "@/shared/lib";
// Direct import — not in the shared/lib barrel.
import { applyServerFieldErrors } from "@/shared/lib/form-errors";
import {
  checkoutContactName,
  type CheckoutFormValues,
} from "./checkout-schema";
import { checkoutServerFieldMap } from "./checkout-server-errors";
import {
  requiresPaymentHandoff,
  toOrderPaymentMethod,
} from "./payment-methods";
import { checkoutHandoffMessage, useOrderPayment } from "./use-order-payment";
import {
  courierAddressLine,
  courierCity,
  type CheckoutDeliveryOptions,
} from "./delivery";
import { useDeliveryOptions } from "./use-delivery-options";

type DeliveryPayload = Pick<
  CreateOrderDto,
  "shippingAddress" | "deliveryMethod" | "pickupPointId"
>;

/**
 * The delivery half of `CreateOrderDto`, by method (TASK-646). Country is fixed
 * to UA; the server recomputes the shipping cost from the method and never
 * takes a price from the client.
 *
 *   - Nova Poshta — the city and branch, with the NP refs from the autocomplete.
 *   - Nova Poshta, directory down (TASK-1097) — the typed city and address with
 *     NO `deliveryMethod` and NO `npCityRef`: the server infers OTHER from that
 *     and accepts it even when «інша доставка» is switched off, because the
 *     shopper never chose it. Sending NOVA_POSHTA would be refused (no ref).
 *   - Pickup — the point id, plus the point's own city and address: `AddressDto`
 *     still requires both, and the server overwrites them with its snapshot.
 *   - Courier — the courier's city and «вулиця, буд, кв. N» as `address1`.
 *   - Other — the typed city and the free-text address / carrier.
 */
export function toDeliveryPayload(
  values: CheckoutFormValues,
  options: CheckoutDeliveryOptions,
): DeliveryPayload {
  const recipient = {
    firstName: values.firstName,
    lastName: values.lastName,
    phone: values.phone,
    country: "UA",
  };

  switch (values.deliveryMethod) {
    case "PICKUP": {
      const point = options.pickupPoints.find(
        (candidate) => candidate.id === values.pickupPointId,
      );
      return {
        deliveryMethod: "PICKUP",
        pickupPointId: values.pickupPointId,
        shippingAddress: {
          ...recipient,
          city: point?.city ?? values.city,
          address1: point?.address ?? point?.name ?? values.deliveryAddress,
        },
      };
    }
    case "COURIER":
      return {
        deliveryMethod: "COURIER",
        shippingAddress: {
          ...recipient,
          // The shop's city, or the one typed when it named none — never an
          // empty string, which `AddressDto` refuses with a 400.
          city: courierCity(options.courier.cityName, values.courierCity),
          address1: courierAddressLine(values),
        },
      };
    case "OTHER":
      return {
        deliveryMethod: "OTHER",
        shippingAddress: {
          ...recipient,
          city: values.city,
          address1: values.deliveryAddress,
        },
      };
    case "NOVA_POSHTA":
    default:
      if (values.npManual) {
        return {
          shippingAddress: {
            ...recipient,
            city: values.city,
            address1: values.deliveryAddress,
          },
        };
      }
      return {
        deliveryMethod: "NOVA_POSHTA",
        shippingAddress: {
          ...recipient,
          city: values.city,
          address1: values.deliveryAddress,
          npCityRef: values.npCityRef || undefined,
          npWarehouseRef: values.npWarehouseRef || undefined,
          npWarehouseName: values.npWarehouseRef
            ? values.deliveryAddress
            : undefined,
        },
      };
  }
}

/**
 * The query flag on `/orders/guest/[token]` that says "you got here straight
 * from checkout" (TASK-1999) — the page then greets the guest the way the
 * in-place success panel did. It carries no data, so a reload or a copied link
 * shows the same greeting and nothing more.
 */
export const GUEST_ORDER_PLACED_PARAM = "placed";

/**
 * The query flag on `/orders/[id]/confirmation` that says "checkout could not
 * hand you to the bank" (TASK-2082): `?payment=handoff-failed`. The payment
 * panel takes it as the reason in its title. Like the flag above it carries no
 * data, and it claims nothing about money — no payment was even attempted.
 */
export const PAYMENT_RESULT_PARAM = "payment";
export const PAYMENT_HANDOFF_FAILED = "handoff-failed";

/** How an order attempt ended — see `submitOrder`. */
export type SubmitOrderOutcome =
  | "placed"
  | "refused"
  | "invalid"
  | "failed"
  | "account-exists"
  | "account-required"
  | "promo-refused";

/** The server's account rules (TASK-2010) — `error` codes on `POST /orders`. */
const ACCOUNT_EXISTS = "ACCOUNT_EXISTS";
/**
 * TASK-2521: the cart changed (409) or is already empty (400) — most often a
 * second tab or a retry already placed the order. One neutral sentence for both.
 */
const CART_ALREADY_ORDERED = "CART_ALREADY_ORDERED";
const CART_EMPTY = "CART_EMPTY";
const isCartGoneRefusal = (
  status: number | undefined,
  code: string | undefined,
) =>
  (status === 409 && code === CART_ALREADY_ORDERED) ||
  (status === 400 && code === CART_EMPTY);
const ACCOUNT_REQUIRED_MESSAGES: Record<string, string> = {
  DISCOUNT_ACCOUNT_REQUIRED: dict.checkout.errorDiscountAccountRequired,
  PAYMENT_ACCOUNT_REQUIRED: dict.checkout.errorPaymentAccountRequired,
};
/**
 * TASK-2543: the promo code itself refused at order time — 400 from the
 * eligibility check, 409 from the redemption (limits reached, or deactivated in
 * between). DISCOUNT_ACCOUNT_REQUIRED is not here: it has its own path above.
 */
const PROMO_REFUSAL_CODES = new Set([
  "DISCOUNT_NOT_FOUND",
  "DISCOUNT_INACTIVE",
  "DISCOUNT_NOT_STARTED",
  "DISCOUNT_EXPIRED",
  "DISCOUNT_MIN_SPEND_NOT_MET",
  "DISCOUNT_MAX_REDEMPTIONS_REACHED",
  "DISCOUNT_USER_LIMIT_REACHED",
]);
const isPromoRefusal = (code: string | undefined): code is string =>
  code !== undefined && PROMO_REFUSAL_CODES.has(code);
/** The cart's sentence for the code, then how to order without it. */
const promoRefusalMessage = (code: string) =>
  `${dict.discounts.errors[code]} ${dict.checkout.errorPromoRefusedHint}`;

export interface UseCheckoutOptions {
  /**
   * Whether the shopper has no account. Guests supply a `contact` block and
   * afterwards go to their token page (or stay here), never to
   * `/orders/[id]/confirmation`: `GET /api/orders/:id` requires a session they
   * do not have.
   */
  isGuest: boolean;
  /**
   * The checkout form's `setError` (TASK-1984, forms Rule 6b): a 400 whose
   * `fieldErrors` name a step-1 field is put under that field. Without it every
   * 400 is a banner.
   */
  setError?: UseFormSetError<CheckoutFormValues>;
}

/**
 * Delivery refusals (`DELIVERY_*`, TASK-643) are written for the shopper — one
 * Ukrainian sentence per code (`order.errors.ts`) — so their `message` is shown
 * as is. Every other 400 sentence is English and never reaches the page.
 */
const isDeliveryRefusal = (code: string | undefined) =>
  code?.startsWith("DELIVERY_") ?? false;
/**
 * TASK-2442: a cart line refused at order time — withdrawn from sale or short
 * of stock. 400 from the pre-check (every refused line), 409 when a racing
 * order took the last units. The server's sentence names the products.
 */
const LINE_REFUSAL_CODES = new Set([
  "PRODUCT_UNAVAILABLE",
  "INSUFFICIENT_STOCK",
]);
const isLineRefusal = (status: number | undefined, code: string | undefined) =>
  (status === 400 || status === 409) &&
  code !== undefined &&
  LINE_REFUSAL_CODES.has(code);

/**
 * useCheckout — order creation, cart invalidation, and whatever has to happen
 * next, which is no longer always "push to the confirmation page".
 *
 * ── The three endings ─────────────────────────────────────────────────────────
 * 1. **Cash on delivery, signed in** — create the order, push to
 *    `/orders/[id]/confirmation`. Unchanged behaviour.
 * 2. **Card / instalments** — create the order, then open a payment attempt and
 *    hand the browser to the provider (`useOrderPayment`). The method itself
 *    already travelled on the first call as `CreateOrderDto.paymentMethod` —
 *    that is what makes the server stamp the 30-minute stock reservation
 *    (TASK-650); the second call only opens the payment attempt
 *    (docs/payments-liqpay.md §3, steps 2–5).
 * 3. **Guest** — create the order and replace the page with the guest's own
 *    order page, `/orders/guest/[token]?placed=1` (TASK-1999), the token being
 *    the one the confirmation e-mail carries. Never `/orders/[id]/confirmation`:
 *    that route needs a JWT, so pushing a guest there would show them a login
 *    screen seconds after they paid us money. Without a token, or when the
 *    payment handoff failed (the guest page cannot retry it, and its alert would
 *    be lost), {@link placedOrder} is surfaced for the in-page success panel.
 *
 * If the handoff itself fails, the order still exists and is still unpaid, so we
 * land on the confirmation page carrying the reason. Nothing anywhere in this
 * flow reports a payment that the server has not confirmed.
 *
 * ── A guest who ticked «Створити акаунт» (TASK-2010) ──────────────────────────
 * `contact.createAccount: true` makes the server create a password-less account
 * in the order's own transaction. Its answer carries `session.accessToken` (and
 * sets the refresh cookie): the shopper is signed in from here on, so the token
 * is stored, the cart and wishlist refetch as the account's, and the order takes
 * the SIGNED-IN endings 1–2 — confirmation page or provider handoff, the latter
 * now authorised by the new session. No `session` despite the tick means the
 * account exists but signing in failed after the commit: the guest panel is
 * shown with «перевірте пошту» — the «Задайте пароль» letter is the way in.
 */
export function useCheckout({ isGuest, setError }: UseCheckoutOptions) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { setTokens } = useAuth();

  // Marks that an order was placed and the page is either navigating away or
  // showing its own success panel. Set synchronously the moment the mutation
  // resolves — i.e. before the cart invalidation's async refetch can report an
  // empty cart — so CheckoutView's empty-cart guard already sees `true` and
  // won't fire `router.replace("/cart")` over the top (the TASK-119 race).
  const [isOrderSubmitted, setIsOrderSubmitted] = useState(false);

  // The created order, kept only for the guest success panel (ending 3).
  const [placedOrder, setPlacedOrder] = useState<OrderEntity | null>(null);

  // The guest's own order access token (TASK-679) — the one the confirmation
  // e-mail carries, returned ONCE by the create call. It is the guest's proof
  // of ownership for the Telegram routes on the success panel. Memory only, on
  // purpose: never localStorage / sessionStorage — it opens the order. Its one
  // other home is the guest page's path (TASK-1999), exactly as in the e-mail.
  const [guestAccessToken, setGuestAccessToken] = useState<string | null>(null);

  // Set when the order was created but the provider handoff was not. Describes
  // the handoff, never the money.
  const [handoffMessage, setHandoffMessage] = useState<string | null>(null);

  // TASK-2010: the account was created with the order, but no session came
  // back — the guest panel tells them to finish it from the letter.
  const [accountPending, setAccountPending] = useState(false);

  // TASK-1984: the last 400 was put under its fields in full — nothing is left
  // for the banner. The fields themselves are kept for the caller's focus.
  const [fieldsCoverRefusal, setFieldsCoverRefusal] = useState(false);
  const refusedFields = useRef<(keyof CheckoutFormValues)[]>([]);

  // Applied promo code (TASK-079) — sent as `discountCode`; the server recomputes
  // and persists it authoritatively. Cleared once the order is placed.
  const appliedDiscount = useAppliedDiscount();

  const mutation = useCreateOrder();
  const { startPayment, isStarting } = useOrderPayment();
  // The pickup point's address and the courier's city (TASK-646) — the same
  // cached `GET /api/delivery/methods` the form was drawn from.
  const { options: deliveryOptions } = useDeliveryOptions();

  /**
   * Place the order, and say how it went:
   *
   *   - `placed`  — created; one of the three endings above followed.
   *   - `refused` — a 400: the server named what it will not accept (a delivery
   *                 method or point switched off, a product gone). The caller
   *                 takes the shopper back to step 1, where the reason is shown
   *                 and the delivery can be changed (CheckoutDelivery.dc.html
   *                 #error). Also a 409 line refusal (TASK-2442): a racing
   *                 order took the last units, so a retry cannot succeed.
   *   - `invalid` — a 400 whose `fieldErrors` landed on step-1 fields
   *                 (TASK-1984): the caller goes back to step 1 and focuses
   *                 {@link firstRefusedField}. Whatever did not map stays the
   *                 banner.
   *   - `failed`  — anything else (network, 5xx, an expired session): nothing
   *                 the shopper entered is wrong, so they stay put and retry.
   *   - `account-exists`   — 409 ACCOUNT_EXISTS (TASK-2010): the guest asked
   *                 for an account on an address that has one. The caller
   *                 turns the contact block into a sign-in and focuses it.
   *   - `account-required` — 400 DISCOUNT_/PAYMENT_ACCOUNT_REQUIRED: a code or
   *                 a card without the box ticked. The caller ticks it and
   *                 shows the Ukrainian reason on step 1.
   *   - `promo-refused` — 400/409 DISCOUNT_* (TASK-2543): the code is used up,
   *                 expired, below its minimum… Nothing on step 1 is wrong, so
   *                 the shopper stays put; the alert says why and to press
   *                 «Прибрати». The code is NOT cleared here — the total must
   *                 not change behind the shopper's back.
   */
  const submitOrder = async (
    values: CheckoutFormValues,
  ): Promise<SubmitOrderOutcome> => {
    const dto: CreateOrderDto = {
      ...toDeliveryPayload(values, deliveryOptions),
      notes: values.notes || undefined,
      // TASK-650. Always sent, ON_DELIVERY included: without it the server
      // stores its default ON_DELIVERY for a card order too, so the order never
      // gets `reservationExpiresAt` and its stock is never released if unpaid.
      paymentMethod: toOrderPaymentMethod(values.paymentMethod),
      discountCode: appliedDiscount?.code || undefined,
      // TASK-338. Sent only for guests: the backend ignores a contact block from
      // an authenticated caller, whose account is the source of truth. Name and
      // phone are reused from the delivery fields rather than asked for twice —
      // they are the same two facts, and the recipient is the person we call.
      // TASK-2010: `createAccount` must be a JSON boolean — the DTO refuses
      // anything else — so it is always sent for a guest, `false` included.
      ...(isGuest
        ? {
            contact: {
              email: (values.email ?? "").trim(),
              phone: values.phone,
              name: checkoutContactName(values),
              createAccount: values.createAccount === true,
            },
          }
        : {}),
    };
    const askedForAccount = isGuest && values.createAccount === true;

    // `mutation.isError` drives the message; this only decides where it shows.
    let order: CreatedOrderEntity | undefined;
    try {
      order = (await mutation.mutateAsync({ data: dto }))?.data;
    } catch (error) {
      // A refusal over the delivery (`DELIVERY_*`, TASK-643) usually means the
      // shop changed its offer after this page loaded — a method or a pickup
      // point switched off. Refetch the offer, so the picker the shopper
      // returns to no longer proposes what was just refused.
      if (apiErrorCode(error)?.startsWith("DELIVERY_")) {
        void queryClient.invalidateQueries({
          queryKey: getGetDeliveryMethodsQueryKey(),
        });
      }
      const code = apiErrorCode(error);
      if (isCartGoneRefusal(apiErrorStatus(error), code)) return "failed";
      if (apiErrorStatus(error) === 409 && code === ACCOUNT_EXISTS) {
        return "account-exists";
      }
      if (code && code in ACCOUNT_REQUIRED_MESSAGES) return "account-required";
      if (isPromoRefusal(code)) return "promo-refused";
      // TASK-2442: the cart is no longer what the shopper is ordering — refetch
      // it so the summary and /cart show the line as it is now. Refused, not
      // failed: retrying unchanged cannot succeed, the 409 race included.
      if (isLineRefusal(apiErrorStatus(error), code)) {
        void queryClient.invalidateQueries({ queryKey: getGetCartQueryKey() });
        return "refused";
      }
      if (apiErrorStatus(error) !== 400) return "failed";

      // A DTO failure names its fields (forms Rule 6b): put each under its
      // input; only what no step-1 field covers is left for the banner.
      const { mapped, unmapped } = setError
        ? applyServerFieldErrors(
            error,
            setError,
            checkoutServerFieldMap(values, deliveryOptions),
          )
        : { mapped: [], unmapped: [] };
      refusedFields.current = mapped as (keyof CheckoutFormValues)[];
      setFieldsCoverRefusal(mapped.length > 0 && unmapped.length === 0);
      return mapped.length > 0 ? "invalid" : "refused";
    }
    if (!order) return "failed";

    setIsOrderSubmitted(true);
    clearAppliedDiscount();
    void queryClient.invalidateQueries({ queryKey: getGetCartQueryKey() });

    // TASK-2010: the account created with this order is signed in. Store the
    // token BEFORE anything else calls the API — the payment handoff below is
    // behind JwtAuthGuard and must go out with it.
    const sessionToken = askedForAccount
      ? order.session?.accessToken
      : undefined;
    if (sessionToken) {
      setTokens(sessionToken);
      void queryClient.invalidateQueries({
        queryKey: getGetWishlistQueryKey(),
      });
    }
    // From here on the shopper is a guest only if no session came back.
    const asGuest = isGuest && !sessionToken;
    if (askedForAccount && !sessionToken) setAccountPending(true);

    if (requiresPaymentHandoff(values.paymentMethod)) {
      // An account without a session cannot open a payment attempt (401) —
      // say so instead of asking the server to refuse.
      const failure =
        askedForAccount && !sessionToken
          ? "account"
          : await startPayment({ orderId: order.id });
      // On success the browser is already leaving for the provider's page, so
      // anything after this line only runs when the handoff did NOT happen.
      if (!failure) return "placed";

      setHandoffMessage(checkoutHandoffMessage(failure));
      if (!asGuest) {
        // TASK-2082: the message above dies with this page — the flag carries
        // the reason to the confirmation page's payment panel.
        router.push(
          `/orders/${order.id}/confirmation?${PAYMENT_RESULT_PARAM}=${PAYMENT_HANDOFF_FAILED}`,
        );
        return "placed";
      }
      setGuestAccessToken(order.guestAccessToken ?? null);
      setPlacedOrder(order);
      return "placed";
    }

    if (askedForAccount && !sessionToken) {
      // The order is the account's, so there is no guest page to go to: the
      // in-place panel says the order is in and the letter finishes the rest.
      setGuestAccessToken(order.guestAccessToken ?? null);
      setPlacedOrder(order);
      return "placed";
    }

    if (asGuest) {
      // TASK-1999: with its token the guest has a full order page of their own
      // — the one the e-mail links to — so send them there. `replace`: «Назад»
      // must not reopen a checkout whose cart the order has just emptied.
      if (order.guestAccessToken) {
        router.replace(
          `/orders/guest/${encodeURIComponent(order.guestAccessToken)}?${GUEST_ORDER_PLACED_PARAM}=1`,
        );
        return "placed";
      }
      setGuestAccessToken(null);
      setPlacedOrder(order);
      return "placed";
    }

    router.push(`/orders/${order.id}/confirmation`);
    return "placed";
  };

  // What a 400 from `createOrder` says on the page (TASK-1984, forms Rule 6b–c):
  //   - a delivery refusal (`DELIVERY_*`) — the server's own sentence, written
  //     in Ukrainian for the shopper (`order.errors.ts`);
  //   - a line refusal (TASK-2442: 400 or 409 PRODUCT_UNAVAILABLE /
  //     INSUFFICIENT_STOCK) — likewise the server's sentence, which names the
  //     products and says what to do with the cart;
  //   - a DTO failure whose every field landed under its input — nothing more;
  //   - anything else — `dict.checkout.error400`. The server's other 400
  //     sentences (the ValidationPipe's list) are English and are never shown
  //     verbatim.
  //
  // TASK-2010: the account rules have their own Ukrainian sentences, and
  // ACCOUNT_EXISTS has none at all — checkout answers it with the sign-in
  // block at the e-mail, not with an alert above the form.
  // TASK-2521: 409 CART_ALREADY_ORDERED / 400 CART_EMPTY ask the shopper to
  // check their orders or the cart — likely placed already, maybe changed.
  // The cart is NOT refetched here: it is empty now, and CheckoutView's
  // empty-cart guard would replace the page with /cart, taking this sentence.
  const status = apiErrorStatus(mutation.error);
  const errorCode = apiErrorCode(mutation.error);
  const accountExists = status === 409 && errorCode === ACCOUNT_EXISTS;
  const errorMessage = accountExists
    ? null
    : isCartGoneRefusal(status, errorCode)
      ? dict.checkout.errorCartAlreadyOrdered
      : errorCode && errorCode in ACCOUNT_REQUIRED_MESSAGES
        ? ACCOUNT_REQUIRED_MESSAGES[errorCode]
        : isPromoRefusal(errorCode)
          ? promoRefusalMessage(errorCode)
          : isLineRefusal(status, errorCode)
            ? (apiErrorMessage(mutation.error) ?? dict.checkout.error400)
            : status === 400
              ? isDeliveryRefusal(errorCode)
                ? (apiErrorMessage(mutation.error) ?? dict.checkout.error400)
                : fieldsCoverRefusal
                  ? null
                  : dict.checkout.error400
              : mutation.isError
                ? dict.common.genericError
                : null;

  /** Forget a shown refusal — the shopper has moved on to try again. */
  const clearError = () => {
    mutation.reset();
    setFieldsCoverRefusal(false);
  };

  /**
   * The first step-1 field the last 400 landed on (in the server's order), for
   * the caller's focus after an `invalid` outcome. Event-time only.
   */
  const firstRefusedField = (): keyof CheckoutFormValues | undefined =>
    refusedFields.current[0];

  return {
    submitOrder,
    firstRefusedField,
    // The submit button stays busy across BOTH calls: an order that is on its way
    // to the provider must not look finished, and must not be submittable twice.
    isPending: mutation.isPending || isStarting,
    isError: mutation.isError,
    errorMessage,
    clearError,
    isOrderSubmitted,
    placedOrder,
    /** The guest's order access token from the create call; `null` otherwise. */
    guestAccessToken,
    handoffMessage,
    /**
     * TASK-2010: the account was created with the order but not signed in —
     * the panel tells the shopper to finish it from the «Задайте пароль» letter.
     */
    accountPending,
  };
}
