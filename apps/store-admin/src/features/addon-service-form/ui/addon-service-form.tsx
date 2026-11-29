"use client";

import { useEffect } from "react";
import {
  Controller,
  useForm,
  useWatch,
  type UseFormSetError,
} from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  useStaleWriteGuard,
  type StaleWriteFresh,
} from "@/shared/lib/use-stale-write-guard";
import {
  Button,
  FieldError,
  FormAlert,
  Input,
  Label,
  ReadOnlyBool,
  ReadOnlyField,
  ReadOnlyFields,
  ReadOnlyNotice,
  StaleWritePanel,
  Switch,
  Textarea,
} from "@/shared/ui";
import { formatCurrency } from "@/shared/lib";
import { cn } from "@/shared/lib/utils";
import { dict } from "@/shared/config";
import {
  ADDON_DESCRIPTION_DTO_MAX,
  ADDON_DESCRIPTION_MAX,
  ADDON_NAME_MAX,
  addonServiceSchemaFor,
  type AddonServiceFormInput,
  type AddonServiceFormValues,
} from "../model/addon-service-schema";

const f = dict.addonServiceForm;

export type AddonServiceFormSetError = UseFormSetError<AddonServiceFormInput>;

/** Edit mode: the version the form is judged against (TASK-2537). */
export interface AddonServiceFormLock {
  /** The service's `updatedAt` as loaded. */
  current: string;
  /** The service past the cache, mapped to form values. */
  fetchFresh: () => Promise<StaleWriteFresh<Partial<AddonServiceFormInput>>>;
}

/** What the dialog's save needs from the lock (TASK-2537). */
export interface AddonServiceSaveLock {
  /** Send as `expectedUpdatedAt`. Empty in create mode. */
  expectedUpdatedAt: string;
  /** Call FIRST in `onError`: `true` — a stale 409, the panel handles it. */
  onSaveError: (error: unknown) => boolean;
}

/** Create mode has no lock: nothing to refetch, never a stale 409. */
const NO_FRESH = () =>
  Promise.reject(new Error("A new add-on service has no saved version"));

interface AddonServiceFormProps {
  /**
   * Entity id (edit mode). The dialog keys the form by it; within one service
   * the form follows `defaultValues` (forms.md Rule 2a, `values` +
   * `keepDirtyValues`): untouched fields refresh, edited ones stay. Omitted
   * in create mode.
   */
  id?: string;
  defaultValues?: Partial<AddonServiceFormInput>;
  /**
   * Edit mode (TASK-2537): a colleague's save in between is a 409 and the
   * panel above the buttons.
   */
  lock?: AddonServiceFormLock;
  /** `setError` puts a server refusal under its field (TASK-1984) — hand it
   *  to `placeAddonServiceSaveError`. */
  onSubmit: (
    values: AddonServiceFormValues,
    setError: AddonServiceFormSetError,
    save: AddonServiceSaveLock,
  ) => void;
  /** The form holds unsaved edits — the dialog asks before closing then. */
  onDirtyChange?: (dirty: boolean) => void;
  isPending: boolean;
  submitLabel?: string;
  /** «Скасувати» (or «Закрити» when read-only). */
  onCancel?: () => void;
  /**
   * No `addons:write` (TASK-667 template): the values as text, the reason in
   * one line, «Закрити» only. Reads only `defaultValues` and `onCancel`.
   */
  readOnly?: boolean;
}

/** Empty baseline used for create mode and as the merge base in edit mode. */
const EMPTY_VALUES: AddonServiceFormInput = {
  name: "",
  description: "",
  price: "",
  isActive: true,
};

const errorId = (field: string) => `addon-${field}-error`;

