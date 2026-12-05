import { cn } from "@/shared/lib/utils";
import { formatShortId } from "@/shared/lib/short-id";

export interface ShortIdProps {
  /** The record's full id (UUID). */
  id: string;
  className?: string;
}

/**
 * «#7C1E9A42» in mono 13 px, the full id in the `title` (TASK-1038). Mono so
 * the eight characters line up down a column and «0»/«O» stay distinct. For a
 * record with no number of its own — a return; an order uses `OrderNumber`.
 */
export function ShortId({ id, className }: ShortIdProps) {
  return (
    <span
      title={id}
      className={cn(
        "font-mono text-pill font-medium tracking-wide tabular-nums",
        className,
      )}
    >
      {formatShortId(id)}
    </span>
  );
}
