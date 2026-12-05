import { cn } from "@/shared/lib/utils";
import { orderLabel } from "../lib/format-order-number";

export interface OrderNumberProps {
  /** The human order number (TASK-2051); without it the short id is shown. */
  number?: number | string | null;
  /** The order's full id (UUID). */
  id: string;
  className?: string;
}

/**
 * «#10045» in mono 13 px, the full id in the `title` (TASK-1038, TASK-2051).
 * Mono so the digits line up down a column.
 */
export function OrderNumber({ number, id, className }: OrderNumberProps) {
  return (
    <span
      title={id}
      className={cn(
        "font-mono text-pill font-medium tracking-wide tabular-nums",
        className,
      )}
    >
      {orderLabel(number, id)}
    </span>
  );
}
