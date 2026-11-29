"use client";

import { useEffect } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  Button,
  Checkbox,
  FormActionsBar,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StaleWritePanel,
  Textarea,
} from "@/shared/ui";
import {
  useStaleWriteGuard,
  type StaleWriteFresh,
} from "@/shared/lib/use-stale-write-guard";
import { dict } from "@/shared/config";
import { AttributeDefinitionEntityType } from "@/entities/attribute-definition";
import {
  attributeDefinitionSchema,
  EMPTY_ATTRIBUTE_DEFINITION,
  isFacetableType,
  type AttributeDefinitionFormValues,
} from "../model/attribute-definition-schema";

const d = dict.attributeDefinitions;

const TYPE_LABELS: Record<AttributeDefinitionEntityType, string> = {
  [AttributeDefinitionEntityType.TEXT]: d.typeText,
  [AttributeDefinitionEntityType.NUMBER]: d.typeNumber,
  [AttributeDefinitionEntityType.BOOLEAN]: d.typeBoolean,
  [AttributeDefinitionEntityType.SELECT]: d.typeSelect,
};

/** Edit mode: the version the form is judged against (TASK-2537). */
export interface AttributeDefinitionFormLock {
  /** The definition's `updatedAt` as loaded. */
  current: string;
  /** The definition past the cache, mapped to form values. */
  fetchFresh: () => Promise<
    StaleWriteFresh<Partial<AttributeDefinitionFormValues>>
  >;
}

/** What the editor's save needs from the lock (TASK-2537). */
export interface AttributeDefinitionSaveLock {
  /** Send as `expectedUpdatedAt`. Empty in create mode. */
  expectedUpdatedAt: string;
  /** Call FIRST in `onError`: `true` — a stale 409, the panel handles it. */
  onSaveError: (error: unknown) => boolean;
}

/** Create mode has no lock: nothing to refetch, never a stale 409. */
const NO_FRESH = () =>
  Promise.reject(new Error("A new characteristic has no saved version"));

interface AttributeDefinitionFormProps {
  /**
   * Edit mode follows `defaultValues` (forms.md Rule 2a, `values` +
   * `keepDirtyValues`): untouched fields refresh, edited ones stay. The
   * editor keys the form by the definition's id.
   */
  defaultValues?: Partial<AttributeDefinitionFormValues>;
  /**
   * Edit mode (TASK-2537): a colleague's save of this definition in between
   * is a 409 and the panel above the buttons.
   */
  lock?: AttributeDefinitionFormLock;
  onSubmit: (
    values: AttributeDefinitionFormValues,
    save: AttributeDefinitionSaveLock,
  ) => void;
  /** The form holds unsaved edits — the dialog asks before closing then. */
  onDirtyChange?: (dirty: boolean) => void;
  onCancel: () => void;
  isPending: boolean;
  submitLabel: string;
}

/**
 * Create/edit form for a single structured-spec template (TASK-191). The
 * `options` textarea is conditionally shown only for SELECT-typed definitions,
 * matching the backend's "SELECT requires options" rule.
 */
