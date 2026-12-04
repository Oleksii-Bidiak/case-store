"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  Ban,
  Check,
  CircleDollarSign,
  Clock,
  Loader2,
  Undo2,
  X,
} from "lucide-react";
import {
  isUnpaidOnlineOrder,
  orderNpAtBranch,
  reservationMinutesLeft,
  type OrderEntity,
  type OrderEntityStatus,
} from "@/entities/order";
import { dict } from "@/shared/config";
import { formatMoney, formatTime } from "@/shared/lib";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui";
import { useDeliveryOptions } from "../model/use-delivery-options";
import {
  retryHandoffMessage,
  useOrderPayment,
} from "../model/use-order-payment";
import {
  payOnDeliveryMessage,
  usePayOnDelivery,
} from "../model/use-pay-on-delivery";

/**
 * Order statuses past which no further payment can be started (TASK-407).
 *
 * Not a judgement about the money — `paymentStatus` keeps that job — but about
 * the ORDER: a cancelled, refunded or already-delivered order has nothing left
 * to pay for, and `POST /api/payments/orders/:id/checkout` answers 409 for every
 * one of them. Offering «Спробувати ще раз» there sent the shopper to a button
 * that could only ever fail.
 */
const CLOSED_ORDER_STATUSES = [
  "CANCELLED",
  "REFUNDED",
  "DELIVERED",
] as const satisfies readonly OrderEntityStatus[];

function isClosedOrder(status: OrderEntityStatus): boolean {
  return (CLOSED_ORDER_STATUSES as readonly string[]).includes(status);
}

/** The methods with a card or bank page behind them — the ones to pay online. */
const ONLINE_METHODS: readonly string[] = ["ONLINE", "INSTALLMENTS"];

/** What the panel reads of an order — every page has the whole `OrderEntity`. */
export type PaymentPanelOrder = Pick<
  OrderEntity,
  | "id"
  | "status"
  | "paymentStatus"
  | "paymentMethod"
  | "deliveryMethod"
  | "total"
  | "paidKop"
  | "balanceKop"
  | "reservationExpiresAt"
  | "shippingCost"
  | "shippingAddress"
>;

/** Why an unpaid order is unpaid — the title of the panel (TASK-2082). */
type UnpaidReason = "handoff" | "failed" | "awaiting";

type PanelState =
  | { kind: "none" | "paid" | "partial" | "refunded" }
  | { kind: "closed"; cancelled: boolean }
  | { kind: "confirming" | "slow" }
  /** Payable now. `minutes` is `null` when the order runs no deadline. */
  | { kind: "unpaid"; reason: UnpaidReason; minutes: number | null }
  /** The deadline passed; the server cancels the order within a minute. */
  | { kind: "lapsed"; reason: UnpaidReason };

interface PanelInput {
  order: PaymentPanelOrder;
  now: number;
  hasRecentAttempt: boolean;
  isAwaitingCallback?: boolean;
  handoffFailed?: boolean;
}

/**
 * Which face the panel shows. Pure, so a page can ask the same question
 * ({@link paymentPanelOffersPay}) without rendering it.
 */
