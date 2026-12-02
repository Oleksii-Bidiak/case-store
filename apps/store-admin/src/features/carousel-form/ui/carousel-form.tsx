"use client";

import { useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import {
  useStaleWriteGuard,
  type StaleWriteFresh,
} from "@/shared/lib/use-stale-write-guard";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  useCategoryControllerGetAdminTree,
  type CategoryTreeNodeEntity,
} from "@/shared/api";
import {
  FieldError,
  FormActionsBar,
  Input,
  Label,
  NumberStepper,
  RadioCard,
  RadioCardGroup,
  SegmentedControl,
} from "@/shared/ui";
import { FormSectionCard } from "@/shared/ui/form-section-card";
import { dict } from "@/shared/config";
import {
  CAROUSEL_TITLE_MAX_LENGTH,
  carouselSchema,
  CAROUSEL_SOURCE,
  type CarouselFormInput,
  type CarouselFormValues,
  type CarouselSourceValue,
  type CarouselStatusValue,
} from "../model/carousel-schema";
import type { CarouselFormSetError } from "../model/save-error";

const f = dict.carouselForm;
const FORM_ID = "carousel-form";

/** A selectable category, flattened out of the admin tree with its depth. */
interface CategoryOption {
  id: string;
  name: string;
  depth: number;
}

/**
 * Flatten the admin category tree keeping EVERY node (parents included), with
 * its depth for visual indent. Deliberately NOT `product-form`'s leaf-only
 * `collectLeafCategories`: a CATEGORY carousel legitimately targets a parent
 * category — `ProductService.findAll` rolls the subtree up on read (TASK-236),
 * so picking «Чохли» includes every продукт filed under its subcategories.
 */
export function flattenCategoryTree(
  nodes: CategoryTreeNodeEntity[],
  depth = 0,
): CategoryOption[] {
  const out: CategoryOption[] = [];
  for (const node of nodes) {
    out.push({ id: node.id, name: node.name, depth });
    if (node.children && node.children.length > 0) {
      out.push(...flattenCategoryTree(node.children, depth + 1));
    }
  }
  return out;
}

/** Edit mode: the version the form is judged against (TASK-2537). */
export interface CarouselFormLock {
  /** The carousel's `updatedAt` as loaded. */
  current: string;
  /** The carousel past the cache, mapped to form values. */
  fetchFresh: () => Promise<StaleWriteFresh<Partial<CarouselFormInput>>>;
}

/** What the page's save needs from the lock (TASK-2537). */
export interface CarouselSaveLock {
  /** Send as `expectedUpdatedAt`. Empty in create mode. */
  expectedUpdatedAt: string;
  /**
   * The carousel's OWN fields changed (TASK-2706) — the host's item list is
   * not counted. A page that saves the list alone skips the carousel's write.
   */
  isDirty: boolean;
  /**
   * Call FIRST when the carousel's write fails: `true` — a stale 409, the
   * panel in the bar handles it (no toast, no field error).
   */
  onSaveError: (error: unknown) => boolean;
}

/** Create mode has no lock: nothing to refetch, never a stale 409. */
const NO_FRESH = () =>
  Promise.reject(new Error("A new carousel has no saved version"));

