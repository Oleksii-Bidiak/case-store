import { OrderRefusalReason } from "@/shared/api";
import { dict } from "@/shared/config";

/**
 * Why a shipped parcel never reached the buyer (TASK-2050), in the order the
 * «Відмова / не забрав» dialog offers the two.
 */
export const ORDER_REFUSAL_REASONS: readonly OrderRefusalReason[] = [
  OrderRefusalReason.REFUSED_AT_PICKUP,
  OrderRefusalReason.NOT_PICKED_UP,
];

/**
 * The reason as the operator reads it — one wording for the dialog that sets
 * it and the order card that shows it. Falls back to the raw value, so a
 * reason the API adds later degrades instead of disappearing.
 */
export function orderRefusalReasonLabel(reason: string): string {
  const labels: Record<string, string> = dict.orders.parcelRefusalReasonLabels;
  return labels[reason] ?? reason;
}
