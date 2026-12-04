"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  getAdminOrderControllerFindAllQueryKey,
  fetchFreshOrder,
  getAdminOrderControllerFindByIdQueryKey,
  getAdminOrderControllerGetAllowedTransitionsQueryKey,
  getAdminOrderMoneyControllerGetQueryKey,
  isPreShipmentStatus,
  useAdminOrderControllerUpdateDetails,
  type OrderEntity,
} from "@/entities/order";
import {
  ORDER_CONFLICT_CODE,
  ORDER_PRICE_CHANGE_FORBIDDEN,
  ORDER_STALE_REVIEW_LABELS,
  isStaleWriteConflict,
  orderConflictMessage,
  orderWriteErrorMessage,
  type ApiErrorLike,
} from "@/features/order-status-update";
import {
  ADDRESS_LIMITS,
  NpCityField,
  NpWarehouseField,
  clearNpRefs,
  PickupPointPicker,
  useGetDeliveryMethods,
  type DeliveryMethod,
} from "@/entities/delivery";
import { PERM } from "@/entities/permission";
import { useAuth } from "@/entities/session";
import {
  Button,
  Input,
  Label,
  PillGroup,
  StaleDraftPanel,
  useConfirmDialog,
} from "@/shared/ui";
import { PhoneInput } from "@/shared/ui/phone-input";
import {
  apiErrorBalanceChange,
  apiErrorCode,
  apiErrorMessage,
  apiErrorStatus,
  formatKop,
} from "@/shared/lib";
import type { UpdateOrderDetailsDto } from "@/shared/api/generated/models";
import { applyServerFieldErrors } from "@/shared/lib/form-errors";
import { dict } from "@/shared/config";
import { useUnsavedChangesGuard } from "@/shared/lib/unsaved-changes";
import { useEditLockToken } from "@/shared/lib/use-edit-lock-token";
import { useStaleDraftReview } from "@/shared/lib/use-stale-draft-review";
import {
  DELIVERY_METHODS,
  addressFieldMap,
  deliveryEditToDto,
  mapOrderToAddressValues,
  orderAddressSchema,
  type OrderAddressFormValues,
} from "../model/address-schema";
import { balanceChangeSentence } from "../model/balance-change";

interface OrderAddressFormProps {
  order: OrderEntity;
}

/** The recipient — on every delivery method. */
const CONTACT_FIELDS = [
  {
    name: "firstName",
    label: dict.orderCreate.addressFirstName,
    maxLength: ADDRESS_LIMITS.name,
  },
  {
    name: "lastName",
    label: dict.orderCreate.addressLastName,
    maxLength: ADDRESS_LIMITS.name,
  },
  {
    name: "phone",
    label: dict.orderCreate.addressPhone,
    type: "tel",
    maxLength: ADDRESS_LIMITS.phone,
  },
] as const;

/** Where the parcel goes — on every method but pickup (TASK-1806). */
const ADDRESS_FIELDS = [
  {
    name: "city",
    label: dict.orderCreate.addressCity,
    maxLength: ADDRESS_LIMITS.city,
  },
  {
    name: "address1",
    label: dict.orderCreate.addressAddress1,
    maxLength: ADDRESS_LIMITS.address1,
  },
  {
    name: "postalCode",
    label: dict.orderCreate.addressPostalCode,
    maxLength: ADDRESS_LIMITS.postalCode,
  },
] as const;

/** The postal code — beside the NP pickers on a Nova Poshta order. */
const POSTAL_FIELD = ADDRESS_FIELDS[2];

/**
 * The NP refs and the visible field each belongs to (TASK-1973). In the
 * stale-draft review a ref is shown — and taken — as its name's row: two rows
 * («Місто» and a ref nobody can read) for one change would be noise, and taking
 * one without the other would split a city from its ref.
 */
const REF_OF: Partial<
  Record<keyof OrderAddressFormValues, keyof OrderAddressFormValues>
