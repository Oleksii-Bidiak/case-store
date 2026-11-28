"use client";

import { useMemo } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  getAdminOrderControllerFindAllQueryKey,
  fetchFreshOrder,
  getAdminOrderControllerFindByIdQueryKey,
  getAdminOrderControllerGetAllowedTransitionsQueryKey,
  useAdminOrderControllerUpdateDetails,
  type OrderEntity,
} from "@/entities/order";
import {
  ORDER_STALE_REVIEW_LABELS,
  isStaleWriteConflict,
  orderConflictMessage,
  orderWriteErrorMessage,
  type ApiErrorLike,
} from "@/features/order-status-update";
import { PERM } from "@/entities/permission";
import { useAuth } from "@/entities/session";
import { Button, Input, Label, StaleDraftPanel, Textarea } from "@/shared/ui";
import { dict } from "@/shared/config";
import { apiErrorStatus } from "@/shared/lib";
import { applyServerFieldErrors } from "@/shared/lib/form-errors";
import { useUnsavedChangesGuard } from "@/shared/lib/unsaved-changes";
import { useEditLockToken } from "@/shared/lib/use-edit-lock-token";
import { useStaleDraftReview } from "@/shared/lib/use-stale-draft-review";
import {
  INTERNAL_NOTES_MAX_LENGTH,
  ORDER_DETAILS_FIELD_MAP,
  ORDER_DETAILS_FIELD_MESSAGES,
  TRACKING_NUMBER_MAX_LENGTH,
  createOrderDetailsSchema,
  isValidWaybill,
  npTrackingUrl,
  mapOrderToDetailsValues,
  orderDetailsValuesToDto,
  type OrderDetailsFormValues,
} from "../model/order-details-schema";

interface OrderDetailsFormProps {
  order: OrderEntity;
  /**
   * Draw the waybill field (default). The order card passes `false` for a
   * pickup or courier order with no waybill (TASK-648, ДН-1.13). The
   * value stays in the form either way, and an unchanged waybill is never sent.
   */
  showWaybill?: boolean;
}

/**
 * Waybill + internal notes editor for the order detail page (TASK-335 / 336).
 *
 * ── Why the waybill is typed in ─────────────────────────────────────────────
 * Creating one through the Nova Poshta API needs a counterparty registered in
 * the client's own NP account, which is outside what this project can set up —
 * so the number is copied out of the courier's interface. The hint says so, in
 * place of a "Create waybill" button that could not work.
 *
 * ── Why the two note fields are visibly different ───────────────────────────
 * `notes` is what the CUSTOMER typed and is shown back to them; `internalNotes`
 * is the shop talking about the customer. They are rendered as different things
 * — one read-only, one editable, each with a hint naming its audience — because
 * the failure mode of confusing them is a fraud remark arriving in a buyer's
 * inbox (TASK-336).
 *
 * Follows forms.md Rule 2a: `values` + `keepDirtyValues`, so a background
 * refetch refreshes untouched fields without discarding a half-typed waybill.
 *
 * ── The waybill is sent only when it changed (TASK-426) ─────────────────────
 * The API now demands exactly 14 digits. Orders created before that rule carry
 * values which are not — and this form used to PUT the waybill on every save, so
 * such an order answered 400 to a save of its internal notes: a field the
 * operator was editing, refused over a field they never touched. The mapper
 * omits an unchanged waybill, and the schema grandfathers it on screen.
 *
 * ── Without `orders:write` it is not a form (TASK-715) ────────────────────────
 * The PATCH answers 403 to anyone else, so inputs and «Зберегти» would only be a
 * way to lose typing. A read-only operator still needs the waybill to answer the
 * phone, so the two values are shown as text instead.
 *
 * Neither branch renders while the grant set is still loading: `can()` answers
 * false in that window for everyone, and choosing the text view on it flashed a
 * read-only card at every writer (the owner too) before swapping in the form.
 *
 * ── A colleague saved first (TASK-1972, AD-ORD-67) ──────────────────────────
 * The 409 opens `StaleDraftPanel`: the colleague's value next to the draft for
 * every field both of them changed. «Зберегти» stays off until the operator
 * takes the colleague's value or says they have looked — only then does the
 * lock token move (`useStaleDraftReview`). There is no «Оновити» any more: the
 * refetch it did is what the panel now shows.
 */