export function AttributeDefinitionForm({
  defaultValues,
  lock,
  onSubmit,
  onDirtyChange,
  onCancel,
  isPending,
  submitLabel,
}: AttributeDefinitionFormProps) {
  const seed: AttributeDefinitionFormValues = {
    ...EMPTY_ATTRIBUTE_DEFINITION,
    ...defaultValues,
  };
  const {
    register,
    control,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, dirtyFields },
  } = useForm<AttributeDefinitionFormValues>({
    resolver: zodResolver(attributeDefinitionSchema),
    // forms.md Rule 2a in edit mode: follow the definition, keep the edits —
    // so «Залишити мої зміни» (TASK-2537) saves the colleague's values in the
    // fields this operator never touched. Create mode seeds once.
    ...(lock ? { values: seed } : { defaultValues: seed }),
    resetOptions: { keepDirtyValues: true },
  });

  const isDirty = Object.values(dirtyFields).some(Boolean);
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // TASK-2537: the token is the version the operator started editing.
  const stale = useStaleWriteGuard<Partial<AttributeDefinitionFormValues>>({
    isDirty,
    current: lock?.current ?? "",
    fetchFresh: lock?.fetchFresh ?? NO_FRESH,
    resetTo: (fresh) =>
      reset(
        { ...EMPTY_ATTRIBUTE_DEFINITION, ...fresh.values },
        { keepDirtyValues: false },
      ),
  });

  const type = useWatch({ control, name: "type" });
  const isSelect = type === AttributeDefinitionEntityType.SELECT;
  const canBeFacet = isFacetableType(type);

  // Switching to a type that cannot be a facet unticks the box rather than
  // leaving a hidden `true` behind for the submit to fail on (TASK-488).
  useEffect(() => {
    if (!canBeFacet) {
      setValue("isFilterable", false);
    }
  }, [canBeFacet, setValue]);

  return (
    <form
      onSubmit={handleSubmit((values) =>
        onSubmit(values, {
          expectedUpdatedAt: stale.token,
          onSaveError: stale.onSaveError,
        }),
      )}
      className="flex flex-col gap-4"
      noValidate
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="attr-key">{d.key}</Label>
          <Input
            id="attr-key"
            placeholder={d.keyPlaceholder}
            {...register("key")}
          />
          {errors.key && (
            <p role="alert" className="text-sm text-destructive">
              {errors.key.message}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="attr-label">{d.label}</Label>
          <Input
            id="attr-label"
            placeholder={d.labelPlaceholder}
            {...register("label")}
          />
          {errors.label && (
            <p role="alert" className="text-sm text-destructive">
              {errors.label.message}
            </p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="attr-type">{d.type}</Label>
          <Controller
            control={control}
            name="type"
            render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange}>
                <SelectTrigger id="attr-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.values(AttributeDefinitionEntityType).map((value) => (
                    <SelectItem key={value} value={value}>
                      {TYPE_LABELS[value]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="attr-unit">{d.unit}</Label>
          <Input
            id="attr-unit"
            placeholder={d.unitPlaceholder}
            {...register("unit")}
          />
          {errors.unit && (
            <p role="alert" className="text-sm text-destructive">
              {errors.unit.message}
            </p>
          )}
        </div>
      </div>

      {isSelect && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="attr-options">{d.options}</Label>
          <Textarea
            id="attr-options"
            rows={4}
            placeholder={d.optionsPlaceholder}
            {...register("options")}
          />
          {errors.options && (
            <p role="alert" className="text-sm text-destructive">
              {errors.options.message}
            </p>
          )}
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <Controller
            control={control}
            name="isFilterable"
            render={({ field }) => (
              <Checkbox
                id="attr-filterable"
                checked={field.value}
                disabled={!canBeFacet}
                aria-describedby="attr-filterable-hint"
                onCheckedChange={(checked) => field.onChange(checked === true)}
              />
            )}
          />
          <Label htmlFor="attr-filterable">{d.isFilterable}</Label>
        </div>
        {/* The rule, not an error: a facet is «Так/Ні» or «Вибір зі списку»
            (TASK-488 / B-10). Shown always so the operator learns WHY the box
            is unavailable, instead of discovering it by clicking. */}
        <p id="attr-filterable-hint" className="text-xs text-muted-foreground">
          {d.isFilterableHint}
        </p>
        {errors.isFilterable && (
          <p role="alert" className="text-sm text-destructive">
            {errors.isFilterable.message}
          </p>
        )}
      </div>

      {stale.panel ? <StaleWritePanel {...stale.panel} /> : null}

      <FormActionsBar className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={isPending}
        >
          {d.cancel}
        </Button>
        <Button type="submit" disabled={isPending || stale.conflict}>
          {isPending ? d.saving : submitLabel}
        </Button>
      </FormActionsBar>
    </form>
  );
}