interface CarouselFormProps {
  /**
   * Entity id (edit mode). forms.md Rule 2a: the form follows the carousel
   * through `values` + `keepDirtyValues` — a refetch refreshes the fields the
   * operator has not touched and keeps the ones they have. A DIFFERENT id
   * re-seeds it whole. Omitted in create mode.
   */
  id?: string;
  defaultValues?: Partial<CarouselFormInput>;
  /**
   * Edit mode (TASK-2537): a colleague's save of the carousel in between is a
   * 409 and the panel in the bar. The item list carries its own version.
   */
  lock?: CarouselFormLock;
  /**
   * The page's save. `setError` is how a server refusal lands under its field
   * (TASK-1984, Rule 6b) — hand it to `placeCarouselSaveError`. Resolving to
   * `true` means the carousel saved: what was submitted is the new baseline.
   */
  onSubmit: (
    values: CarouselFormValues,
    setError: CarouselFormSetError,
    save: CarouselSaveLock,
  ) => void | Promise<boolean | void>;
  isPending: boolean;
  submitLabel?: string;
  /**
   * The section under «Звідки товари» — receives the LIVE `source`, so the
   * host shows the MANUAL item picker the moment «Вибрані вручну» is picked,
   * before saving, and something truthful for every automatic source.
   */
  renderItemsSection?: (source: CarouselSourceValue) => ReactNode;
  /** Labels of host-owned sections with unsaved edits (the item list). */
  extraDirtySections?: readonly string[];
  /** «Скасувати зміни» for the host-owned sections. */
  onDiscardExtra?: () => void;
  /**
   * The read-only «На головній» row under the title (TASK-664, ДН-4.13) — the
   * host knows the homepage blocks; the form has no field for it.
   */
  homePlacement?: ReactNode;
}

/** Empty form baseline used for create mode and as the merge base in edit mode. */
const EMPTY_VALUES: CarouselFormInput = {
  title: "",
  source: "BESTSELLING",
  categoryId: "",
  itemLimit: "12",
  // No `sortOrder` (TASK-428): the field is gone from the form, and omitting it from
  // the payload is what makes the server append a new carousel to the end of the list.
  status: "DRAFT",
  scheduledAt: "",
};

/** The API's limits for `itemLimit` (CreateCarouselDto: 1…24). */
const LIMIT_MIN = 1;
const LIMIT_MAX = 24;

const STATUS_OPTIONS: readonly { value: CarouselStatusValue; label: string }[] =
  [
    { value: "PUBLISHED", label: f.statusPublished },
    { value: "DRAFT", label: f.statusDraft },
    { value: "SCHEDULED", label: f.statusScheduled },
  ];

type FieldName = keyof CarouselFormInput;

const SECTIONS: readonly { label: string; fields: readonly FieldName[] }[] = [
  { label: f.sectionMain, fields: ["title"] },
  { label: f.source, fields: ["source", "categoryId", "itemLimit"] },
  { label: f.status, fields: ["status", "scheduledAt"] },
];

const ERROR_FIELDS: readonly FieldName[] = [
  "title",
  "source",
  "categoryId",
  "itemLimit",
  "status",
  "scheduledAt",
];

const errorId = (field: FieldName) => `carousel-${field}-error`;

/**
 * Create/edit carousel form (CarouselsProposal КР5–КР8, wave 198): «Основне»
 * (title), «Звідки товари» as cards with what
 * each source does, the count as −/+ for an automatic source, the host's items
 * section right under it, «Публікація» as segments — and ONE sticky «Зберегти»
 * that names what is unsaved, the host's item list included.
 *
 * «Місце на головній» is gone (TASK-660): `Carousel.placement` no longer exists —
 * where a carousel shows on the homepage is decided by the homepage blocks
 * (`/home`, TASK-662/664); the host passes a read-only row saying where it stands
 * (`homePlacement`). TASK-428 removed the sort-order number field: the order
 * of the list is set by dragging rows in the carousel list.
 */