function resolvePanelState({
  order,
  now,
  hasRecentAttempt,
  isAwaitingCallback = false,
  handoffFailed = false,
}: PanelInput): PanelState {
  const { paymentStatus, status } = order;

  if (paymentStatus === "PAID") return { kind: "paid" };
  // R2: part of the money is in, the rest is paid outside LiqPay (on delivery
  // or by transfer). No retry, no «Оплатити» — the API refuses an attempt here.
  if (paymentStatus === "PARTIALLY_PAID") return { kind: "partial" };
  if (paymentStatus === "REFUNDED") return { kind: "refunded" };

  // The order is closed: whatever the payment status says, there is no second
  // attempt to offer. Checked BEFORE the payable branches below, which is the
  // whole point — each of them used to render its own button here.
  if (isClosedOrder(status)) {
    const cancelled = status !== "DELIVERED";
    // Say nothing to the cash-on-delivery shopper whose delivered order was
    // never going to be paid online.
    if (!cancelled && paymentStatus !== "FAILED") return { kind: "none" };
    return { kind: "closed", cancelled };
  }

  // Cash on delivery (also an order switched to it — TASK-2083 leaves a refused
  // card's FAILED behind) or a bank transfer: nothing to pay online.
  if (!ONLINE_METHODS.includes(order.paymentMethod)) return { kind: "none" };
  if (paymentStatus !== "PENDING" && paymentStatus !== "FAILED") {
    return { kind: "none" };
  }

  // This browser went off to pay and the wait window is still open: say we are
  // confirming. A refused card is an answer already, so it skips this.
  const wentToPay = paymentStatus === "PENDING" && hasRecentAttempt;
  if (wentToPay && isAwaitingCallback) return { kind: "confirming" };

  const reason: UnpaidReason = handoffFailed
    ? "handoff"
    : paymentStatus === "FAILED"
      ? "failed"
      : "awaiting";

  // The countdown: a deadline on an order nobody has moved past PENDING
  // (`isUnpaidOnlineOrder`, the history's rule). A payment left unfinished at
  // the bank lands here too once the wait is over — the full unpaid face, and
  // nothing to press past the deadline (TASK-2083).
  if (isUnpaidOnlineOrder(order) && order.reservationExpiresAt) {
    const minutes = reservationMinutesLeft(order.reservationExpiresAt, now);
    return minutes > 0
      ? { kind: "unpaid", reason, minutes }
      : { kind: "lapsed", reason };
  }

  // No deadline to count (auto-cancel off, the reservation released, or an
  // order an operator confirmed): a refused card or a broken handoff still
  // gets its «Оплатити»; a late confirmation gets its outline retry; a quiet
  // PENDING stays quiet, as it always has.
  if (reason !== "awaiting") return { kind: "unpaid", reason, minutes: null };
  return { kind: wentToPay ? "slow" : "none" };
}

/**
 * Whether the panel holds the page's one PRIMARY action — «Оплатити X ₴» on an
 * order still to be paid. The confirmation page reads the same answer to demote
 * its own «Продовжити покупки» to outline, so the screen keeps one primary
 * (design-system §1, TASK-865). The slow-PENDING retry is an outline button and
 * does not count.
 */
export function paymentPanelOffersPay(input: PanelInput): boolean {
  return resolvePanelState(input).kind === "unpaid";
}

interface OrderPaymentPanelProps {
  /** The server's word on the order — the ONLY thing this panel asserts from. */
  order: PaymentPanelOrder;
  /**
   * The guest door (TASK-2033): the e-mailed link token. Present → «Оплатити»
   * and «Оплачу при отриманні» go to the token endpoints, no session needed.
   */
  guestToken?: string;
  /** The page's clock (`useNow`), so the countdown ticks with the page. */
  now: number;
  /**
   * Whether this browser recently handed itself off to the provider for this
   * order. Local, forgeable, and used for nothing but choosing wording — see
   * `features/checkout/lib/payment-attempt.ts`.
   */
  hasRecentAttempt: boolean;
  /** True while we are still refetching in the hope the callback lands. */
  isAwaitingCallback: boolean;
  /**
   * Checkout could not hand the browser to the bank (`?payment=handoff-failed`
   * on the confirmation page) — the title says so instead of a bare countdown.
   */
  handoffFailed?: boolean;
  /**
   * The order is cash on delivery now and the panel is about to go: the page
   * moves focus somewhere that stays (its h1), so it is not lost with the button.
   */
  onSwitched?: () => void;
}

type Tone = "positive" | "neutral" | "warning" | "negative";

const FRAME: Record<Tone, string> = {
  positive: "border-border bg-card",
  neutral: "border-border bg-card",
  warning: "border-warning/55 bg-warning/10",
  negative: "border-destructive/40 bg-destructive/5",
};

const ICON: Record<Tone, string> = {
  positive: "text-success",
  neutral: "text-muted-foreground",
  // Foreground, not warning: amber on its own tint is under 3:1.
  warning: "text-foreground",
  negative: "text-destructive",
};

/** Foreground on the warning tint: muted-foreground there is under 4.5:1. */
const textOn = (tone: Tone) =>
  tone === "warning" ? "text-foreground" : "text-muted-foreground";

/** AccountOrders.dc.html `.ao-btn`: 44px, the CTA radius. */
const ACTION_CLASS = "h-11 self-start rounded-cta px-4.5 font-semibold";

/** The unpaid panel's buttons: full width in their column (stacked at 390). */
const UNPAID_ACTION_CLASS = "h-11 w-full rounded-cta px-4.5 font-semibold";