> = { city: "npCityRef", address1: "npWarehouseRef" };
const NAME_OF: Partial<
  Record<keyof OrderAddressFormValues, keyof OrderAddressFormValues>
> = { npCityRef: "city", npWarehouseRef: "address1" };

/** The review rows: every diverging field, refs folded into their names. */
function reviewRows(
  diverging: ReadonlyArray<keyof OrderAddressFormValues>,
): Array<keyof OrderAddressFormValues> {
  return [...new Set(diverging.map((name) => NAME_OF[name] ?? name))];
}

/** «Інша доставка» only (AD-ORD-86). */
const COST_FIELD = {
  name: "shippingCost",
  label: dict.orderCreate.shippingCostLabel,
  hint: dict.orders.deliveryOtherCostHint,
} as const;

/** «Нова Пошта», «Самовивіз», «Курʼєр», «Інша доставка». */
const METHOD_LABELS = dict.orders.deliveryMethodLabels as Record<
  string,
  string
>;

/**
 * Field → its label, for the stale-draft review rows (TASK-1972) — the method,
 * the point and the agreed cost included (TASK-1973).
 */
const FIELD_LABELS: Record<keyof OrderAddressFormValues, string> = {
  ...(Object.fromEntries(
    [...CONTACT_FIELDS, ...ADDRESS_FIELDS].map((field) => [
      field.name,
      field.label,
    ]),
  ) as Record<string, string>),
  deliveryMethod: dict.orders.deliveryMethodLabel,
  pickupPointId: dict.orderCreate.deliveryPickupLabel,
  shippingCost: dict.orderCreate.shippingCostLabel,
  // Never a row of their own — folded into «Місто» / «Адреса» (see REF_OF).
  npCityRef: dict.orderCreate.addressCity,
  npWarehouseRef: dict.orderCreate.addressAddress1,
} as Record<keyof OrderAddressFormValues, string>;

/** A DELIVERY_* refusal is worded for the operator — shown as it came. */
function deliveryRefusalOf(error: unknown): string | null {
  return apiErrorCode(error)?.startsWith("DELIVERY_")
    ? (apiErrorMessage(error) ?? null)
    : null;
}

/**
 * The re-price of an order with money received, refused for want of
 * `payments:correct` (TASK-2375) — its own line under the form, naming the right.
 */
function priceChangeRefusalOf(error: unknown): string | null {
  return apiErrorStatus(error) === 403 &&
    apiErrorCode(error) === ORDER_PRICE_CHANGE_FORBIDDEN
    ? dict.orders.priceChangeForbidden
    : null;
}

/** The numbers of an unconfirmed re-price (TASK-2375), when the 409 is one. */
function unconfirmedBalanceChangeOf(error: unknown) {
  return apiErrorStatus(error) === 409 &&
    apiErrorCode(error) === ORDER_CONFLICT_CODE.BALANCE_CHANGE_UNCONFIRMED
    ? apiErrorBalanceChange(error)
    : undefined;
}

/**
 * Correct the delivery address before the parcel ships (TASK-341).
 *
 * Once the order has SHIPPED the control is not merely disabled, it is replaced
 * by a sentence explaining why: the address on the waybill is the one that
 * counts from that moment, and editing the order afterwards would only make our
 * record disagree with the parcel's. A greyed-out button invites the operator to
 * keep clicking; a reason ends the question.
 *
 * Writes through the same optimistic lock as every other order edit, so a
 * colleague's concurrent change is refused rather than silently overwritten.
 *
 * Not rendered at all without `orders:write` (TASK-715): the address itself is
 * already on the card above this control, and «Змінити адресу» would only open
 * a form whose save answers 403.
 */
export function OrderAddressForm({ order }: OrderAddressFormProps) {
  const { can } = useAuth();
  if (!can(PERM.ordersWrite)) return null;
  return <OrderAddressEditor order={order} />;
}

