"use client";

import { useEffect, useRef, type FormEvent, type ReactNode } from "react";
import {
  Controller,
  useForm,
  useWatch,
  type UseFormSetError,
} from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { slugify } from "@/shared/lib";
import {
  useStaleWriteGuard,
  type StaleWriteFresh,
} from "@/shared/lib/use-stale-write-guard";
import {
  FieldError,
  FormActionsBar,
  FormAlert,
  Input,
  Label,
  Switch,
} from "@/shared/ui";
import { FormSectionCard } from "@/shared/ui/form-section-card";
import {
  ContentImageField,
  useImageUploadField,
  useLibraryFirstUpload,
  useUploadsControllerUploadBrandLogo,
} from "@/features/content-image-upload";
import { MediaPicker } from "@/features/media-picker";
import { dict } from "@/shared/config";
import {
  BRAND_LIMITS,
  brandSchema,
  type BrandFormInput,
  type BrandFormValues,
} from "../model/brand-schema";
import { BrandReadOnly } from "./brand-read-only";

const f = dict.brandForm;
const FORM_ID = "brand-form";

export type BrandFormSetError = UseFormSetError<BrandFormInput>;

/** Edit mode: the version the form is judged against (TASK-2537). */
export interface BrandFormLock {
  /** The brand's `updatedAt` as loaded. */
  current: string;
  /** The brand past the cache, mapped to form values. */
  fetchFresh: () => Promise<StaleWriteFresh<Partial<BrandFormInput>>>;
}

/** What the page's save needs from the lock (TASK-2537). */
export interface BrandSaveLock {
  /** Send as `expectedUpdatedAt`. Empty in create mode. */
  expectedUpdatedAt: string;
  /** Call FIRST in `onError`: `true` — a stale 409, the panel handles it. */
  onSaveError: (error: unknown) => boolean;
}

/** Create mode has no lock: nothing to refetch, never a stale 409. */
const NO_FRESH = () =>
  Promise.reject(new Error("A new brand has no saved version"));

interface BrandFormProps {
  /**
   * Entity id (edit mode). forms.md Rule 2a: the form follows the brand
   * through `values` + `keepDirtyValues` — a refetch refreshes the fields the
   * operator has not touched and keeps the ones they have. A DIFFERENT id
   * re-seeds it whole. Omitted in create mode.
   */
  id?: string;
  defaultValues?: Partial<BrandFormInput>;
  /**
   * Edit mode (TASK-2537): a colleague's save in between is a 409 and the
   * panel in the bar.
   */
  lock?: BrandFormLock;
  /**
   * The page's save. `setError` is how a server refusal lands under its field
   * (TASK-1984, Rule 6b) — hand it to `placeBrandSaveError`.
   */
  onSubmit: (
    values: BrandFormValues,
    setError: BrandFormSetError,
    save: BrandSaveLock,
  ) => void;
  isPending: boolean;
  /** The sticky bar's primary button: «Зберегти» / «Створити бренд». */
  submitLabel?: string;
  /**
   * View-only (TASK-667 template): the same sections, the values as text, no
   * uploader and no save bar. The edit page sets it from `brands:write`.
   * Only `defaultValues` and `aside` are read then.
   */
  readOnly?: boolean;
  /** The side panel (БР5): products, «Змінено», «Технічне». */
  aside?: ReactNode;
  /** Extra controls in the sticky bar before the save (create: «Скасувати»). */
  barActions?: ReactNode;
}

/** Empty form baseline used for create mode and as the merge base in edit mode. */
const EMPTY_VALUES: BrandFormInput = {
  name: "",
  slug: "",
  logo: "",
  isActive: true,
};

type FieldName = keyof BrandFormInput;

/** Section → its fields: drives «Незбережені зміни: …». */
const SECTIONS: readonly { label: string; fields: readonly FieldName[] }[] = [
  { label: f.sectionMain, fields: ["name", "slug"] },
  { label: f.sectionLogo, fields: ["logo"] },
  { label: f.active, fields: ["isActive"] },
];

const errorId = (field: FieldName) => `brand-${field}-error`;

/**
 * The brand form, or — `readOnly`, no `brands:write` — the same sections as
 * text (TASK-667 template, `BrandReadOnly`). Two components, not one with
 * `disabled` branches: the view needs no form state at all.
 */
