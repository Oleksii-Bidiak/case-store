"use client";

import Link from "next/link";
import { useAdminReturnControllerGetReplacementDraft } from "@/entities/return";
import { OrderCreateForm } from "@/features/order-create";
import { dict } from "@/shared/config";
import { apiErrorCode, apiErrorStatus } from "@/shared/lib";

const t = dict.orderCreate;

/** Why the draft was refused, when the API said so with a code (409). */
function refusalOf(error: unknown): string {
  if (apiErrorStatus(error) === 409) {
    switch (apiErrorCode(error)) {
      case "RETURN_REPLACEMENT_EXISTS":
        return t.replacementExists;
      case "RETURN_NOT_REPLACEABLE":
        return t.replacementNotReplaceable;
    }
  }
  return t.replacementLoadFailed;
}

/**
 * «Заміна із заліком» (TASK-2049): the create form started from a return —
 * rendered once its prefill (`GET /admin/returns/:id/replacement-draft`) has
 * arrived, like a copy. A return that cannot be replaced (already has a
 * replacement, or is no longer an approved / received «Заміна») says so and
 * leads back to the return.
 */
export function OrderReplacementForm({
  replacementOf,
}: {
  replacementOf: string;
}) {
  const { data, isLoading, isError, error } =
    useAdminReturnControllerGetReplacementDraft(replacementOf, {
      // A refusal is an answer, not an outage: asking again changes nothing.
      query: { retry: false },
    });

  if (isLoading) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t.replacementLoading}
      </p>
    );
  }
  if (isError || !data?.data) {
    return (
      <div className="flex flex-col items-start gap-2 text-sm">
        <p role="alert" className="text-destructive">
          {refusalOf(error)}
        </p>
        <Link
          href={`/returns/${replacementOf}`}
          className="rounded-xs text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {t.replacementBackToReturn}
        </Link>
      </div>
    );
  }
  return <OrderCreateForm copyDraft={data.data} />;
}