function OrderAddressEditor({ order }: OrderAddressFormProps) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const updateDetails = useAdminOrderControllerUpdateDetails();
  const { confirm, confirmDialog } = useConfirmDialog();

  const editable = isPreShipmentStatus(order.status);
  const seeded = mapOrderToAddressValues(order);

  const form = useForm<OrderAddressFormValues>({
    resolver: zodResolver(orderAddressSchema),
    // forms.md Rule 2a — stable entity, and `keepDirtyValues` stops a background
    // refetch from wiping a half-typed correction.
    values: seeded,
    resetOptions: { keepDirtyValues: true },
  });

  // TASK-629: the card polls, so `order.updatedAt` moves while the operator
  // types. Send the version they started editing, or a colleague's save that
  // landed meanwhile is overwritten without a 409 — see `useEditLockToken`.
  // `dirtyFields`, not `isDirty`: a values-driven reset drops `isDirty` for a
  // render even though the typed text is kept, which would let go of the token.
  // `seeded` rides along as the base the stale-draft review compares against.
  const anyDirty = Object.keys(form.formState.dirtyFields).length > 0;
  const lock = useEditLockToken(anyDirty, order.updatedAt, seeded);
  // TASK-2538: leaving the order with a half-typed address asks first.
  useUnsavedChangesGuard(anyDirty);

  const draft: OrderAddressFormValues = {
    ...seeded,
    ...useWatch({ control: form.control }),
  };

  const offer = useGetDeliveryMethods({ query: { enabled: editing } }).data
    ?.data;

  // TASK-1972 (AD-ORD-105): after a 409 the colleague's address is shown field
  // by field next to the draft; the token moves only on the operator's word.
  const review = useStaleDraftReview<OrderAddressFormValues>({
    draft,
    apply: (field, value) => {
      form.resetField(field, { defaultValue: value });
      // `resetField` is a no-op for a field with no input — the NP refs, the
      // method, the point — so those are written directly (review R3). Left
      // dirty, which only keeps the lock held until the operator acknowledges.
      if (form.getValues(field) !== value) {
        form.setValue(field, value as never, { shouldDirty: true });
      }
    },
    rebase: (version, fresh) => lock.rebase(version, fresh),
  });

  // The edit is over — cancelled, saved, or the parcel left pre-shipment: a
  // colleague's version still on its way must not open a panel over the next,
  // pristine edit (`close` also disowns the pending fetch).
  const active = editing && editable;
  const closeReview = review.close;
  useEffect(() => {
    if (!active) closeReview();
  }, [active, closeReview]);

  // 409 → conflict sentence, 403 → «немає права» (TASK-622). A 400 is neither:
  // it used to read as «замовлення змінилося», because any coded body counted.
  // A stale refusal whose fresh version could not be fetched has its own line:
  // the remedy is «Зберегти» again, there is no «Оновити» to point at.
  const conflict = review.fetchFailed
    ? dict.orderStatus.staleReviewFetchFailed
    : (deliveryRefusalOf(updateDetails.error) ??
      priceChangeRefusalOf(updateDetails.error) ??
      orderWriteErrorMessage(updateDetails.error as ApiErrorLike));

  // TASK-1973: what the shop offers — read once the form opens. The order's
  // own method stays on offer even if the owner has switched it off since.
  // Nova Poshta takes its city and branch from the directory pickers.
  const offerMethods = offer?.methods ?? [];
  const methodOptions = DELIVERY_METHODS.filter(
    (method) =>
      method === seeded.deliveryMethod || offerMethods.includes(method),
  );
  const pickupPoints = offer?.pickupPoints ?? [];
  const pickedPoint = pickupPoints.find(
    (point) => point.id === draft.pickupPointId,
  );
  // The delivery × payment matrix for the order's own payment (TASK-1021):
  // a card order cannot become «Інша доставка». BANK_TRANSFER fits every row.
  // A payload without a method means the column default, cash on delivery.
  const payment = order.paymentMethod ?? "ON_DELIVERY";
  const paymentFits = (method: DeliveryMethod) =>
    payment === "BANK_TRANSFER" ||
    !offer?.paymentMatrix ||
    (offer.paymentMatrix[method] as readonly string[]).includes(payment);
  const method = draft.deliveryMethod;

  /** A review row's value as the operator reads it — a name, not a code. */
  const display = (
    name: keyof OrderAddressFormValues,
    value: string,
  ): string => {
    if (name === "deliveryMethod") return METHOD_LABELS[value] ?? value;
    if (name === "pickupPointId") {
      return pickupPoints.find((point) => point.id === value)?.name ?? value;
    }
    return value;
  };

  if (!editable) {
    return (
      <p className="text-xs text-muted-foreground">
        {dict.orders.addressLockedHint}
      </p>
    );
  }

  if (!editing) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setEditing(true)}
      >
        {dict.orders.addressEdit}
      </Button>
    );
  }

  const onSubmit = (values: OrderAddressFormValues) => {
    // A new attempt: drop a «could not fetch» line left by the previous one.
    review.close();
    send(values, {
      // TASK-1973: the address, plus the method / point / agreed cost
      // when they change — the server rebuilds the snapshot (TASK-1020).
      ...deliveryEditToDto(values, order, pickedPoint),
      expectedUpdatedAt: lock.token,
    });
  };

  /**
   * TASK-2375: the edit re-prices an order with money received. Name the
   * balance it leaves; on «Змінити вартість» send the SAME payload confirmed,
   * on cancel send nothing and leave the draft as typed.
   */
  const confirmBalanceChange = async (
    values: OrderAddressFormValues,
    data: UpdateOrderDetailsDto,
    change: NonNullable<ReturnType<typeof unconfirmedBalanceChangeOf>>,
  ) => {
    const confirmed = await confirm({
      title: dict.orders.balanceChangeConfirmTitle,
      description: (
        <>
          <span className="block">
            {dict.orders.balanceChangeTotal(
              formatKop(change.totalBeforeKop),
              formatKop(change.totalAfterKop),
            )}
          </span>
          <span className="block">{balanceChangeSentence(change)}</span>
        </>
      ),
      confirmLabel: dict.orders.balanceChangeConfirm,
    });
    if (!confirmed) return;
    send(values, { ...data, confirmBalanceChange: true });
  };

  const send = (
    values: OrderAddressFormValues,
    data: UpdateOrderDetailsDto,
  ) => {
    updateDetails.mutate(
      { orderId: order.id, data },
      {
        onSuccess: (response) => {
          // Drop the dirty flags (and with them the held lock token), so the
          // next edit starts from the saved address and the version it made.
          // `keepDirtyValues: false` overrides the form-level reset option,
          // which would otherwise keep the very flags this reset drops.
          form.reset(mapOrderToAddressValues(response.data), {
            keepDirtyValues: false,
          });
          lock.rebase(response.data.updatedAt);
          void queryClient.invalidateQueries({
            queryKey: getAdminOrderControllerFindByIdQueryKey(order.id),
          });
          // The write moved `updatedAt`, which is also the status picker's lock
          // token — refetch it, or the operator's next status change is refused
          // as stale by their own edit.
          void queryClient.invalidateQueries({
            queryKey: getAdminOrderControllerGetAllowedTransitionsQueryKey(
              order.id,
            ),
          });
          void queryClient.invalidateQueries({
            queryKey: getAdminOrderControllerFindAllQueryKey(),
          });
          // A new shipping cost moved the total and the balance (AD-ORD-86).
          void queryClient.invalidateQueries({
            queryKey: getAdminOrderMoneyControllerGetQueryKey(order.id),
          });
          setEditing(false);
          toast.success(dict.orders.addressSaved);
        },
        onError: (error) => {
          // TASK-2375: not a conflict — the server asks before it moves the
          // balance. Answered by the dialog alone: no toast, no reload, no
          // inline line (`reset` clears the error the line would read).
          const change = unconfirmedBalanceChangeOf(error);
          if (change) {
            updateDetails.reset();
            void confirmBalanceChange(values, data, change);
            return;
          }
          // Shown under the form, where `conflict` reads it.
          if (priceChangeRefusalOf(error)) return;
          const message = orderConflictMessage(error as ApiErrorLike);
          if (isStaleWriteConflict(error as ApiErrorLike)) {
            // TASK-1972: fetch the colleague's version and review it next to
            // the draft — never rebase the token here, before the operator has
            // seen it (that is how the second save overwrote the colleague).
            // The refusal is answered by the panel, or by the inline «save
            // again» line if the fetch fails — never by a toast on top.
            const base = lock.base;
            updateDetails.reset();
            const pending = review.begin();
            void fetchFreshOrder(queryClient, order.id)
              .then((fresh) =>
                pending.open({
                  base,
                  draft: form.getValues(),
                  fresh: mapOrderToAddressValues(fresh),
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
          // A DELIVERY_* refusal is shown under the form, where it is fixed.
          if (deliveryRefusalOf(error)) return;
          // TASK-1984 Rule 6b: a 400 lands under the field it is about; only
          // a remainder nobody could place becomes the toast.
          if (apiErrorStatus(error) === 400) {
            const { mapped, unmapped } = applyServerFieldErrors(
              error,
              form.setError,
              addressFieldMap(values.deliveryMethod),
            );
            if (mapped.length > 0 && unmapped.length === 0) return;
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
      className="flex flex-col gap-3"
      noValidate
    >
      {methodOptions.length > 1 ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-foreground">
            {dict.orders.deliveryMethodLabel}
          </span>
          <PillGroup
            label={dict.orderCreate.deliveryMethodAria}
            value={method}
            onChange={(next) => {
              form.setValue("deliveryMethod", next, { shouldDirty: true });
              // Leaving NP drops the directory refs (review R3): see `clearNpRefs`.
              if (next !== "NOVA_POSHTA") clearNpRefs(form);
              form.clearErrors([
                "city",
                "address1",
                "pickupPointId",
                "shippingCost",
              ]);
            }}
            options={methodOptions.map((option) => ({
              value: option,
              label: METHOD_LABELS[option] ?? option,
              disabled:
                option !== seeded.deliveryMethod && !paymentFits(option),
            }))}
          />
        </div>
      ) : null}

      {CONTACT_FIELDS.map((field) => (
        <TextField key={field.name} field={field} form={form} />
      ))}

      {method === "PICKUP" ? (
        <PickupField form={form} points={pickupPoints} />
      ) : method === "NOVA_POSHTA" ? (
        // Verifier (TASK-2371): the city and the branch come from the NP
        // directory, and their refs change WITH the names — a city retyped by
        // hand drops its ref, and the schema then asks for one from the list.
        <>
          <NpCityField form={form} idPrefix="order-address" />
          <NpWarehouseField form={form} idPrefix="order-address" />
          <TextField field={POSTAL_FIELD} form={form} />
        </>
      ) : (
        ADDRESS_FIELDS.map((field) => (
          <TextField key={field.name} field={field} form={form} />
        ))
      )}

      {method === "OTHER" ? (
        <TextField field={COST_FIELD} form={form} inputMode="decimal" />
      ) : null}

      {review.review ? (
        <StaleDraftPanel
          rows={reviewRows(review.diverging).map((name) => ({
            name,
            label: FIELD_LABELS[name],
            theirs: display(name, review.review?.fresh[name] ?? ""),
            mine: display(name, draft[name]),
          }))}
          labels={ORDER_STALE_REVIEW_LABELS}
          onTakeTheirs={(name) => {
            const field = name as keyof OrderAddressFormValues;
            review.takeTheirs(field);
            // A name and its NP ref travel together: taking the colleague's
            // city without their ref would ship to a city by another's ref.
            const ref = REF_OF[field];
            if (ref) review.takeTheirs(ref);
          }}
          onAcknowledge={review.acknowledge}
        />
      ) : conflict ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive"
        >
          {conflict}
        </p>
      ) : null}

      <div className="flex items-center gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={updateDetails.isPending || review.pending}
          aria-describedby={
            review.pending ? "order-address-save-hint" : undefined
          }
        >
          {dict.orders.addressSave}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            form.reset(mapOrderToAddressValues(order), {
              keepDirtyValues: false,
            });
            setEditing(false);
          }}
        >
          {dict.orders.addressEditCancel}
        </Button>
      </div>
      {review.pending ? (
        <p
          id="order-address-save-hint"
          className="text-xs text-muted-foreground"
        >
          {dict.orderStatus.staleReviewSaveHint}
        </p>
      ) : null}
      {/* TASK-2375: the balance-change question (portalled out of the form). */}
      {confirmDialog}
    </form>
  );
}

type AddressForm = ReturnType<typeof useForm<OrderAddressFormValues>>;

/** One labelled input of the edit, with its error and optional hint. */
function TextField({
  field,
  form,
  inputMode,
}: {
  field: {
    name: keyof OrderAddressFormValues;
    label: string;
    type?: string;
    hint?: string;
    /** `AddressDto`'s `@MaxLength` (Rule 5d) — the schema has the same `.max`. */
    maxLength?: number;
  };
  form: AddressForm;
  inputMode?: "decimal";
}) {
  const error = form.formState.errors[field.name];
  const id = `order-address-${field.name}`;
  const hintId = field.hint ? `${id}-hint` : undefined;
  const errorId = `${id}-error`;
  const describedBy =
    [hintId, error ? errorId : null].filter(Boolean).join(" ") || undefined;

  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} className="text-xs">
        {field.label}
      </Label>
      {field.type === "tel" ? (
        // Rule 5b: `AddressDto.phone` is `@IsInternationalPhone`, so the
        // international input — no `+380` mask, foreign numbers as typed.
        <Controller
          control={form.control}
          name={field.name}
          render={({ field: control }) => (
            <PhoneInput
              id={id}
              rule="international"
              autoComplete="off"
              maxLength={field.maxLength}
              aria-invalid={error ? true : undefined}
              aria-describedby={describedBy}
              ref={control.ref}
              name={control.name}
              value={control.value}
              onChange={control.onChange}
              onBlur={control.onBlur}
            />
          )}
        />
      ) : (
        <Input
          id={id}
          type={field.type ?? "text"}
          inputMode={inputMode}
          maxLength={field.maxLength}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          {...form.register(field.name)}
        />
      )}
      {field.hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {field.hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error.message}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The point of a pickup order (TASK-1806): the shop's active points instead of
 * address fields — the snapshot's address IS the point's, and editing it as
 * text would rewrite what the buyer was promised.
 */
function PickupField({
  form,
  points,
}: {
  form: AddressForm;
  points: ComponentProps<typeof PickupPointPicker>["points"];
}) {
  const id = "order-address-pickupPointId";
  const labelId = `${id}-label`;
  const errorId = `${id}-error`;
  const error = form.formState.errors.pickupPointId;
  const value = useWatch({ control: form.control, name: "pickupPointId" });

  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="text-xs font-medium text-foreground">
        {dict.orderCreate.deliveryPickupLabel}
      </span>
      {points.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {dict.orderCreate.deliveryPickupNone}
        </p>
      ) : (
        <PickupPointPicker
          id={id}
          points={points}
          value={value}
          onChange={(pointId) =>
            form.setValue("pickupPointId", pointId, {
              shouldValidate: true,
              shouldDirty: true,
            })
          }
          labelledBy={labelId}
          errorId={errorId}
          invalid={Boolean(error)}
        />
      )}
      {error ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error.message}
        </p>
      ) : null}
    </div>
  );
}