/**
 * OrderPaymentPanel — what the shopper is told about the money (TASK-330-B), on
 * every order page: the checkout confirmation, the account order detail
 * (TASK-217) and the guest order page (TASK-2033).
 *
 * ── The rule this component exists to enforce ─────────────────────────────────
 * The shopper arrives at the confirmation page from the provider's `result_url`.
 * That redirect is **unauthenticated and trivially forgeable** — anyone can type
 * the URL — and it is not what moves money. Money moves on a signed
 * server-to-server callback that may arrive seconds later, or on the
 * reconciliation cron if it never arrives at all (docs/payments-liqpay.md
 * §3–§4, rule 1).
 *
 * So this panel never reasons from "the shopper came back". It renders the
 * order's `paymentStatus` — the server's answer — and nothing else decides
 * whether the word "оплачено" appears. `hasRecentAttempt` may soften a PENDING
 * into "we are confirming your payment", a choice of sentence, not a claim.
 *
 * ── The unpaid order (TASK-2082, owner decision B-13) ─────────────────────────
 * One panel for a card or instalment order still to be paid, wherever the order
 * is shown: the reason as the title («Не вдалося перейти до оплати», «Оплата не
 * пройшла», otherwise «Очікує оплати · N хв»), until when the goods are held,
 * the one primary «Оплатити X ₴» — X is the order total and only it (TASK-2054:
 * the Nova Poshta tariff is paid at the branch, the note under the button says
 * so) — and, where the shop's delivery × payment matrix allows it, an outline
 * «Оплачу при отриманні» (TASK-2083). At the deadline both buttons go: the
 * server cancels the order within a minute, and the page polls for that.
 *
 * Each «Оплатити» opens a **new** `Payment` with a new id: the provider refuses
 * a second payment under an identifier it has already seen.
 *
 * ── Look (TASK-217, AccountOrders.dc.html `.ao-panel`) ─────────────────────────
 * A bordered card with no shadow — a message, not a block of content: neutral on
 * `card`, an unpaid order on a warning tint, a declined payment on a destructive
 * one. Deliberately not a live region: the awaiting title is a countdown, and a
 * region that re-announced «Очікує оплати · 22 хв» every minute would be noise.
 * Failures speak through their own `role="alert"` line, the switch through a
 * toast.
 */