export function BrandForm({ readOnly = false, ...props }: BrandFormProps) {
  return readOnly ? (
    <BrandReadOnly
      values={{ ...EMPTY_VALUES, ...props.defaultValues }}
      aside={props.aside}
    />
  ) : (
    <EditableBrandForm {...props} />
  );
}

/**
 * Create/edit brand form (wave 198, BrandsProposal БР5–БР9, TASK-1078):
 * «Основне · Логотип · Показувати на сайті» as section cards, the side panel
 * beside them, ONE sticky «Зберегти» that names what is unsaved, errors under
 * the fields with `aria-invalid`, a summary over the form after a failed
 * submit. The logo field keeps all three ways in — a file, the media library
 * (now in the same row) and a link (now folded under «Або посилання на
 * зображення», whose label names the link box itself).
 *
 * The «Сторінка бренду на сайті» and «Пошук: інші написання» sections of the
 * artboard need API fields that do not exist yet (TASK-1080, TASK-1081).
 */
function EditableBrandForm({
  id,
  defaultValues,
  lock,
  onSubmit,
  isPending,
  submitLabel = f.submit,
  aside,
  barActions,
}: Omit<BrandFormProps, "readOnly">) {
  const seed: BrandFormInput = { ...EMPTY_VALUES, ...defaultValues };
  const {
    register,
    control,
    handleSubmit,
    reset,
    setValue,
    setError,
    formState: { errors, dirtyFields, submitCount },
  } = useForm<BrandFormInput, unknown, BrandFormValues>({
    resolver: zodResolver(brandSchema),
    // forms.md Rule 2a in edit mode: follow the brand, keep the edits — so
    // «Залишити мої зміни» (TASK-2537) saves the colleague's values in the
    // fields this operator never touched. Create mode seeds once.
    ...(id ? { values: seed } : { defaultValues: seed }),
    resetOptions: { keepDirtyValues: true },
  });

  // A DIFFERENT brand (the route moved on) starts from its own values —
  // `keepDirtyValues` must not carry the previous one's draft over.
  const seededId = useRef(id);
  useEffect(() => {
    if (seededId.current === id) return;
    seededId.current = id;
    reset(seed, { keepDirtyValues: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Live slug preview: when the slug field is blank, show what the backend would
  // auto-derive from the name (the `slugify` port mirrors the server's
  // `generateSlug`). Pure render-time computation — no state, no side effects.
  const nameValue = useWatch({ control, name: "name" }) ?? "";
  const slugValue = useWatch({ control, name: "slug" }) ?? "";
  const effectiveSlug = slugValue.trim() || slugify(nameValue);

  // TASK-424: the logo field takes a FILE as well as a pasted link. The uploaded
  // URL goes in through `setValue`, so the form remains the only source of truth
  // for the field (docs/conventions/forms.md).
  const logoValue = useWatch({ control, name: "logo" }) ?? "";
  // TASK-2002: into the media library first, the brand route as fallback.
  const logoUpload = useImageUploadField({
    upload: useLibraryFirstUpload(useUploadsControllerUploadBrandLogo()),
    copy: f.logoUpload,
    onUploaded: (url) =>
      setValue("logo", url, { shouldDirty: true, shouldValidate: true }),
  });

  const errorCount = (["name", "slug", "logo"] as const).filter(
    (field) => errors[field],
  ).length;
  const showErrors = submitCount > 0 && errorCount > 0;
  const dirtySections = SECTIONS.filter((section) =>
    section.fields.some((field) => dirtyFields[field]),
  ).map((section) => section.label);

  // TASK-2537: the token is the version the operator started editing; a
  // colleague's save in between is a 409 and the panel in the bar.
  const stale = useStaleWriteGuard<Partial<BrandFormInput>>({
    isDirty: dirtySections.length > 0,
    current: lock?.current ?? "",
    fetchFresh: lock?.fetchFresh ?? NO_FRESH,
    resetTo: (fresh) =>
      reset({ ...EMPTY_VALUES, ...fresh.values }, { keepDirtyValues: false }),
  });

  const onFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    // A submit bubbling through a portal (the media picker's dialog) is not ours.
    if (event.target !== event.currentTarget) return;
    void handleSubmit((values) =>
      onSubmit(values, setError, {
        expectedUpdatedAt: stale.token,
        onSaveError: stale.onSaveError,
      }),
    )(event);
  };

  const fieldA11y = (field: FieldName, hintId?: string) => {
    const describedBy = [errors[field] ? errorId(field) : undefined, hintId]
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
      {showErrors ? <FormAlert>{f.errorSummary(errorCount)}</FormAlert> : null}

      {/* eslint-disable-next-line tailwindcss/no-arbitrary-value -- fixed+fluid column layout has no named grid-cols-N equivalent */}
      <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start lg:gap-6">
        <div className="flex min-w-0 flex-col gap-4">
          <FormSectionCard title={f.sectionMain}>
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="brand-name" required>
                  {f.name}
                </Label>
                <Input
                  id="brand-name"
                  placeholder={f.namePlaceholder}
                  aria-required="true"
                  maxLength={BRAND_LIMITS.name}
                  {...fieldA11y("name")}
                  {...register("name")}
                />
                <FieldError id={errorId("name")}>
                  {errors.name?.message}
                </FieldError>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="brand-slug">{f.slug}</Label>
                <Input
                  id="brand-slug"
                  placeholder={f.slugPlaceholder}
                  maxLength={BRAND_LIMITS.slug}
                  {...fieldA11y(
                    "slug",
                    effectiveSlug ? "brand-slug-hint" : undefined,
                  )}
                  {...register("slug")}
                />
                <FieldError id={errorId("slug")}>
                  {errors.slug?.message}
                </FieldError>
                {!errors.slug && effectiveSlug ? (
                  <p
                    id="brand-slug-hint"
                    className="text-xs text-muted-foreground"
                    data-testid={slugValue ? undefined : "slug-preview"}
                  >
                    {slugValue
                      ? f.slugHint(slugValue)
                      : f.slugPreview(effectiveSlug)}
                  </p>
                ) : null}
              </div>
            </>
          </FormSectionCard>

          <FormSectionCard title={f.sectionLogo}>
            <ContentImageField
              id="brand-logo"
              layout="inline"
              label={f.logo}
              urlPlaceholder={f.logoPlaceholder}
              copy={{
                ...f.logoUpload,
                hint: logoValue.trim() ? f.logoUpload.hint : f.logoHintNew,
              }}
              value={logoValue}
              urlInput={register("logo")}
              onRemove={() =>
                setValue("logo", "", {
                  shouldDirty: true,
                  shouldValidate: true,
                })
              }
              fieldError={errors.logo?.message}
              // TASK-441 — a logo is the picture most likely to be in the
              // library already: brand filter, product cards, the strip.
              picker={
                <MediaPicker
                  onPick={(asset) =>
                    setValue("logo", asset.url, {
                      shouldDirty: true,
                      shouldValidate: true,
                    })
                  }
                />
              }
              {...logoUpload}
            />
          </FormSectionCard>

          <section className="flex items-start justify-between gap-4 rounded-lg border bg-card p-4 shadow-card">
            <div className="flex min-w-0 flex-col gap-0.5">
              <Label htmlFor="brand-active" className="text-sm font-semibold">
                {f.active}
              </Label>
              <p
                id="brand-active-hint"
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
                  id="brand-active"
                  checked={field.value ?? true}
                  onCheckedChange={field.onChange}
                  aria-describedby="brand-active-hint"
                />
              )}
            />
          </section>
        </div>

        {aside ? (
          <aside className="flex min-w-0 flex-col gap-4">{aside}</aside>
        ) : null}
      </div>

      <FormActionsBar
        variant="sticky"
        dirtySections={dirtySections}
        // The form-level `keepDirtyValues` would otherwise keep the edits.
        onDiscard={
          id ? () => reset(undefined, { keepDirtyValues: false }) : undefined
        }
        saveLabel={isPending ? dict.common.saving : submitLabel}
        formId={FORM_ID}
        isSaving={isPending}
        // TASK-2538: leaving a dirty brand asks — the menu, and the create
        // page's «Скасувати», a plain link the click guard catches.
        guardUnsaved
        conflict={stale.panel}
      >
        {barActions}
      </FormActionsBar>
    </form>
  );
}
