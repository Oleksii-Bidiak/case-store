import type { Ref } from "react";
import {
  OrderStatusBadge,
  type OrderEntityStatus,
  type OrderEntityPaymentStatus,
  formatOrderNumber,
} from "@/entities/order";
import { dict, H1_CLASS } from "@/shared/config";
import { formatDate } from "@/shared/lib/format";

interface OrderConfirmationHeaderProps {
  /** The human order number (TASK-2051). */
  orderNumber: number;
  status: OrderEntityStatus;
  paymentStatus: OrderEntityPaymentStatus;
  /** Ledger totals — tell a refund from money moved to a replacement (TASK-2048). */
  money?: { refundedKop: number; offsetOutKop?: number };
  /** ISO timestamp */
  createdAt: string;
  /** A SHIPPED pickup order reads «Готово до видачі» (TASK-2052). */
  deliveryMethod?: string | null;
  /** The h1; «Дякуємо за ваше замовлення!» unless a host says otherwise. */
  heading?: string;
  /**
   * Where focus lands when a block under the header goes away under it — the
   * payment panel after «Оплачу при отриманні» (TASK-2083).
   */
  headingRef?: Ref<HTMLHeadingElement>;
}

/**
 * OrderConfirmationHeader — top block of the confirmation page. Shows the
 * thank-you heading, the human order number («#10045», TASK-2051),
 * the placed date, and colour-coded order + payment status badges.
 * Pure presentational; all data arrives via props.
 */
export function OrderConfirmationHeader({
  orderNumber,
  status,
  paymentStatus,
  money,
  createdAt,
  deliveryMethod,
  heading = dict.order.thankYou,
  headingRef,
}: OrderConfirmationHeaderProps) {
  return (
    <header className="flex flex-col gap-3">
      {/* Focusable from script only (`tabIndex={-1}`), never by Tab. */}
      <h1
        ref={headingRef}
        tabIndex={-1}
        className={`${H1_CLASS} text-foreground outline-none`}
      >
        {heading}
      </h1>

      <dl className="flex flex-col gap-1 text-sm">
        <div className="flex gap-2">
          <dt className="text-muted-foreground">{dict.order.orderNumber}</dt>
          <dd className="font-medium text-foreground">
            {formatOrderNumber(orderNumber)}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-muted-foreground">{dict.order.placedOn}</dt>
          <dd className="text-foreground">{formatDate(createdAt)}</dd>
        </div>
      </dl>

      {/* The `<dt>`s name the two badges for a screen reader; the badges
          themselves carry no aria-label (TASK-868). */}
      <dl className="flex flex-wrap items-center gap-2">
        <dt className="sr-only">{dict.order.orderStatusSr}</dt>
        <dd>
          <OrderStatusBadge status={status}>
            {dict.order.orderStatusLabelFor(status, deliveryMethod)}
          </OrderStatusBadge>
        </dd>
        <dt className="sr-only">{dict.order.paymentStatusSr}</dt>
        <dd>
          <OrderStatusBadge status={paymentStatus}>
            {dict.order.paymentLabel(paymentStatus, money)}
          </OrderStatusBadge>
        </dd>
      </dl>
    </header>
  );
}