export function OrderPaymentPanel({
  order,
  guestToken,
  now,
  hasRecentAttempt,
  isAwaitingCallback,
  handoffFailed = false,
  onSwitched,
}: OrderPaymentPanelProps) {
  const door = { orderId: order.id, guestToken };
  const { startPayment, isStarting } = useOrderPayment();
  const { switchToPayOnDelivery, isSwitching } = usePayOnDelivery(door);
  const { options, isLoading: optionsLoading } = useDeliveryOptions();
  const [message, setMessage] = useState<string | null>(null);

  const copy = dict.order.payment;
  const state = resolvePanelState({
    order,
    now,
    hasRecentAttempt,
    isAwaitingCallback,
    handoffFailed,
  });

  const pay = async () => {
    setMessage(null);
    const reason = await startPayment(door);
    // On success the browser is already leaving for the provider's page.
    if (reason) setMessage(retryHandoffMessage(reason));
  };

  const switchMethod = async () => {
    setMessage(null);
    const reason = await switchToPayOnDelivery();
    if (reason) {
      setMessage(payOnDeliveryMessage(reason));
      return;
    }
    toast.success(copy.payOnDeliveryDone);
    onSwitched?.();
  };

  const alert = message && (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  );

  const retry = (label: string) => (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="outline"
        onClick={() => void pay()}
        loading={isStarting}
        className={ACTION_CLASS}
      >
        {isStarting ? copy.retrying : label}
      </Button>
      {alert}
    </div>
  );

  const shell = (
    tone: Tone,
    icon: ReactNode,
    title: string,
    body: string | null,
    extra?: ReactNode,
  ) => (
    <section
      data-testid="order-payment-panel"
      data-tone={tone}
      className={cn(
        "flex flex-col gap-3 rounded-card border p-5 sm:p-6",
        FRAME[tone],
      )}
    >
      <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
        <span className={cn("inline-flex shrink-0", ICON[tone])}>{icon}</span>
        {title}
      </h2>
      {body && <p className={cn("text-sm", textOn(tone))}>{body}</p>}
      {extra}
    </section>
  );

  switch (state.kind) {
    case "none":
      return null;

    case "paid":
      return shell(
        "positive",
        <Check className="size-5" strokeWidth={2.5} aria-hidden />,
        copy.paidTitle,
        copy.paidBody,
      );

    case "partial": {
      // TASK-2544: what is left is the server's balance, as the admin shows it —
      // none on a cancelled order (nothing is owed there) or when nothing is due.
      const paid = formatMoney((order.paidKop / 100).toFixed(2));
      const total = formatMoney(order.total);
      const body =
        order.status !== "CANCELLED" && order.balanceKop > 0
          ? copy.partiallyPaidBody(
              paid,
              total,
              formatMoney((order.balanceKop / 100).toFixed(2)),
            )
          : copy.partiallyPaidBodyNoRest(paid, total);
      return shell(
        "neutral",
        <CircleDollarSign className="size-5" aria-hidden />,
        copy.partiallyPaidTitle,
        body,
      );
    }

    case "refunded":
      return shell(
        "neutral",
        <Undo2 className="size-5" aria-hidden />,
        copy.refundedTitle,
        copy.refundedBody,
      );

    case "closed":
      return shell(
        "neutral",
        <Ban className="size-5" aria-hidden />,
        state.cancelled ? copy.orderCancelledTitle : copy.orderClosedTitle,
        state.cancelled ? copy.orderCancelledBody : copy.orderClosedBody,
      );

    case "confirming":
      return shell(
        "neutral",
        <Loader2
          className="size-5 animate-spin motion-reduce:animate-none"
          aria-hidden
        />,
        copy.pendingTitle,
        copy.pendingBody,
        <p className="text-xs text-muted-foreground">{copy.pendingNote}</p>,
      );

    case "slow":
      return shell(
        "neutral",
        <Clock className="size-5" aria-hidden />,
        copy.slowTitle,
        copy.slowBody,
        retry(copy.retry),
      );

    case "lapsed":
      return shell(
        state.reason === "failed" ? "negative" : "neutral",
        <Clock className="size-5" aria-hidden />,
        state.reason === "failed" ? copy.failedTitle : copy.deadlinePassed,
        state.reason === "failed" ? copy.deadlinePassed : null,
      );

    case "unpaid": {
      const tone: Tone = state.reason === "failed" ? "negative" : "warning";
      const title =
        state.reason === "handoff"
          ? copy.handoffFailedTitle
          : state.reason === "failed"
            ? copy.failedTitle
            : dict.orderHistory.awaitingPayment(state.minutes ?? 0);
      // With a deadline: until when the goods are held. Without one, a refused
      // card keeps its old explanation; a broken handoff needs no second line.
      const body =
        state.minutes !== null && order.reservationExpiresAt
          ? copy.awaitingBody(formatTime(order.reservationExpiresAt))
          : state.reason === "failed"
            ? copy.failedBody
            : null;

      // The same note as under «Разом»: the NP tariff is the branch's to take.
      const npAtBranch = orderNpAtBranch(order);
      const npNote =
        npAtBranch &&
        dict.order.deliveryBlock.npAtBranch.note(
          npAtBranch.paymentMethod,
          formatMoney(order.total),
          npAtBranch.estimate ? formatMoney(npAtBranch.estimate) : null,
        );

      // The server refuses the switch without a running deadline, and the
      // shop's matrix decides whether this delivery takes cash at all.
      const onDeliveryNote =
        dict.checkout.delivery.onDeliveryNote[order.deliveryMethod];
      const canSwitch =
        state.minutes !== null &&
        !optionsLoading &&
        (options.paymentMatrix[order.deliveryMethod] ?? []).includes(
          "ON_DELIVERY",
        );

      const caption = cn("text-xs", textOn(tone));

      return shell(
        tone,
        state.reason === "failed" ? (
          <X className="size-5" strokeWidth={2.5} aria-hidden />
        ) : (
          <Clock className="size-5" aria-hidden />
        ),
        title,
        body,
        <>
          <div
            className={cn(
              "grid gap-3",
              canSwitch ? "sm:grid-cols-2" : "sm:max-w-sm",
            )}
          >
            <div className="flex flex-col gap-1.5">
              <Button
                type="button"
                onClick={() => void pay()}
                loading={isStarting}
                disabled={isSwitching}
                className={UNPAID_ACTION_CLASS}
              >
                {isStarting
                  ? copy.retrying
                  : dict.orderHistory.pay(formatMoney(order.total))}
              </Button>
              {npNote && <p className={caption}>{npNote}</p>}
            </div>
            {canSwitch && (
              <div className="flex flex-col gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void switchMethod()}
                  loading={isSwitching}
                  disabled={isStarting}
                  className={UNPAID_ACTION_CLASS}
                >
                  {isSwitching ? copy.payOnDeliveryPending : copy.payOnDelivery}
                </Button>
                <p className={caption}>{onDeliveryNote}</p>
              </div>
            )}
          </div>
          {alert}
        </>,
      );
    }
  }
}