export function CarouselForm({
  id,
  defaultValues,
  lock,
  onSubmit,
  isPending,
  submitLabel = f.submit,
  renderItemsSection,
  extraDirtySections = [],
  onDiscardExtra,
  homePlacement,
}: CarouselFormProps) {
  const seed: CarouselFormInput = { ...EMPTY_VALUES, ...defaultValues };
  const {
    register,
    control,
    handleSubmit,
    reset,
    getValues,
    setError,
    formState: { errors, dirtyFields, submitCount },
  } = useForm<CarouselFormInput, unknown, CarouselFormValues>({
    resolver: zodResolver(carouselSchema),
    // forms.md Rule 2a in edit mode: follow the carousel, keep the edits — so
    // «Залишити мої зміни» (TASK-2537) saves the colleague's values in the
    // fields this operator never touched. Create mode seeds once.
    ...(id ? { values: seed } : { defaultValues: seed }),
    resetOptions: { keepDirtyValues: true },
  });

  // A DIFFERENT carousel (the route moved on) starts from its own values —
  // `keepDirtyValues` must not carry the previous one's draft over.
  const seededId = useRef(id);
  useEffect(() => {
    if (seededId.current === id) return;
    seededId.current = id;
    reset(seed, { keepDirtyValues: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // TASK-2537: the token is the `updatedAt` the operator started editing the
  // carousel's OWN fields from — judged by them alone, so an item-list edit
  // (its own version) never holds it.
  const ownDirty = Object.values(dirtyFields).some(Boolean);
  const stale = useStaleWriteGuard<Partial<CarouselFormInput>>({
    isDirty: ownDirty,
    current: lock?.current ?? "",
    fetchFresh: lock?.fetchFresh ?? NO_FRESH,
    resetTo: (fresh) =>
      reset({ ...EMPTY_VALUES, ...fresh.values }, { keepDirtyValues: false }),
  });

  const statusValue = useWatch({ control, name: "status" });
  const sourceValue = useWatch({ control, name: "source" }) ?? "BESTSELLING";

  // Full admin tree (ALL nodes, inactive included) so an existing carousel
  // pointed at a now-hidden category still shows it selected.
  const categoriesQuery = useCategoryControllerGetAdminTree();
  const categoryOptions = flattenCategoryTree(categoriesQuery.data?.data ?? []);

  const errorCount = ERROR_FIELDS.filter((field) => errors[field]).length;
  const dirtySections = [
    ...SECTIONS.filter((section) =>
      section.fields.some((field) => dirtyFields[field]),
    ).map((section) => section.label),
    ...extraDirtySections,
  ];
  const summary =
    submitCount > 0 && errorCount > 0
      ? f.barErrors(errorCount)
      : !id && dirtySections.length === 0
        ? f.barNew
        : undefined;

  const onFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    // A submit bubbling through a portal (a dialog's own form) is not ours.
    if (event.target !== event.currentTarget) return;
    void handleSubmit(async (values) => {
      const saved = await onSubmit(values, setError, {
        expectedUpdatedAt: stale.token,
        isDirty: ownDirty,
        onSaveError: stale.onSaveError,
      });
      // The carousel went through: what was submitted is the new baseline.
      // The form-level `keepDirtyValues` would otherwise keep the dirty flags
      // — and with them the token this save just replaced.
      if (saved === true) reset(getValues(), { keepDirtyValues: false });
    })(event);
  };

  const fieldA11y = (field: FieldName, hintId?: string) => {
    const describedBy = [hintId, errors[field] ? errorId(field) : undefined]
      .filter(Boolean)
      .join(" ");
    return {
      "aria-invalid": errors[field] ? true : undefined,
      "aria-describedby": describedBy || undefined,
    };
  };

  return (
    <form
      id={FORM_ID}
      onSubmit={onFormSubmit}
      className="flex flex-col gap-4"
      noValidate
    >
      <FormSectionCard title={f.sectionMain}>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="carousel-title" required>
            {f.title}
          </Label>
          <Input
            id="carousel-title"
            aria-required="true"
            maxLength={CAROUSEL_TITLE_MAX_LENGTH}
            {...fieldA11y("title", "carousel-title-hint")}
            {...register("title")}
          />
          <p id="carousel-title-hint" className="text-xs text-muted-foreground">
            {f.titleHint}
          </p>
          <FieldError id={errorId("title")}>{errors.title?.message}</FieldError>
        </div>
        {homePlacement}
      </FormSectionCard>

      <FormSectionCard title={f.source}>
        <Controller
          control={control}
          name="source"
          render={({ field }) => (
            <RadioCardGroup
              aria-label={f.source}
              value={field.value}
              onValueChange={(value) =>
                field.onChange(value as CarouselSourceValue)
              }
              className="md:grid-cols-3"
            >
              {CAROUSEL_SOURCE.map((source) => (
                <RadioCard
                  key={source}
                  value={source}
                  title={f.sourceOptions[source]}
                  description={f.sourceDescriptions[source]}
                  className="data-[state=checked]:bg-primary/6"
                />
              ))}
            </RadioCardGroup>
          )}
        />

        {sourceValue === "CATEGORY" && (
          <div className="flex flex-col gap-1.5 md:max-w-sm">
            <Label htmlFor="carousel-category">{f.category}</Label>
            <select
              id="carousel-category"
              className="h-10 rounded-md border border-input bg-background px-3 text-sm aria-invalid:border-destructive"
              {...fieldA11y("categoryId")}
              {...register("categoryId")}
            >
              <option value="">{f.categoryPlaceholder}</option>
              {categoryOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {`${" ".repeat(option.depth * 2)}${option.name}`}
                </option>
              ))}
            </select>
            <FieldError id={errorId("categoryId")}>
              {errors.categoryId?.message}
            </FieldError>
          </div>
        )}

        {/* «Вибрані вручну» shows every product added — the count does not
            apply there, so it is not asked (its value is kept). */}
        {sourceValue !== "MANUAL" && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="carousel-item-limit">{f.itemLimit}</Label>
            <Controller
              control={control}
              name="itemLimit"
              render={({ field }) => (
                <NumberStepper
                  id="carousel-item-limit"
                  value={field.value ?? ""}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  min={LIMIT_MIN}
                  max={LIMIT_MAX}
                  decreaseLabel={f.stepDown}
                  increaseLabel={f.stepUp}
                  {...fieldA11y("itemLimit", "carousel-item-limit-hint")}
                />
              )}
            />
            <p
              id="carousel-item-limit-hint"
              className="text-xs text-muted-foreground"
            >
              {f.itemLimitHint}
            </p>
            <FieldError id={errorId("itemLimit")}>
              {errors.itemLimit?.message}
            </FieldError>
          </div>
        )}
      </FormSectionCard>

      {renderItemsSection?.(sourceValue)}

      <FormSectionCard title={f.status}>
        <Controller
          control={control}
          name="status"
          render={({ field }) => (
            <SegmentedControl
              aria-label={f.status}
              value={field.value}
              onValueChange={field.onChange}
              options={STATUS_OPTIONS}
            />
          )}
        />

        {statusValue === "SCHEDULED" && (
          <div className="flex flex-col gap-1.5 md:max-w-sm">
            <Label htmlFor="carousel-scheduled-at">{f.scheduledAt}</Label>
            <Input
              id="carousel-scheduled-at"
              type="datetime-local"
              {...fieldA11y("scheduledAt", "carousel-scheduled-at-hint")}
              {...register("scheduledAt")}
            />
            <p
              id="carousel-scheduled-at-hint"
              className="text-xs text-muted-foreground"
            >
              {f.scheduledAtHint}
            </p>
            <FieldError id={errorId("scheduledAt")}>
              {errors.scheduledAt?.message}
            </FieldError>
          </div>
        )}
      </FormSectionCard>

      <FormActionsBar
        variant="sticky"
        dirtySections={dirtySections}
        summary={summary}
        onDiscard={() => {
          reset(undefined, { keepDirtyValues: false });
          onDiscardExtra?.();
        }}
        saveLabel={isPending ? dict.common.saving : submitLabel}
        formId={FORM_ID}
        isSaving={isPending}
        // TASK-2538: the bar's list already names the item-list edits
        // (`extraDirtySections`), so leaving with any of them unsaved asks.
        guardUnsaved
        conflict={stale.panel}
      />
    </form>
  );
}