/**
 * Create/edit form of an add-on service (TASK-174) as the body of its dialog
 * (wave 198, AddonServicesProposal ДП4–ДП7): the required name and price, the
 * customer-facing description with its counter, the price with «₴» inside the
 * field, and «Показувати в кошику» as a Switch.
 *
 * A field's error stands WHERE its hint stood (form canon 1.5) — the price hint
 * and «Вкажіть ціну…» are never on screen together.
 *
 * Not drawn, because the API has no such data yet (wave 198 API tails):
 * «Повертається разом із товаром» (TASK-949 — no `AddonService` field), the
 * «Де пропонується» summary, and «Видалити…» (no delete endpoint, no purchase
 * count).
 */
export function AddonServiceForm({
  readOnly = false,
  ...props
}: AddonServiceFormProps) {
  if (readOnly) {
    const values = { ...EMPTY_VALUES, ...props.defaultValues };
    const price = values.price.trim();
    return (
      <div className="flex flex-col gap-4">
        <ReadOnlyNotice>{dict.readOnlyView.notices.addons}</ReadOnlyNotice>
        <ReadOnlyFields>
          <ReadOnlyField label={f.name}>{values.name}</ReadOnlyField>
          <ReadOnlyField label={f.description} multiline>
            {values.description}
          </ReadOnlyField>
          <ReadOnlyField label={f.price}>
            {price === ""
              ? null
              : Number(price) === 0
                ? dict.addonServices.free
                : formatCurrency(price)}
          </ReadOnlyField>
          <ReadOnlyField label={f.active}>
            <ReadOnlyBool
              value={values.isActive ?? true}
              on={dict.addonServices.statusActive}
              off={dict.addonServices.statusInactive}
            />
          </ReadOnlyField>
        </ReadOnlyFields>
        {props.onCancel ? (
          <div className="-mx-6 mt-2 flex flex-col-reverse gap-2 border-t px-6 pt-4 md:flex-row md:justify-end">
            <Button
              type="button"
              variant="outline"
              onClick={props.onCancel}
              className="max-md:h-11"
            >
              {dict.common.close}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }
  return <EditableAddonServiceForm {...props} />;
}

function EditableAddonServiceForm({
  id,
  defaultValues,
  lock,
  onSubmit,
  onDirtyChange,
  isPending,
  submitLabel = f.submit,
  onCancel,
}: Omit<AddonServiceFormProps, "readOnly">) {
  const seed: AddonServiceFormInput = { ...EMPTY_VALUES, ...defaultValues };
  const {
    register,
    control,
    handleSubmit,
    reset,
    setError,
    formState: { errors, submitCount, dirtyFields },
  } = useForm<AddonServiceFormInput, unknown, AddonServiceFormValues>({
    // Held to the SAVED description: an older, longer one still saves as is.
    resolver: zodResolver(addonServiceSchemaFor(defaultValues?.description)),
    // forms.md Rule 2a in edit mode: follow the service, keep the edits — so
    // «Залишити мої зміни» (TASK-2537) saves the colleague's values in the
    // fields this operator never touched. Create mode seeds once.
    ...(id ? { values: seed } : { defaultValues: seed }),
    resetOptions: { keepDirtyValues: true },
  });

  const isDirty = Object.values(dirtyFields).some(Boolean);
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // TASK-2537: the token is the version the operator started editing.
  const stale = useStaleWriteGuard<Partial<AddonServiceFormInput>>({
    isDirty,
    current: lock?.current ?? "",
    fetchFresh: lock?.fetchFresh ?? NO_FRESH,
    resetTo: (fresh) =>
      reset({ ...EMPTY_VALUES, ...fresh.values }, { keepDirtyValues: false }),
  });

  const description = useWatch({ control, name: "description" }) ?? "";
  const errorCount = [errors.name, errors.description, errors.price].filter(
    Boolean,
  ).length;

  const describedBy = (...ids: Array<string | false | undefined>) =>
    ids.filter(Boolean).join(" ") || undefined;

  return (
    <form
      onSubmit={handleSubmit((values) =>
        onSubmit(values, setError, {
          expectedUpdatedAt: stale.token,
          onSaveError: stale.onSaveError,
        }),
      )}
      className="flex flex-col gap-4"
      noValidate
    >
      {submitCount > 0 && errorCount > 0 ? (
        <FormAlert>{f.formAlert(errorCount)}</FormAlert>
      ) : null}

      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="addon-name" required>
            {f.name}
          </Label>
          <Input
            id="addon-name"
            aria-required="true"
            maxLength={ADDON_NAME_MAX}
            placeholder={f.namePlaceholder}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={describedBy(errors.name && errorId("name"))}
            {...register("name")}
          />
          <FieldError id={errorId("name")}>{errors.name?.message}</FieldError>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="addon-description">{f.description}</Label>
          <Textarea
            id="addon-description"
            rows={2}
            maxLength={ADDON_DESCRIPTION_DTO_MAX}
            placeholder={f.descriptionPlaceholder}
            aria-invalid={errors.description ? true : undefined}
            aria-describedby={describedBy(
              errors.description
                ? errorId("description")
                : "addon-description-hint",
            )}
            {...register("description")}
          />
          <div className="flex items-start justify-between gap-3">
            {errors.description ? (
              <FieldError id={errorId("description")}>
                {errors.description.message}
              </FieldError>
            ) : (
              <p
                id="addon-description-hint"
                className="text-xs text-muted-foreground"
              >
                {f.descriptionHint}
              </p>
            )}
            <Counter
              label={f.description}
              count={description.length}
              max={ADDON_DESCRIPTION_MAX}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="addon-price" required>
            {f.price}
          </Label>
          <div className="relative w-full max-w-45">
            <Input
              id="addon-price"
              type="text"
              inputMode="decimal"
              aria-required="true"
              className="pr-8 tabular-nums"
              aria-invalid={errors.price ? true : undefined}
              aria-describedby={describedBy(
                errors.price ? errorId("price") : "addon-price-hint",
              )}
              {...register("price")}
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground"
            >
              {f.currency}
            </span>
          </div>
          {errors.price ? (
            <FieldError id={errorId("price")}>
              {errors.price.message}
            </FieldError>
          ) : (
            <p id="addon-price-hint" className="text-xs text-muted-foreground">
              {f.priceHint}
            </p>
          )}
        </div>

        <div className="flex items-start justify-between gap-4 rounded-lg border p-4">
          <div className="flex min-w-0 flex-col gap-1">
            <Label htmlFor="addon-active">{f.active}</Label>
            <p id="addon-active-hint" className="text-xs text-muted-foreground">
              {f.activeHint}
            </p>
          </div>
          <Controller
            control={control}
            name="isActive"
            render={({ field }) => (
              <Switch
                id="addon-active"
                checked={field.value ?? true}
                onCheckedChange={field.onChange}
                onBlur={field.onBlur}
                aria-describedby="addon-active-hint"
                className="mt-0.5 shrink-0"
              />
            )}
          />
        </div>
      </div>

      {stale.panel ? <StaleWritePanel {...stale.panel} /> : null}

      <div className="-mx-6 mt-2 flex flex-col-reverse gap-2 border-t px-6 pt-4 md:flex-row md:justify-end">
        {onCancel ? (
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            className="max-md:h-11"
          >
            {dict.common.cancel}
          </Button>
        ) : null}
        <Button
          type="submit"
          disabled={isPending || stale.conflict}
          className="max-md:h-11"
        >
          {isPending ? dict.common.saving : submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** «74 / 300» next to the hint; read in full by a screen reader. */
function Counter({
  label,
  count,
  max,
}: {
  label: string;
  count: number;
  max: number;
}) {
  return (
    <span
      className={cn(
        "shrink-0 text-xs tabular-nums",
        count > max ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <span aria-hidden="true">{f.counter(count, max)}</span>
      <span className="sr-only">{f.counterAria(label, count, max)}</span>
    </span>
  );
}
