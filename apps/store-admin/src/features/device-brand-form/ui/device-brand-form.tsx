"use client";

import { useEffect, type FormEvent, type ReactNode } from "react";
import {
  useStaleWriteGuard,
  type StaleWriteFresh,
} from "@/shared/lib/use-stale-write-guard";
import { Controller, useForm, type UseFormSetError } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  FieldError,
  Input,
  Label,
  ReadOnlyBool,
  ReadOnlyField,
  ReadOnlyFields,
  ReadOnlyNotice,
  StaleWritePanel,
  Switch,
} from "@/shared/ui";
import { dict } from "@/shared/config";
import {
  DEVICE_BRAND_LIMITS,
  deviceBrandSchema,
  type DeviceBrandFormInput,
  type DeviceBrandFormValues,
} from "../model/device-brand-schema";

const f = dict.deviceBrandForm;

export type DeviceBrandFormSetError = UseFormSetError<DeviceBrandFormInput>;

/** Edit mode: the version the form is judged against (TASK-2537). */
export interface DeviceBrandFormLock {
  /** The brand's `updatedAt` as loaded. */
  current: string;
  /** The brand past the cache, mapped to form values. */
  fetchFresh: () => Promise<StaleWriteFresh<Partial<DeviceBrandFormInput>>>;
}

/** What the dialog's save needs from the lock (TASK-2537). */
export interface DeviceBrandSaveLock {
  /** Send as `expectedUpdatedAt`. Empty in create mode. */
  expectedUpdatedAt: string;
  /** Call FIRST in `onError`: `true` — a stale 409, the panel handles it. */
  onSaveError: (error: unknown) => boolean;
}

/** Create mode has no lock: nothing to refetch, never a stale 409. */
const NO_FRESH = () =>
  Promise.reject(new Error("A new device brand has no saved version"));

interface DeviceBrandFormProps {
  /**
   * Entity id (edit mode). The dialog keys the form by it; within one brand
   * the form follows `defaultValues` (forms.md Rule 2a, `values` +
   * `keepDirtyValues`): untouched fields refresh, edited ones stay.
   */
  id?: string;
  defaultValues?: Partial<DeviceBrandFormInput>;
  /**
   * Edit mode (TASK-2537): a colleague's save in between is a 409 and the
   * panel above the buttons.
   */
  lock?: DeviceBrandFormLock;
  /** `setError` puts a server refusal under its field (TASK-1984) — hand it
   *  to `placeDeviceBrandSaveError`. */
  onSubmit: (
    values: DeviceBrandFormValues,
    setError: DeviceBrandFormSetError,
    save: DeviceBrandSaveLock,
  ) => void;
  /** The form holds unsaved edits — the dialog asks before closing then. */
  onDirtyChange?: (dirty: boolean) => void;
  isPending: boolean;
  submitLabel?: string;
  /** «Скасувати» — the dialog closes. */
  onCancel: () => void;
  /**
   * View-only (TASK-667 template): the values as text, the reason in one line,
   * «Закрити» instead of the buttons. Reads only `defaultValues`.
   */
  readOnly?: boolean;
  /** A line above the buttons — «Моделей: 28 · Перейти до моделей →». */
  footer?: ReactNode;
}

const EMPTY_VALUES: DeviceBrandFormInput = {
  name: "",
  slug: "",
  isActive: true,
};

type FieldName = keyof DeviceBrandFormInput;
const errorId = (field: FieldName) => `device-brand-${field}-error`;

/**
 * The device-brand form — three fields, so it lives in a dialog over the grid
 * (wave 198, DevicesProposal ПР6; owner decision for short forms): «Назва»
 * (required), «Адреса в посиланні (slug)» with what blank means, and
 * «Показувати на сайті» as a Switch with its consequence. Errors sit under the
 * fields with `aria-invalid`. TASK-295: no order field — the grid IS the order.
 *
 * Without `devices:write` the same dialog shows the values as text instead.
 */
