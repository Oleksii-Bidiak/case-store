"use client";

import { useId } from "react";
import Link from "next/link";
import {
  ReturnDecision,
  ReturnEntityStatus,
  type ReturnEntity,
} from "@/entities/return";
import { formatOrderNumber } from "@/entities/order";
import { PERM } from "@/entities/permission";
import { useAuth } from "@/entities/session";
import { Button } from "@/shared/ui";
import { dict } from "@/shared/config";

const d = dict.returns;

/** The statuses the API creates a replacement order on. */
const REPLACEABLE_STATUSES: readonly string[] = [
  ReturnEntityStatus.APPROVED,
  ReturnEntityStatus.RECEIVED,
];

/**
 * «Заміна» on a return decided as REPLACEMENT (TASK-2049, «Заміна із
 * заліком»): the replacement order once there is one, or — while the return is
 * approved or received and the session may create orders — the way to create
 * it. The order is made on `/orders/new?replacementOf=<returnId>`, prefilled
 * with the returned lines and paid with the return's credit.
 *
 * Nothing at all under any other decision.
 */
export function ReturnReplacementPanel({ rma }: { rma: ReturnEntity }) {
  const { can, arePermissionsLoading } = useAuth();
  const headingId = useId();

  if (rma.decision !== ReturnDecision.REPLACEMENT) return null;

  const canCreate =
    !arePermissionsLoading &&
    can(PERM.ordersWrite) &&
    REPLACEABLE_STATUSES.includes(rma.status);

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-lg border bg-card p-4 shadow-card"
    >
      <h3 id={headingId} className="text-sm font-semibold text-foreground">
        {d.replacementHeading}
      </h3>
      {rma.replacementOrderId ? (
        <p className="text-sm text-foreground">
          {d.replacementOrderLabel}{" "}
          <Link
            href={`/orders/${rma.replacementOrderId}`}
            title={rma.replacementOrderId}
            className="rounded-xs font-mono font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {formatOrderNumber(
              rma.replacementOrderNumber ?? rma.replacementOrderId,
            )}
          </Link>
        </p>
      ) : canCreate ? (
        <>
          <p className="text-sm text-muted-foreground">
            {d.replacementCreateHint}
          </p>
          <Button asChild className="self-start">
            <Link href={`/orders/new?replacementOf=${rma.id}`}>
              {d.replacementCreate}
            </Link>
          </Button>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{d.replacementNone}</p>
      )}
    </section>
  );
}