export function OrderDetailsForm({
  order,
  showWaybill = true,
}: OrderDetailsFormProps) {
  const { can, arePermissionsLoading } = useAuth();
  if (arePermissionsLoading) return null;
  if (!can(PERM.ordersWrite)) {
    return <OrderDetailsReadOnly order={order} showWaybill={showWaybill} />;
  }
  return <OrderDetailsEditor order={order} showWaybill={showWaybill} />;
}

/** The same two values, as text — for a session that may read but not write. */
function OrderDetailsReadOnly({
  order,
  showWaybill = true,
}: OrderDetailsFormProps) {
  const { trackingNumber, internalNotes } = mapOrderToDetailsValues(order);
  const trackingUrl = isValidWaybill(trackingNumber)
    ? npTrackingUrl(trackingNumber)
    : null;
  return (
    <dl className="flex flex-col gap-3 text-sm">
      {showWaybill ? (
        <div className="flex flex-col gap-1">
          <dt className="font-medium text-foreground">
            {dict.orders.trackingNumber}
          </dt>
          <dd className="flex flex-col gap-1 text-muted-foreground">
            <span>{trackingNumber || dict.orders.detailsValueEmpty}</span>
            {trackingUrl ? (
              <a
                href={trackingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="self-start rounded-xs text-xs font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {dict.orders.trackOnNp}
              </a>
            ) : null}
          </dd>
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        <dt className="font-medium text-foreground">
          {dict.orders.internalNotes}
        </dt>
        <dd className="flex flex-col gap-1">
          <span className="whitespace-pre-wrap text-muted-foreground">
            {internalNotes || dict.orders.detailsValueEmpty}
          </span>
          <span className="text-xs text-muted-foreground">
            {dict.orders.internalNotesHint}
          </span>
        </dd>
      </div>
    </dl>
  );
}

function OrderDetailsEditor({
  order,
  showWaybill = true,
}: OrderDetailsFormProps) {
  const queryClient = useQueryClient();
  const updateDetails = useAdminOrderControllerUpdateDetails();

  // What the order carries right now: the seed for the form AND the baseline the
  // mapper compares against, so an untouched waybill is not re-sent. Derived from
  // the prop on every render rather than held in state — there is nothing to fall
  // out of sync (docs/conventions/forms.md).
  const seeded = mapOrderToDetailsValues(order);

  // The waybill rule grandfathers the value the order already had, so a legacy
  // ТТН does not mark the whole form invalid and lock the notes away with it —
  // see `createOrderDetailsSchema`. Memoised only for a stable resolver identity;
  // RHF re-reads its options on every render, so a refetch that changes the
  // waybill still swaps the rule.
  const resolver = useMemo(
    () => zodResolver(createOrderDetailsSchema(seeded.trackingNumber)),
    [seeded.trackingNumber],
  );

  const form = useForm<OrderDetailsFormValues>({
    resolver,
    values: seeded,
    resetOptions: { keepDirtyValues: true },
  });

  // TASK-629: the card polls, so `order.updatedAt` moves while the operator
  // types. Send the version they started editing, or a colleague's save that
  // landed meanwhile is overwritten without a 409 — see `useEditLockToken`.
  // `dirtyFields`, not `isDirty`: a values-driven reset drops `isDirty` for a
  // render even though the typed text is kept, which would let go of the token.
  // `seeded` rides along as the base: the values of the version the token names,
  // which the stale-draft review compares the colleague's save against.
  const anyDirty = Object.keys(form.formState.dirtyFields).length > 0;
  const lock = useEditLockToken(anyDirty, order.updatedAt, seeded);
  // TASK-2538: leaving the order with an unsaved edit asks first.
  useUnsavedChangesGuard(anyDirty);

  const draft: OrderDetailsFormValues = {
    ...seeded,
    ...useWatch({ control: form.control }),
  };

  // TASK-1972: a 409 opens a review — the colleague's version next to the
  // draft — and the token moves only when the operator has looked at it.
  const review = useStaleDraftReview<OrderDetailsFormValues>({
    draft,
    // `resetField` with a default: the field holds the colleague's value AND is
    // pristine, so a later poll may refresh it and it is not re-sent as ours.
    apply: (field, value) => form.resetField(field, { defaultValue: value }),
    rebase: (version, fresh) => lock.rebase(version, fresh),
  });

  // A 409 conflict or a 403 «немає права» (TASK-622). A 400 — the waybill rule
  // included — is neither and yields null: the conflict check is gated on the
  // status now, so the old `isWaybillRejection` carve-out here is gone.
  // A stale refusal whose fresh version could not be fetched has its own line:
  // the remedy is «Зберегти» again, there is no «Оновити» to point at.
  const conflict = review.fetchFailed
    ? dict.orderStatus.staleReviewFetchFailed
    : orderWriteErrorMessage(updateDetails.error as ApiErrorLike);

  // К1/К3: the tracking link appears for a real waybill; the error says how
  // many digits there are now.
  const trackingValue = draft.trackingNumber;
  const trackingDigits = trackingValue.replace(/\D/g, "").length;
  const trackingUrl = isValidWaybill(trackingValue)
    ? npTrackingUrl(trackingValue)
    : null;

  const fieldLabels: Record<keyof OrderDetailsFormValues, string> = {
    trackingNumber: dict.orders.trackingNumber,
    internalNotes: dict.orders.internalNotes,
  };

  const onSubmit = (values: OrderDetailsFormValues) => {
    // A new attempt: drop a «could not fetch» line left by the previous one.
    review.close();
    updateDetails.mutate(
      {
        orderId: order.id,
        data: orderDetailsValuesToDto(values, seeded, lock.token),
      },
      {
        onSuccess: (response) => {
          // Re-seed from the server's answer and drop the dirty flags, so the
          // next background refetch is free to update these fields again.
          // `keepDirtyValues: false` overrides the form-level reset option:
          // with it, this reset would keep the dirty flags it means to drop
          // (and with them the held lock token — TASK-629).
          form.reset(mapOrderToDetailsValues(response.data), {
            keepDirtyValues: false,
          });
          lock.rebase(response.data.updatedAt);
          void queryClient.invalidateQueries({
            queryKey: getAdminOrderControllerFindByIdQueryKey(order.id),
          });
          // The write moved `updatedAt`, which IS the lock token the status
          // picker holds — refetch it or the operator's next status change is
          // refused as stale by their own edit.
          void queryClient.invalidateQueries({
            queryKey: getAdminOrderControllerGetAllowedTransitionsQueryKey(
              order.id,
            ),
          });
          void queryClient.invalidateQueries({
            queryKey: getAdminOrderControllerFindAllQueryKey(),
          });
          toast.success(dict.orders.detailsSaved);
        },
        onError: (error) => {
          // FIRST: the server refused a named field, which is neither a
          // conflict nor an unknowable failure. Its rule goes under the field
          // — and only there (TASK-1984 Rule 6c: one error, shown once). Only
          // a remainder `fieldErrors` does not place falls through to a toast.
          if (apiErrorStatus(error) === 400) {
            const { mapped, unmapped } = applyServerFieldErrors(
              error,
              form.setError,
              ORDER_DETAILS_FIELD_MAP,
              ORDER_DETAILS_FIELD_MESSAGES,
            );
            if (mapped.length > 0 && unmapped.length === 0) return;
          }

          const message = orderConflictMessage(error as ApiErrorLike);
          if (isStaleWriteConflict(error as ApiErrorLike)) {
            // TASK-1972: fetch the colleague's version and put it next to the
            // draft. The token is NOT rebased here — that used to happen before
            // the operator saw anything, and the next save overwrote the
            // colleague's change. The panel answers the refusal; if the version
            // cannot be fetched, one inline line says to save again — no toast
            // on top. `begin` ignores an answer that lands after unmount.
            const base = lock.base;
            updateDetails.reset();
            const pending = review.begin();
            void fetchFreshOrder(queryClient, order.id)
              .then((fresh) =>
                pending.open({
                  base,
                  draft: form.getValues(),
                  fresh: mapOrderToDetailsValues(fresh),
                  version: fresh.updatedAt,
                }),
              )
              .catch(() => pending.fail());
            return;
          }
          if (message) {
            toast.error(message);
            return;
          }
          toast.error(
            orderWriteErrorMessage(error as ApiErrorLike) ??
              dict.orders.detailsFailed,
          );
        },
      },
    );
  };

  return (
    <form
      onSubmit={form.handleSubmit(onSubmit)}
      className="flex flex-col gap-4"
      noValidate
    >
      {showWaybill ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="order-tracking-number">
            {dict.orders.trackingNumber}
          </Label>
          <Input
            id="order-tracking-number"
            inputMode="numeric"
            autoComplete="off"
            maxLength={TRACKING_NUMBER_MAX_LENGTH}
            placeholder={dict.orders.trackingNumberPlaceholder}
            aria-describedby={
              form.formState.errors.trackingNumber
                ? "order-tracking-number-hint order-tracking-number-error"
                : "order-tracking-number-hint"
            }
            aria-invalid={
              form.formState.errors.trackingNumber ? true : undefined
            }
            {...form.register("trackingNumber")}
          />
          <p
            id="order-tracking-number-hint"
            className="text-xs text-muted-foreground"
          >
            {dict.orders.trackingNumberHint}
          </p>
          {form.formState.errors.trackingNumber ? (
            <p
              id="order-tracking-number-error"
              role="alert"
              className="text-xs text-destructive"
            >
              {form.formState.errors.trackingNumber.message}
              {/* К3: say how far off it is — «Зараз 13.» — so a dropped digit
                is found without counting by hand. */}
              {trackingDigits > 0 ? (
                <span>
                  {" "}
                  {dict.orders.trackingNumberDigitsNow(trackingDigits)}
                </span>
              ) : null}
            </p>
          ) : trackingUrl ? (
            <a
              href={trackingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="self-start rounded-xs text-xs font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {dict.orders.trackOnNp}
            </a>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="order-internal-notes">
          {dict.orders.internalNotes}
        </Label>
        <Textarea
          id="order-internal-notes"
          rows={4}
          placeholder={dict.orders.internalNotesPlaceholder}
          maxLength={INTERNAL_NOTES_MAX_LENGTH}
          aria-describedby={
            form.formState.errors.internalNotes
              ? "order-internal-notes-hint order-internal-notes-error"
              : "order-internal-notes-hint"
          }
          aria-invalid={form.formState.errors.internalNotes ? true : undefined}
          {...form.register("internalNotes")}
        />
        <p
          id="order-internal-notes-hint"
          className="text-xs text-muted-foreground"
        >
          {dict.orders.internalNotesHint}
        </p>
        {form.formState.errors.internalNotes ? (
          <p
            id="order-internal-notes-error"
            role="alert"
            className="text-xs text-destructive"
          >
            {form.formState.errors.internalNotes.message}
          </p>
        ) : null}
      </div>

      {review.review ? (
        <StaleDraftPanel
          rows={review.diverging.map((name) => ({
            name,
            label: fieldLabels[name],
            theirs: review.review?.fresh[name] ?? "",
            mine: draft[name],
          }))}
          labels={ORDER_STALE_REVIEW_LABELS}
          onTakeTheirs={(name) =>
            review.takeTheirs(name as keyof OrderDetailsFormValues)
          }
          onAcknowledge={review.acknowledge}
        />
      ) : conflict ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        >
          {conflict}
        </p>
      ) : null}

      <div className="flex flex-col items-start gap-1.5">
        <Button
          type="submit"
          size="sm"
          disabled={
            updateDetails.isPending || !form.formState.isDirty || review.pending
          }
          aria-describedby={
            review.pending ? "order-details-save-hint" : undefined
          }
        >
          {dict.orders.detailsSave}
        </Button>
        {review.pending ? (
          <p
            id="order-details-save-hint"
            className="text-xs text-muted-foreground"
          >
            {dict.orderStatus.staleReviewSaveHint}
          </p>
        ) : null}
      </div>
    </form>
  );
}
