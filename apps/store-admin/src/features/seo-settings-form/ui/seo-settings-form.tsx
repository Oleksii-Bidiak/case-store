"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useForm, useWatch, type FieldErrors } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  Callout,
  CollapsibleSection,
  FieldError,
  FormActionsBar,
  Input,
  Label,
  SeoSnippetPreview,
  Textarea,
} from "@/shared/ui";
import { FormSectionCard } from "@/shared/ui/form-section-card";
import { apiErrorMessage, apiErrorStatus, cn } from "@/shared/lib";
import { applyServerFieldErrors } from "@/shared/lib/form-errors";
import { useStaleWriteGuard } from "@/shared/lib/use-stale-write-guard";
import {
  resolveSeoPreviewTitle,
  resolveSeoPreviewDescription,
  resolveEffectiveTitleTemplate,
} from "@/shared/lib/seo";
import { dict, STOREFRONT_HOST } from "@/shared/config";
import {
  getSeoSettingsControllerGetSettingsQueryKey,
  getSeoSettingsControllerGetSettingsQueryOptions,
  useAdminSeoSettingsControllerUpdate,
  type SeoSettingsEntity,
} from "@/entities/seo-settings";
import { useMediaControllerUpload } from "@/entities/media";
import { PERM } from "@/entities/permission";
import { useAuth } from "@/entities/session";
import {
  ContentImageField,
  useImageUploadField,
} from "@/features/content-image-upload";
import { MediaPicker } from "@/features/media-picker";
import {
  SEO_LIMITS,
  SEO_SETTINGS_FIELD_MAP,
  seoSettingsSchema,
  seoSettingsFormValuesToDto,
  mapSettingsToFormValues,
  normalizeSiteVerificationValue,
  parseSameAsLinks,
  type SeoSettingsFormInput,
  type SeoSettingsFormValues,
} from "../model/seo-settings-schema";

/**
 * The form's section anchors — the targets of the page's `FormSectionNav`
 * (TASK-1053, Н2). The page composes the nav; the ids live here, beside the
 * sections they name.
 */
export const SEO_SECTION_IDS = {
  store: "seo-store",
  defaults: "seo-defaults",
  social: "seo-social",
  verification: "seo-verification",
  ai: "seo-ai",
} as const;

type SectionKey = keyof typeof SEO_SECTION_IDS;

/** Which fields each section holds — for «Незбережені зміни» and auto-unfold. */
const SECTION_FIELDS: Record<SectionKey, (keyof SeoSettingsFormInput)[]> = {
  store: ["siteName"],
  defaults: ["defaultMetaTitle", "defaultMetaDescription", "titleTemplate"],
  social: ["defaultOgImage", "additionalSameAsLinks"],
  verification: ["googleSiteVerification", "bingSiteVerification"],
  ai: ["llmsTxtSummary"],
};

const f = dict.seoSettingsForm;

const SECTION_TITLES: Record<SectionKey, string> = {
  store: f.sectionStore,
  defaults: f.sectionDefaults,
  social: f.sectionSocial,
  verification: f.sectionVerification,
  ai: f.sectionAi,
};

type FoldedSection = "social" | "verification" | "ai";

interface SeoSettingsFormProps {
  settings: SeoSettingsEntity;
  /**
   * The store-logo upload, rendered in «Магазин і логотип». A slot because the
   * logo is its own feature with its own multipart routes (TASK-299), not a
   * field of this form. A render prop since TASK-2537: a logo change moves the
   * settings row's `updatedAt`, so the logo hands its answer (the whole row)
   * to `onLogoSaved` — otherwise this form's next save would be refused as
   * stale by the operator's own logo change.
   */
  renderLogo?: (onLogoSaved: (saved: SeoSettingsEntity) => void) => ReactNode;
}

/** `aria-describedby` from the ids that are present. */
function describedBy(...ids: (string | false | undefined)[]) {
  const value = ids.filter(Boolean).join(" ");
  return value || undefined;
}

/** Two versions of the row hold the same values in every field of this form. */
function sameFormFields(a: SeoSettingsFormInput, b: SeoSettingsFormInput) {
  return (Object.keys(a) as (keyof SeoSettingsFormInput)[]).every(
    (name) => a[name] === b[name],
  );
}