export function DeviceBrandForm({
  readOnly = false,
  ...props
}: DeviceBrandFormProps) {
  if (readOnly) {
    const values = { ...EMPTY_VALUES, ...props.defaultValues };
    return (
      <div className="flex flex-col gap-4">
        <ReadOnlyNotice>{dict.readOnlyView.notices.devices}</ReadOnlyNotice>
        <ReadOnlyFields>
          <ReadOnlyField label={f.name}>{values.name}</ReadOnlyField>
          <ReadOnlyField label={f.slug} mono>
            {values.slug}
          </ReadOnlyField>
          <ReadOnlyField label={f.active}>
            <ReadOnlyBool
              value={values.isActive ?? true}
              on={dict.devices.statusActive}
              off={dict.devices.statusInactive}
            />
          </ReadOnlyField>
        </ReadOnlyFields>
        {props.footer}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={props.onCancel}>
            {dict.common.close}
          </Button>
        </div>
      </div>
    );
  }
  return <EditableDeviceBrandForm {...props} />;
}

function EditableDeviceBrandForm({
  id,
  defaultValues,
  lock,
  onSubmit,
  onDirtyChange,
  isPending,
  submitLabel = f.submit,
  onCancel,
  footer,
}: Omit<DeviceBrandFormProps, "readOnly">) {
  const seed: DeviceBrandFormInput = { ...EMPTY_VALUES, ...defaultValues };
  const {
    register,
    control,
    handleSubmit,
    reset,
    setError,
    formState: { errors, dirtyFields },
  } = useForm<DeviceBrandFormInput, unknown, DeviceBrandFormValues>({
    resolver: zodResolver(deviceBrandSchema),
    // forms.md Rule 2a in edit mode: follow the brand, keep the edits — so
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
  const stale = useStaleWriteGuard<Partial<DeviceBrandFormInput>>({
    isDirty,
    current: lock?.current ?? "",
    fetchFresh: lock?.fetchFresh ?? NO_FRESH,
    resetTo: (fresh) =>
      reset({ ...EMPTY_VALUES, ...fresh.values }, { keepDirtyValues: false }),
  });

  const onFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    if (event.target !== event.currentTarget) return;
    void handleSubmit((values) =>
      onSubmit(values, setError, {
        expectedUpdatedAt: stale.token,
        onSaveError: stale.onSaveError,
      }),
    )(event);
  };

  const a11y = (field: FieldName, hintId?: string) => {
    const describedBy = [errors[field] ? errorId(field) : undefined, hintId]
      .filter(Boolean)
      .join(" ");
    return {
      "aria-invalid": errors[field] ? true : undefined,
      "aria-describedby": describedBy || undefined,
    };
  };

  return (
    <form onSubmit={onFormSubmit} className="flex flex-col gap-4" noValidate>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="device-brand-name" required>
          {f.name}
        </Label>
        <Input
          id="device-brand-name"
          aria-required="true"
          maxLength={DEVICE_BRAND_LIMITS.name}
          {...a11y("name")}
          {...register("name")}
        />
        <FieldError id={errorId("name")}>{errors.name?.message}</FieldError>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="device-brand-slug">{f.slug}</Label>
        <Input
          id="device-brand-slug"
          placeholder={f.slugPlaceholder}
          maxLength={DEVICE_BRAND_LIMITS.slug}
          {...a11y("slug", "device-brand-slug-hint")}
          {...register("slug")}
        />
        <FieldError id={errorId("slug")}>{errors.slug?.message}</FieldError>
        <p
          id="device-brand-slug-hint"
          className="text-xs text-muted-foreground"
        >
          {f.slugHint}
        </p>
      </div>

      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Label htmlFor="device-brand-active">{f.active}</Label>
          <p
            id="device-brand-active-hint"
            className="text-xs text-muted-foreground"
          >
            {f.activeHint}
          </p>
        </div>
        <Controller
          control={control}
          name="isActive"
          render={({ field }) => (
            <Switch
              id="device-brand-active"
              checked={field.value ?? true}
              onCheckedChange={field.onChange}
              aria-describedby="device-brand-active-hint"
            />
          )}
        />
      </div>

      {footer}

      {stale.panel ? <StaleWritePanel {...stale.panel} /> : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={onCancel}>
          {dict.common.cancel}
        </Button>
        <Button type="submit" disabled={isPending || stale.conflict}>
          {isPending ? dict.common.saving : submitLabel}
        </Button>
      </div>
    </form>
  );
}