/**
 * Singleton SEO-settings form. Follows the fetched entity (forms.md Rule 2a,
 * `values` + `keepDirtyValues`) and submits an upsert: a refetch refreshes the
 * fields the operator has not touched and keeps the ones they have — which is
 * what «Залишити мої зміни» after a stale save (TASK-2537) relies on to carry a
 * colleague's untouched values. Every explicit `reset()` therefore passes
 * `keepDirtyValues: false`, or the form-level option would keep the edits.
 *
 * Every field carries a plain-UA hint (`dict.seoSettingsForm.*Hint`) so a
 * non-technical admin understands what it controls (plan 116's core framing).
 *
 * Wave 198 (TASK-1053, Н2/Н5): five anchored section cards; «Соцмережі»,
 * «Верифікація» and «AI-асистенти» fold to a one-line summary (and unfold by
 * themselves when a field inside has an error — a folded error is a silent
 * «Зберегти»); an empty default title is flagged — a recommendation, not a
 * blocker (TASK-1175); one SERP preview with a switch between the two sample
 * pages; the sticky bar lists the sections with unsaved edits.
 */
export function SeoSettingsForm({
  settings,
  renderLogo,
}: SeoSettingsFormProps) {
  const queryClient = useQueryClient();
  const update = useAdminSeoSettingsControllerUpdate();

  const values = useMemo(() => mapSettingsToFormValues(settings), [settings]);
  const {
    register,
    control,
    handleSubmit,
    reset,
    getValues,
    setValue,
    setError,
    formState: { errors, dirtyFields },
  } = useForm<SeoSettingsFormInput, unknown, SeoSettingsFormValues>({
    resolver: zodResolver(seoSettingsSchema),
    values,
    resetOptions: { keepDirtyValues: true },
  });

  const [sample, setSample] = useState<"named" | "unnamed">("named");
  const [unfolded, setUnfolded] = useState<Record<FoldedSection, boolean>>({
    social: false,
    verification: false,
    ai: false,
  });

  const hasErrorIn = (
    section: SectionKey,
    errs: FieldErrors<SeoSettingsFormInput>,
  ) => SECTION_FIELDS[section].some((name) => errs[name] !== undefined);
  const isOpen = (section: FoldedSection) =>
    unfolded[section] || hasErrorIn(section, errors);

  // Self-referential SERP preview (TASK-268, Design Decision 4), in the REAL
  // tier order since TASK-552. This form edits the site-wide defaults, which
  // since TASK-432 are the LAST resort (own → derived → default): a page with a
  // name of its own never falls through to them. Feeding the defaults in as the
  // sample page's own title — what stood here — showed the owner that the
  // default wins over every product name, i.e. the pre-TASK-432 behaviour.
  //
  // So there are two samples, each honest about its tier:
  //   - a NAMED page (a product with no SEO fields): name + template, tier
  //     "derived" — the default is passed in and correctly loses;
  //   - an UNNAMED page (no SEO fields, no content — e.g. a bare listing): the
  //     only place the defaults actually surface, tier "default" (or "empty"
  //     while they are blank).
  // TASK-1053: one preview card, the two samples behind a switch.
  const live = useWatch({ control });

  // TASK-1984 (Rule 5d): the DTO's @MaxLength(500) on the OG image link, set on
  // the input itself — `ContentImageField`'s `urlInputProps` has no `maxLength`.
  const ogImageRegistration = register("defaultOgImage");
  const ogImageInput = {
    ...ogImageRegistration,
    ref: (element: HTMLInputElement | null) => {
      ogImageRegistration.ref(element);
      if (element) element.maxLength = SEO_LIMITS.ogImage;
    },
  };

  // TASK-2002: the default social-card image takes a file and a library pick
  // as well as a link, like the product OG. The settings have no image route
  // of their own (the logo's is a different field), so the file goes into the
  // media library and the uploader is offered only with `media:write`.
  const { can } = useAuth();
  const ogImageUpload = useImageUploadField({
    upload: useMediaControllerUpload(),
    copy: dict.seoFields.ogImageUpload,
    onUploaded: (url) =>
      setValue("defaultOgImage", url, {
        shouldDirty: true,
        shouldValidate: true,
      }),
  });

  const defaultMetaTitleValue = live.defaultMetaTitle ?? "";
  const defaultMetaDescriptionValue = live.defaultMetaDescription ?? "";
  // TASK-433: the brand half of the `%s | …` template now follows the store name
  // being typed above, so the preview shows the rename as it happens. `dict.brand`
  // stays as the fallback for a blank field — it is the same constant the
  // storefront falls back to (`SITE_NAME`) when `SeoSettings.siteName` is null.
  const titleTemplate = resolveEffectiveTitleTemplate(
    live.titleTemplate,
    (live.siteName ?? "").trim() || dict.brand,
  );
  const namedTitle = resolveSeoPreviewTitle({
    contentName: dict.seoSnippetPreview.samplePageName,
    defaultTitle: defaultMetaTitleValue,
    titleTemplate,
  });
  const namedDescription = resolveSeoPreviewDescription({
    contentDescription: dict.seoSnippetPreview.samplePageDescription,
    defaultDescription: defaultMetaDescriptionValue,
  });
  const unnamedTitle = resolveSeoPreviewTitle({
    defaultTitle: defaultMetaTitleValue,
    titleTemplate,
  });
  const unnamedDescription = resolveSeoPreviewDescription({
    defaultDescription: defaultMetaDescriptionValue,
  });

  // TASK-1175 (UI part): an empty default title is worth a warning — the
  // storefront's home page would carry the bare store name in Google.
  const titleEmpty = !defaultMetaTitleValue.trim();

  const dirtySections = (Object.keys(SECTION_FIELDS) as SectionKey[])
    .filter((section) =>
      SECTION_FIELDS[section].some((name) => dirtyFields[name]),
    )
    .map((section) => SECTION_TITLES[section]);

  // TASK-2537: the save carries the version the operator started editing; a
  // colleague's save in between is a 409 and the panel in the bar. `snapshot`
  // keeps the values of that version, which the logo rebase below compares.
  const stale = useStaleWriteGuard<SeoSettingsFormInput>({
    isDirty: dirtySections.length > 0,
    current: settings.updatedAt,
    snapshot: values,
    fetchFresh: async () => {
      const response = await queryClient.fetchQuery({
        ...getSeoSettingsControllerGetSettingsQueryOptions(),
        staleTime: 0,
      });
      return {
        version: response.data.updatedAt,
        values: mapSettingsToFormValues(response.data),
      };
    },
    resetTo: (fresh) => reset(fresh.values, { keepDirtyValues: false }),
  });

  /**
   * The operator's own logo change moved the row's `updatedAt` (the logo has
   * no lock of its own). The logo feature has already written the row into
   * the cache; here the held token follows it — but only when this form's
   * fields are still the version the draft started from. If they differ, a
   * colleague's save rode along in the logo's answer, and the next «Зберегти»
   * must still be refused rather than overwrite it. (The logo calls the
   * latest `onSaved` it was rendered with, so `base` is read at settle time.)
   */
  const { base: staleBase, rebaseAfterSave } = stale;
  const onLogoSaved = useCallback(
    (saved: SeoSettingsEntity) => {
      const savedValues = mapSettingsToFormValues(saved);
      if (sameFormFields(savedValues, staleBase)) {
        rebaseAfterSave(saved.updatedAt, savedValues);
      }
    },
    [staleBase, rebaseAfterSave],
  );

  // Visible half of plan 146 Design Decision 1: on blur a pasted full
  // <meta> tag is replaced in the input by the extracted token, so the owner
  // sees their paste was "understood". The DTO mapper re-normalizes on submit
  // for the paste-then-immediately-save path that skips blur.
  const normalizeVerificationField = (
    field: "googleSiteVerification" | "bingSiteVerification",
    raw: string,
  ) => {
    const normalized = normalizeSiteVerificationValue(raw);
    if (normalized !== raw) {
      setValue(field, normalized, { shouldValidate: true, shouldDirty: true });
    }
  };

  const onSubmit = (parsed: SeoSettingsFormValues) => {
    const submitted = getValues();
    update.mutate(
      {
        data: {
          ...seoSettingsFormValuesToDto(parsed),
          expectedUpdatedAt: stale.token,
        },
      },
      {
        onSuccess: (response) => {
          // What was saved is the new baseline: the bar empties and
          // «Скасувати зміни» returns here.
          reset(submitted, { keepDirtyValues: false });
          // The saved row straight into the cache: the lock token must move
          // before any refetch, or an edit begun in between would be judged
          // against the version this very save replaced.
          queryClient.setQueryData(
            getSeoSettingsControllerGetSettingsQueryKey(),
            response,
          );
          rebaseAfterSave(response.data.updatedAt);
          toast.success(dict.seoSettings.toastUpdated);
        },
        onError: (error) => {
          // A colleague saved first: the panel in the bar, not a toast.
          if (stale.onSaveError(error)) return;
          // TASK-1984 Rule 6b: a 400 lands under the field it is about (a
          // folded section unfolds by itself); only the remainder is a toast.
          if (apiErrorStatus(error) === 400) {
            const { mapped, unmapped } = applyServerFieldErrors(
              error,
              setError,
              SEO_SETTINGS_FIELD_MAP,
            );
            if (mapped.length > 0 && unmapped.length === 0) return;
            toast.error(
              apiErrorMessage(error) ?? dict.seoSettings.toastUpdateFailed,
            );
            return;
          }
          toast.error(dict.seoSettings.toastUpdateFailed);
        },
      },
    );
  };

  const errorText = (name: keyof SeoSettingsFormInput) => errors[name]?.message;

  const sameAsCount = parseSameAsLinks(live.additionalSameAsLinks ?? "").length;

  return (
    <form
      onSubmit={handleSubmit(onSubmit)}
      className="flex flex-col gap-4"
      noValidate
    >
      {/* Store name (TASK-433) — deliberately the FIRST field: it is the name
          every title and template below is built from, and it is the field the
          owner comes to this page looking for. The logo caveat is its own
          paragraph rather than a clause in the hint, because an owner who
          renames the shop here WILL expect the header lettering to follow. */}
      <FormSectionCard id={SEO_SECTION_IDS.store} title={f.sectionStore}>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seo-site-name">{f.siteName}</Label>
          <Input
            id="seo-site-name"
            maxLength={SEO_LIMITS.siteName}
            placeholder={f.siteNamePlaceholder(dict.brand)}
            aria-invalid={errors.siteName ? true : undefined}
            aria-describedby={describedBy(
              errors.siteName && "seo-site-name-error",
              "seo-site-name-hint",
            )}
            {...register("siteName")}
          />
          <FieldError id="seo-site-name-error">
            {errorText("siteName")}
          </FieldError>
          <p id="seo-site-name-hint" className="text-xs text-muted-foreground">
            {f.siteNameHint}
          </p>
          <p className="text-xs text-muted-foreground">{f.siteNameLogoNote}</p>
        </div>
        {renderLogo?.(onLogoSaved)}
      </FormSectionCard>

      <FormSectionCard id={SEO_SECTION_IDS.defaults} title={f.sectionDefaults}>
        {titleEmpty ? (
          <Callout variant="warning">{f.emptyTitleWarning}</Callout>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seo-default-title">{f.defaultMetaTitle}</Label>
          <Input
            id="seo-default-title"
            maxLength={SEO_LIMITS.defaultMetaTitle}
            className="scroll-mt-4"
            placeholder={f.defaultMetaTitlePlaceholder}
            aria-invalid={
              titleEmpty || errors.defaultMetaTitle ? true : undefined
            }
            aria-describedby={describedBy(
              errors.defaultMetaTitle && "seo-default-title-error",
              titleEmpty && "seo-default-title-recommendation",
              "seo-default-title-hint",
            )}
            {...register("defaultMetaTitle")}
          />
          <FieldError id="seo-default-title-error">
            {errorText("defaultMetaTitle")}
          </FieldError>
          {titleEmpty ? (
            <p
              id="seo-default-title-recommendation"
              className="text-xs text-destructive"
            >
              {f.emptyTitleRecommendation}
            </p>
          ) : null}
          <p
            id="seo-default-title-hint"
            className="text-xs text-muted-foreground"
          >
            {f.defaultMetaTitleHint}
          </p>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seo-default-description">
            {f.defaultMetaDescription}
          </Label>
          <Textarea
            id="seo-default-description"
            maxLength={SEO_LIMITS.defaultMetaDescription}
            rows={3}
            placeholder={f.defaultMetaDescriptionPlaceholder}
            aria-invalid={errors.defaultMetaDescription ? true : undefined}
            aria-describedby={describedBy(
              errors.defaultMetaDescription && "seo-default-description-error",
              "seo-default-description-hint",
            )}
            {...register("defaultMetaDescription")}
          />
          <FieldError id="seo-default-description-error">
            {errorText("defaultMetaDescription")}
          </FieldError>
          <p
            id="seo-default-description-hint"
            className="text-xs text-muted-foreground"
          >
            {f.defaultMetaDescriptionHint}
          </p>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seo-title-template">{f.titleTemplate}</Label>
          <Input
            id="seo-title-template"
            maxLength={SEO_LIMITS.titleTemplate}
            placeholder={f.titleTemplatePlaceholder}
            aria-invalid={errors.titleTemplate ? true : undefined}
            aria-describedby={describedBy(
              errors.titleTemplate && "seo-title-template-error",
              "seo-title-template-hint",
            )}
            {...register("titleTemplate")}
          />
          <FieldError id="seo-title-template-error">
            {errorText("titleTemplate")}
          </FieldError>
          <p
            id="seo-title-template-hint"
            className="text-xs text-muted-foreground"
          >
            {f.titleTemplateHint}
          </p>
        </div>

        {/* One SERP preview, two samples in the real tier order (TASK-552):
            a page that has a name — the defaults lose to it — and one that has
            none, the only place the defaults above actually show up. */}
        <div className="flex flex-col gap-2 rounded-md border border-border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-muted-foreground">
              {f.previewHeading}
            </p>
            <div
              role="group"
              aria-label={f.previewSampleAria}
              className="inline-flex rounded-md bg-muted p-0.5"
            >
              {(
                [
                  ["named", f.previewNamedHeading],
                  ["unnamed", f.previewUnnamedHeading],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={sample === value}
                  onClick={() => setSample(value)}
                  className={cn(
                    "rounded-sm px-2.5 py-1 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                    sample === value
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {sample === "named" ? (
            <div
              className="flex flex-col gap-1.5"
              data-testid="seo-preview-named"
            >
              <SeoSnippetPreview
                title={namedTitle.text}
                titleTier={namedTitle.tier}
                description={namedDescription.text || undefined}
                descriptionTier={namedDescription.tier}
                url={`${STOREFRONT_HOST} › …`}
                // The sample has no SEO fields of its own; the counters measure
                // what Google would get, so a template that bloats every title
                // shows up red here.
                rawTitleLength={namedTitle.text.length}
                rawDescriptionLength={namedDescription.text.length}
              />
              <p className="text-xs text-muted-foreground">
                {f.previewNamedNote(dict.seoSnippetPreview.samplePageName)}
              </p>
            </div>
          ) : (
            <div
              className="flex flex-col gap-1.5"
              data-testid="seo-preview-unnamed"
            >
              <SeoSnippetPreview
                title={unnamedTitle.text}
                titleTier={unnamedTitle.tier}
                description={unnamedDescription.text || undefined}
                descriptionTier={unnamedDescription.tier}
                url={`${STOREFRONT_HOST} › …`}
                rawTitleLength={defaultMetaTitleValue.trim().length}
                rawDescriptionLength={defaultMetaDescriptionValue.trim().length}
              />
              <p className="text-xs text-muted-foreground">
                {f.previewUnnamedNote}
              </p>
            </div>
          )}
        </div>
      </FormSectionCard>

      <CollapsibleSection
        id={SEO_SECTION_IDS.social}
        title={f.sectionSocial}
        open={isOpen("social")}
        onOpenChange={(open) =>
          setUnfolded((prev) => ({ ...prev, social: open }))
        }
        summary={
          <>
            <span>
              {(live.defaultOgImage ?? "").trim()
                ? f.summaryOgSet
                : f.summaryOgUnset}
            </span>
            {" · "}
            <span>{f.summarySameAs(sameAsCount)}</span>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <ContentImageField
              id="seo-og-image"
              label={f.defaultOgImage}
              urlPlaceholder={f.defaultOgImagePlaceholder(STOREFRONT_HOST)}
              copy={dict.seoFields.ogImageUpload}
              value={live.defaultOgImage ?? ""}
              urlInput={ogImageInput}
              // The hint and the `FieldError` below keep their ids, so the
              // error is rendered there and not passed as `fieldError`.
              urlInputProps={{
                // `maxLength` is set on the element by `ogImageInput`'s ref:
                // `ContentImageField` does not pass it through here.
                type: "url",
                "aria-invalid": errors.defaultOgImage ? true : undefined,
                "aria-describedby": describedBy(
                  errors.defaultOgImage && "seo-og-image-error",
                  "seo-og-image-hint",
                ),
              }}
              onRemove={() =>
                setValue("defaultOgImage", "", {
                  shouldDirty: true,
                  shouldValidate: true,
                })
              }
              canUpload={can(PERM.mediaWrite)}
              picker={
                <MediaPicker
                  ariaLabel={dict.seoFields.ogImagePickerAria}
                  onPick={(asset) =>
                    setValue("defaultOgImage", asset.url, {
                      shouldDirty: true,
                      shouldValidate: true,
                    })
                  }
                />
              }
              {...ogImageUpload}
            />
            <FieldError id="seo-og-image-error">
              {errorText("defaultOgImage")}
            </FieldError>
            <p id="seo-og-image-hint" className="text-xs text-muted-foreground">
              {f.defaultOgImageHint}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="seo-sameas-links">{f.additionalSameAsLinks}</Label>
            <Textarea
              id="seo-sameas-links"
              rows={4}
              placeholder={f.additionalSameAsLinksPlaceholder}
              aria-invalid={errors.additionalSameAsLinks ? true : undefined}
              aria-describedby={describedBy(
                errors.additionalSameAsLinks && "seo-sameas-links-error",
                "seo-sameas-links-hint",
              )}
              {...register("additionalSameAsLinks")}
            />
            <FieldError id="seo-sameas-links-error">
              {errorText("additionalSameAsLinks")}
            </FieldError>
            <p
              id="seo-sameas-links-hint"
              className="text-xs text-muted-foreground"
            >
              {f.additionalSameAsLinksHint}
            </p>
          </div>
        </div>
      </CollapsibleSection>

      {/* Search-console ownership verification (TASK-280) */}
      <CollapsibleSection
        id={SEO_SECTION_IDS.verification}
        title={f.sectionVerification}
        open={isOpen("verification")}
        onOpenChange={(open) =>
          setUnfolded((prev) => ({ ...prev, verification: open }))
        }
        summary={
          <>
            <span>
              {(live.googleSiteVerification ?? "").trim()
                ? f.summaryGoogleSet
                : f.summaryGoogleUnset}
            </span>
            {" · "}
            <span>
              {(live.bingSiteVerification ?? "").trim()
                ? f.summaryBingSet
                : f.summaryBingUnset}
            </span>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="seo-google-verification">
              {f.googleSiteVerification}
            </Label>
            <Input
              id="seo-google-verification"
              placeholder={f.googleSiteVerificationPlaceholder}
              aria-invalid={errors.googleSiteVerification ? true : undefined}
              aria-describedby={describedBy(
                errors.googleSiteVerification &&
                  "seo-google-verification-error",
                "seo-google-verification-hint",
              )}
              {...register("googleSiteVerification", {
                onBlur: (event: React.FocusEvent<HTMLInputElement>) =>
                  normalizeVerificationField(
                    "googleSiteVerification",
                    event.target.value,
                  ),
              })}
            />
            <FieldError id="seo-google-verification-error">
              {errorText("googleSiteVerification")}
            </FieldError>
            <p
              id="seo-google-verification-hint"
              className="text-xs text-muted-foreground"
            >
              {f.googleSiteVerificationHint}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="seo-bing-verification">
              {f.bingSiteVerification}
            </Label>
            <Input
              id="seo-bing-verification"
              placeholder={f.bingSiteVerificationPlaceholder}
              aria-invalid={errors.bingSiteVerification ? true : undefined}
              aria-describedby={describedBy(
                errors.bingSiteVerification && "seo-bing-verification-error",
                "seo-bing-verification-hint",
              )}
              {...register("bingSiteVerification", {
                onBlur: (event: React.FocusEvent<HTMLInputElement>) =>
                  normalizeVerificationField(
                    "bingSiteVerification",
                    event.target.value,
                  ),
              })}
            />
            <FieldError id="seo-bing-verification-error">
              {errorText("bingSiteVerification")}
            </FieldError>
            <p
              id="seo-bing-verification-hint"
              className="text-xs text-muted-foreground"
            >
              {f.bingSiteVerificationHint}
            </p>
          </div>
        </div>
      </CollapsibleSection>

      {/* llms.txt summary */}
      <CollapsibleSection
        id={SEO_SECTION_IDS.ai}
        title={f.sectionAi}
        open={isOpen("ai")}
        onOpenChange={(open) => setUnfolded((prev) => ({ ...prev, ai: open }))}
        summary={
          <span>
            {(live.llmsTxtSummary ?? "").trim()
              ? f.summaryLlmsCustom
              : f.summaryLlmsDefault}
          </span>
        }
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="seo-llms-summary">{f.llmsTxtSummary}</Label>
          <Textarea
            id="seo-llms-summary"
            maxLength={SEO_LIMITS.llmsTxtSummary}
            rows={3}
            placeholder={f.llmsTxtSummaryPlaceholder}
            aria-invalid={errors.llmsTxtSummary ? true : undefined}
            aria-describedby={describedBy(
              errors.llmsTxtSummary && "seo-llms-summary-error",
              "seo-llms-summary-hint",
            )}
            {...register("llmsTxtSummary")}
          />
          <FieldError id="seo-llms-summary-error">
            {errorText("llmsTxtSummary")}
          </FieldError>
          <p
            id="seo-llms-summary-hint"
            className="text-xs text-muted-foreground"
          >
            {f.llmsTxtSummaryHint}
          </p>
        </div>
      </CollapsibleSection>

      {/*
        The site-wide "hide from search engines" checkbox used to live here and
        was REMOVED (TASK-307). It was a loaded gun pointed at the live store: one
        misclick took the whole shop out of Google, the damage took weeks to undo,
        and the form's own hint text had to warn about it in red — a sure sign the
        control should not have existed. It also did not work well enough to be
        worth the risk, since it only emitted a `robots.txt` disallow, which asks
        well-behaved crawlers not to look and cannot un-index URLs Google already
        holds.

        Keeping a test deployment out of search is a property of the ENVIRONMENT,
        not something an operator should toggle at runtime, so it now lives in the
        proxy: Caddyfile.staging puts staging behind basic auth and sends
        `X-Robots-Tag: noindex`. A password stops everyone, including crawlers.

        The `noindexSite` column and the storefront's robots.ts handling remain as
        a deliberate emergency kill switch — flipping it now needs a database
        write, which is the right amount of friction for an action this
        destructive. The operator-facing explanation lives in
        docs/admin-guide.md, §18 «SEO-налаштування» → «Куди подівся перемикач
        „Приховати сайт від пошукових систем“».
      */}

      <FormActionsBar
        variant="sticky"
        dirtySections={dirtySections}
        // The form-level `keepDirtyValues` would otherwise keep the edits.
        onDiscard={() => reset(undefined, { keepDirtyValues: false })}
        saveLabel={update.isPending ? dict.common.saving : f.submit}
        isSaving={update.isPending}
        guardUnsaved
        conflict={stale.panel}
      />
    </form>
  );
}
