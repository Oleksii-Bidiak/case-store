"use client";

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  Controller,
  useForm,
  useWatch,
  type UseFormSetError,
} from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  flattenAdminCategoryTree,
  useCategoryControllerGetAdminTree,
} from "@/entities/category";
import { descendantsOf } from "@/shared/lib/sortable-tree";
import { useSeoSettingsControllerGetSettings } from "@/entities/seo-settings";
import { slugify } from "@/shared/lib";
import {
  useStaleWriteGuard,
  type StaleWriteFresh,
} from "@/shared/lib/use-stale-write-guard";
import {
  parseKeywords,
  resolveSeoPreviewTitle,
  resolveSeoPreviewDescription,
  resolveEffectiveTitleTemplate,
  resolvePreviewSiteName,
} from "@/shared/lib/seo";
import {
  CollapsibleSection,
  FieldError,
  FormActionsBar,
  FormSectionNav,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SeoSnippetPreview,
  Switch,
  Textarea,
  type FormSection,
} from "@/shared/ui";
import {
  ContentImageField,
  useImageUploadField,
  useLibraryFirstUpload,
  useUploadsControllerUploadCategoryImage,
} from "@/features/content-image-upload";
import { MediaPicker } from "@/features/media-picker";
import {
  CategoryIconPicker,
  CategoryIconPreview,
  buildIconPreviewRows,
  usedRootIcons,
} from "@/features/category-icon-picker";
import { dict, STOREFRONT_HOST } from "@/shared/config";
import {
  META_DESCRIPTION_MAX_LENGTH,
  META_TITLE_MAX_LENGTH,
} from "@/shared/lib/seo-fields-schema";
import {
  CATEGORY_LIMITS,
  categorySchema,
  type CategoryFormInput,
  type CategoryFormValues,
} from "../model/category-schema";

const f = dict.categoryForm;
const ROOT_OPTION = "__root__";
const FORM_ID = "category-form";

/** Section anchors of the form's index (FormSectionNav). */
export const CATEGORY_SECTION_IDS = {
  main: "category-section-main",
  image: "category-section-image",
  seo: "category-section-seo",
} as const;

/** Which form fields belong to which section — drives the dirty / error dots. */
const MAIN_FIELDS = [
  "name",
  "slug",
  "description",
  "parentId",
  "icon",
  "isActive",
] as const;
const IMAGE_FIELDS = ["image"] as const;
const SEO_FIELDS = [
  "metaTitle",
  "metaDescription",
  "keywords",
  "ogImage",
] as const;

/** A section the host page slots between «Зображення» and SEO (edit mode). */
export interface CategoryFormExtraSection {
  /** The id of the section element inside `node` — the index anchor. */
  id: string;
  label: string;
  node: ReactNode;
}

/** Edit mode: the version the form is judged against (TASK-2537). */
export interface CategoryFormLock {
  /** The category's `updatedAt` as loaded. */
  current: string;
  /** The category past the cache, mapped to form values. */
  fetchFresh: () => Promise<StaleWriteFresh<Partial<CategoryFormInput>>>;
}

/** What the page's save needs from the lock (TASK-2537). */
export interface CategorySaveLock {
  /** Send as `expectedUpdatedAt`. Empty in create mode. */
  expectedUpdatedAt: string;
  /**
   * The category's OWN fields changed (TASK-2706) — the host's sections are
   * not counted. A page that saves them alone skips the category's write.
   */
  isDirty: boolean;
  /**
   * Call FIRST when the category's write fails: `true` — a stale 409, the
   * panel in the bar handles it (no toast, no field error).
   */
  onSaveError: (error: unknown) => boolean;
}

/** Create mode has no lock: nothing to refetch, never a stale 409. */
const NO_FRESH = () =>
  Promise.reject(new Error("A new category has no saved version"));

interface CategoryFormProps {
  /**
   * Entity id (edit mode). forms.md Rule 2a: the form follows the category
   * through `values` + `keepDirtyValues` — a refetch refreshes the fields the
   * operator has not touched and keeps the ones they have. A DIFFERENT id
   * re-seeds it whole. Omitted in create mode.
   */
  id?: string;
  defaultValues?: Partial<CategoryFormInput>;
  /**
   * Edit mode (TASK-2537): a colleague's save of the category in between is a
   * 409 and the panel in the bar. The add-on template carries its own token.
   */
  lock?: CategoryFormLock;
  /**
   * The form's one «Зберегти». May return a promise: resolving to `true`
   * means everything saved and the form is clean again — it takes the
   * submitted values as its new baseline.
   */
  onSubmit: (
    values: CategoryFormValues,
    /** Puts a server refusal under its field (TASK-1984, Rule 6b) — hand it
     *  to `placeCategorySaveError`. Opens the SEO block for its fields. */
    setError: CategoryFormSetError,
    save: CategorySaveLock,
  ) => void | Promise<boolean | void>;
  isPending: boolean;
  submitLabel?: string;
  /** Current category id (edit mode) — excluded from the parent options so a
   *  category cannot be set as its own parent. */
  excludeParentId?: string;
  /** Sections owned by other features (characteristics, add-on services). */
  extraSections?: readonly CategoryFormExtraSection[];
  /** Labels of extra sections with unsaved edits — for the sticky bar. */
  extraDirtySections?: readonly string[];
  /** «Скасувати зміни» for the extra sections. */
  onDiscardExtra?: () => void;
}

/** Empty form baseline used for create mode and as the merge base in edit mode. */
const EMPTY_VALUES: CategoryFormInput = {
  name: "",
  slug: "",
  description: "",
  image: "",
  parentId: "",
  icon: "",
  isActive: true,
  metaTitle: "",
  metaDescription: "",
  keywords: "",
  ogImage: "",
};

const errorId = (field: string) => `category-${field}-error`;

export type CategoryFormSetError = UseFormSetError<CategoryFormInput>;

/**
 * Reusable create/edit category form — sectioned since wave 198
 * (CategoriesProposal КТ5): an index on the left, «Основне», «Зображення», the
 * host's extra sections, then «SEO і соцмережі» folded to a summary on an
 * existing category, and ONE sticky «Зберегти» that names what is unsaved.
 *
 * The parent selector lists existing categories (minus the category being
 * edited and its subtree) plus a "Root (no parent)" option mapped to an empty
 * parentId.
 */
export function CategoryForm({
  id,
  defaultValues,
  lock,
  onSubmit,
  isPending,
  submitLabel = f.submit,
  excludeParentId,
  extraSections = [],
  extraDirtySections = [],
  onDiscardExtra,
}: CategoryFormProps) {
  const seed: CategoryFormInput = { ...EMPTY_VALUES, ...defaultValues };
  const {
    register,
    control,
    handleSubmit,
    reset,
    getValues,
    setValue,
    setError,
    formState: { errors, dirtyFields },
  } = useForm<CategoryFormInput, unknown, CategoryFormValues>({
    resolver: zodResolver(categorySchema),
    // forms.md Rule 2a in edit mode: follow the category, keep the edits — so
    // «Залишити мої зміни» (TASK-2537) saves the colleague's values in the
    // fields this operator never touched. RHF re-applies `values` only when
    // they DIFFER (deep-equal), so a re-render with the same data — the
    // TASK-149 case — leaves an in-progress parent pick alone. Create mode
    // seeds once.
    ...(id ? { values: seed } : { defaultValues: seed }),
    resetOptions: { keepDirtyValues: true },
  });

  // A DIFFERENT category (the route moved on) starts from its own values —
  // `keepDirtyValues` must not carry the previous one's draft over.
  const seededId = useRef(id);
  useEffect(() => {
    if (seededId.current === id) return;
    seededId.current = id;
    reset(seed, { keepDirtyValues: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // TASK-291 (§3.11 / §7.6.3): the parent <Select> is the WCAG 2.2 SC 2.5.7
  // non-dragging fallback and the no-JS fallback, so it is KEPT — but it is fed
  // from the COMPLETE admin tree, not from the 100-row-capped flat admin list.
  // A capped page is a PARTIAL graph: a descendant beyond the cap is simply
  // absent, so a descendant-exclusion computed over it silently UNDER-excludes
  // (and a legitimate parent may not be selectable at all). Options are indented
  // by their tree depth, and SELF *plus all descendants* are excluded.
  const categoriesQuery = useCategoryControllerGetAdminTree();
  const treeItems = useMemo(
    () => flattenAdminCategoryTree(categoriesQuery.data?.data),
    [categoriesQuery.data],
  );
  const parentOptions = useMemo(() => {
    if (!excludeParentId) return treeItems;
    const excluded = descendantsOf(treeItems, excludeParentId);
    return treeItems.filter(
      (item) => item.id !== excludeParentId && !excluded.has(item.id),
    );
  }, [treeItems, excludeParentId]);

  // КТ5: what switching «Показувати на сайті» off takes along — counted from
  // the tree already in memory; a new category has nothing to count yet.
  const visibilityHint = useMemo(() => {
    const self = id ? treeItems.find((item) => item.id === id) : undefined;
    if (!self) return f.hideConsequenceGeneric;
    return f.hideConsequence(
      descendantsOf(treeItems, self.id).size,
      self.subtreeProductCount,
    );
  }, [id, treeItems]);

  // TASK-424: the image field takes a FILE as well as a pasted link. The
  // uploaded URL is written through `setValue` — the form stays the single source
  // of truth for the field, so no local copy can disagree with an id-keyed
  // `reset()` (docs/conventions/forms.md).
  const imageValue = useWatch({ control, name: "image" }) ?? "";
  // TASK-2002: into the media library first, the category route as fallback.
  const imageUpload = useImageUploadField({
    upload: useLibraryFirstUpload(useUploadsControllerUploadCategoryImage()),
    copy: f.imageUpload,
    onUploaded: (url) =>
      setValue("image", url, { shouldDirty: true, shouldValidate: true }),
  });

  // TASK-728: the social-card image gets the same three paths as the tile
  // above — a file, a library pick, a link — through the same route choice
  // (TASK-2002: the library, else the form's own `categories:write` route), and
  // is written through `setValue` for the same reason. Its own mutation
  // instance, so one field's spinner never shows on the other.
  const ogImageValue = useWatch({ control, name: "ogImage" }) ?? "";
  const ogImageUpload = useImageUploadField({
    upload: useLibraryFirstUpload(useUploadsControllerUploadCategoryImage()),
    copy: dict.seoFields.ogImageUpload,
    onUploaded: (url) =>
      setValue("ogImage", url, { shouldDirty: true, shouldValidate: true }),
  });
  // TASK-1984 (Rule 5d): the DTO's cap set on the link input itself —
  // `ContentImageField`'s `urlInputProps` has no `maxLength`.
  const ogImageRegistration = register("ogImage");
  const ogImageInput = {
    ...ogImageRegistration,
    ref: (element: HTMLInputElement | null) => {
      ogImageRegistration.ref(element);
      if (element) element.maxLength = CATEGORY_LIMITS.ogImage;
    },
  };

  // Live SERP preview (TASK-268): resolve the exact title/description the
  // storefront would render for this category page through the same three-tier
  // precedence.
  const nameValue = useWatch({ control, name: "name" }) ?? "";

  // TASK-1956: the icon field — the «used» hint and the live preview read the
  // admin tree already loaded for the parent Select (no extra request).
  const iconValue = useWatch({ control, name: "icon" }) ?? "";
  const parentValue = useWatch({ control, name: "parentId" }) ?? "";
  const isRoot = !parentValue;
  const usedIcons = useMemo(
    () => usedRootIcons(treeItems, id),
    [treeItems, id],
  );
  const iconPreviewRows = buildIconPreviewRows({
    items: treeItems,
    editedId: id,
    parentId: parentValue,
    name: nameValue,
    icon: iconValue,
    fallbackName: f.icon.previewNewName,
  });

  const descriptionValue = useWatch({ control, name: "description" }) ?? "";
  const metaTitleValue = useWatch({ control, name: "metaTitle" }) ?? "";
  const metaDescriptionValue =
    useWatch({ control, name: "metaDescription" }) ?? "";
  const keywordsValue = useWatch({ control, name: "keywords" }) ?? "";
  const seoSettings = useSeoSettingsControllerGetSettings().data?.data;
  const previewTitle = resolveSeoPreviewTitle({
    entityTitle: metaTitleValue,
    defaultTitle: seoSettings?.defaultMetaTitle,
    contentName: nameValue,
    titleTemplate: resolveEffectiveTitleTemplate(
      seoSettings?.titleTemplate,
      resolvePreviewSiteName(seoSettings),
    ),
  });
  const previewDescription = resolveSeoPreviewDescription({
    entityDescription: metaDescriptionValue,
    defaultDescription: seoSettings?.defaultMetaDescription,
    contentDescription: descriptionValue,
  });
  // A category's public listing is /products?categoryId=…; the breadcrumb shows
  // a readable slug (create mode has no real slug yet → placeholder).
  const previewSlug = nameValue.trim()
    ? slugify(nameValue)
    : dict.seoSnippetPreview.newCategorySlug;

  // SEO folds on an EXISTING category (most edits never touch it) and is open
  // on a new one, where there is nothing to summarise yet. An invalid field
  // inside forces it open — an error nobody can see is a dead «Зберегти».
  const [seoOpen, setSeoOpen] = useState(!id);
  const seoHasError = SEO_FIELDS.some((field) => errors[field]);

  const dirtyIn = (fields: readonly (keyof CategoryFormInput)[]) =>
    fields.some((field) => dirtyFields[field]);
  const errorIn = (fields: readonly (keyof CategoryFormInput)[]) =>
    fields.some((field) => errors[field]);

  const ownSections = [
    {
      id: CATEGORY_SECTION_IDS.main,
      label: f.sectionMain,
      dirty: dirtyIn(MAIN_FIELDS),
      error: errorIn(MAIN_FIELDS),
    },
    {
      id: CATEGORY_SECTION_IDS.image,
      label: f.sectionImage,
      dirty: dirtyIn(IMAGE_FIELDS),
      error: errorIn(IMAGE_FIELDS),
    },
  ];
  const seoSection = {
    id: CATEGORY_SECTION_IDS.seo,
    label: f.sectionSeo,
    dirty: dirtyIn(SEO_FIELDS),
    error: seoHasError,
  };
  const allSections = [
    ...ownSections,
    ...extraSections.map((section) => ({
      id: section.id,
      label: section.label,
      dirty: extraDirtySections.includes(section.label),
      error: false,
    })),
    seoSection,
  ];

  const navSections: FormSection[] = allSections.map((section) => ({
    id: section.id,
    label: section.label,
    ...(section.error
      ? { status: "warning" as const, statusLabel: f.sectionError }
      : section.dirty
        ? { status: "primary" as const, statusLabel: f.sectionDirty }
        : {}),
  }));
  // TASK-2537: the token is the `updatedAt` the operator started editing the
  // category's OWN fields from — judged by them alone, so a change in the
  // add-on template (its own token) never holds it.
  const ownDirty =
    ownSections.some((section) => section.dirty) || seoSection.dirty;
  const stale = useStaleWriteGuard<Partial<CategoryFormInput>>({
    isDirty: ownDirty,
    current: lock?.current ?? "",
    fetchFresh: lock?.fetchFresh ?? NO_FRESH,
    resetTo: (fresh) =>
      reset({ ...EMPTY_VALUES, ...fresh.values }, { keepDirtyValues: false }),
  });

  // In form order: own sections, then the host's, then SEO.
  const dirtySections = [
    ...ownSections.filter((section) => section.dirty).map((s) => s.label),
    ...extraDirtySections,
    ...(seoSection.dirty ? [seoSection.label] : []),
  ];

  const setServerError: CategoryFormSetError = (name, error, options) => {
    if ((SEO_FIELDS as readonly string[]).includes(name)) setSeoOpen(true);
    setError(name, error, options);
  };

  const submit = async (values: CategoryFormValues) => {
    const saved = await onSubmit(values, setServerError, {
      expectedUpdatedAt: stale.token,
      isDirty: ownDirty,
      onSaveError: stale.onSaveError,
    });
    // Everything went through: what was submitted is the new baseline. The
    // form-level `keepDirtyValues` would otherwise keep the dirty flags.
    if (saved === true) reset(getValues(), { keepDirtyValues: false });
  };

  const onFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    // A submit bubbling up the REACT tree from a portalled form inside an extra
    // section (the characteristic dialog) is that form's business, not ours.
    if (event.target !== event.currentTarget) return;
    void handleSubmit(submit, (invalid) => {
      if (SEO_FIELDS.some((field) => invalid[field])) setSeoOpen(true);
    })(event);
  };

  const fieldA11y = (field: keyof CategoryFormInput, hintId?: string) => {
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
      className="flex flex-col gap-6"
      noValidate
    >
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:gap-6">
        <FormSectionNav
          sections={navSections}
          aria-label={f.sectionsAria}
          className="md:w-48 md:shrink-0"
        />

        <div className="flex max-w-3xl min-w-0 flex-1 flex-col gap-4">
          <FormCard id={CATEGORY_SECTION_IDS.main} title={f.sectionMain}>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="category-name" required>
                  {f.name}
                </Label>
                <Input
                  id="category-name"
                  aria-required="true"
                  maxLength={CATEGORY_LIMITS.name}
                  {...fieldA11y("name")}
                  {...register("name")}
                />
                <FieldError id={errorId("name")}>
                  {errors.name?.message}
                </FieldError>
              </div>

              {/* TASK-291-K: the "Порядок сортування" number input that used to
                  sit next to this Select is GONE — sibling order is owned by the
                  treegrid alone. The parent Select stays (§7.6.3, WCAG 2.5.7
                  non-dragging fallback). */}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="category-parent">{f.parent}</Label>
                <Controller
                  control={control}
                  name="parentId"
                  render={({ field }) => (
                    <Select
                      value={field.value ? field.value : ROOT_OPTION}
                      onValueChange={(value) => {
                        // Radix Select renders a hidden native <select> (bubble
                        // input) inside the form and re-dispatches a `change`
                        // event whenever the controlled value changes. When the
                        // id-keyed reset() seeds parentId BEFORE the parent
                        // options have loaded, that native select has no
                        // matching <option>, so the browser coerces its value to
                        // "" and Radix's autofill handler feeds "" back here —
                        // silently clearing the seeded parent (TASK-201). A real
                        // user action is never "": picking "Root" arrives as
                        // ROOT_OPTION. So "" can only be that bounce — ignore it.
                        if (value === "") return;
                        field.onChange(value === ROOT_OPTION ? "" : value);
                      }}
                    >
                      <SelectTrigger
                        id="category-parent"
                        className="w-full"
                        {...fieldA11y("parentId")}
                      >
                        <SelectValue
                          placeholder={
                            categoriesQuery.isLoading ? f.loading : f.rootOption
                          }
                        />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={ROOT_OPTION}>
                          {f.rootOption}
                        </SelectItem>
                        {parentOptions.map((category) => (
                          <SelectItem key={category.id} value={category.id}>
                            {/* Depth indent via padding, not text: a text prefix
                                would leak into the option's accessible name. */}
                            <span
                              className="inline-block"
                              style={{
                                paddingInlineStart: `${(category.depth - 1) * 12}px`,
                              }}
                            >
                              {category.label}
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                <FieldError id={errorId("parentId")}>
                  {errors.parentId?.message}
                </FieldError>
              </div>

              {/* TASK-1956: the icon right after the parent — whether it is a
                  root decides the soft hint — with the live preview beside it
                  from md, under it on a phone. */}
              <div className="grid gap-4 md:col-span-2 md:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="category-icon">{f.icon.label}</Label>
                  <Controller
                    control={control}
                    name="icon"
                    render={({ field }) => (
                      <CategoryIconPicker
                        id="category-icon"
                        value={field.value ?? ""}
                        onChange={(key) =>
                          setValue("icon", key, {
                            shouldDirty: true,
                            shouldValidate: true,
                          })
                        }
                        usedKeys={usedIcons}
                        allowClear={!isRoot}
                        disabled={isPending}
                        {...fieldA11y(
                          "icon",
                          isRoot && !iconValue
                            ? "category-icon-hint"
                            : undefined,
                        )}
                      />
                    )}
                  />
                  {isRoot && !iconValue && (
                    <p
                      id="category-icon-hint"
                      className="text-xs text-muted-foreground"
                    >
                      {f.icon.rootHint}
                    </p>
                  )}
                  <FieldError id={errorId("icon")}>
                    {errors.icon?.message}
                  </FieldError>
                </div>
                <CategoryIconPreview rows={iconPreviewRows} />
              </div>

              <div className="flex flex-col gap-1.5 md:col-span-2">
                <Label htmlFor="category-slug">{f.slug}</Label>
                <Input
                  id="category-slug"
                  placeholder={f.slugPlaceholder}
                  maxLength={CATEGORY_LIMITS.slug}
                  {...fieldA11y("slug")}
                  {...register("slug")}
                />
                <FieldError id={errorId("slug")}>
                  {errors.slug?.message}
                </FieldError>
              </div>

              <div className="flex flex-col gap-1.5 md:col-span-2">
                <Label htmlFor="category-description">{f.description}</Label>
                <Textarea
                  id="category-description"
                  rows={3}
                  maxLength={CATEGORY_LIMITS.description}
                  {...fieldA11y("description")}
                  {...register("description")}
                />
                <FieldError id={errorId("description")}>
                  {errors.description?.message}
                </FieldError>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <Controller
                control={control}
                name="isActive"
                render={({ field }) => (
                  <Switch
                    id="category-active"
                    checked={field.value ?? true}
                    onCheckedChange={field.onChange}
                    onBlur={field.onBlur}
                    aria-describedby="category-active-hint"
                    className="mt-0.5"
                  />
                )}
              />
              <div className="flex flex-col gap-1">
                <Label htmlFor="category-active">{f.active}</Label>
                <p
                  id="category-active-hint"
                  className="text-xs text-muted-foreground"
                >
                  {visibilityHint}
                </p>
              </div>
            </div>
          </FormCard>

          <FormCard id={CATEGORY_SECTION_IDS.image} title={f.sectionImage}>
            <ContentImageField
              id="category-image"
              label={f.image}
              urlPlaceholder={f.imagePlaceholder}
              copy={f.imageUpload}
              value={imageValue}
              urlInput={register("image")}
              onRemove={() =>
                setValue("image", "", {
                  shouldDirty: true,
                  shouldValidate: true,
                })
              }
              fieldError={errors.image?.message}
              // TASK-441 — picked assets go in through the same `setValue` the
              // upload uses, so the form stays the single source of truth.
              picker={
                <MediaPicker
                  onPick={(asset) =>
                    setValue("image", asset.url, {
                      shouldDirty: true,
                      shouldValidate: true,
                    })
                  }
                />
              }
              {...imageUpload}
            />
          </FormCard>

          {extraSections.map((section) => (
            <Fragment key={section.id}>{section.node}</Fragment>
          ))}

          <CollapsibleSection
            id={CATEGORY_SECTION_IDS.seo}
            title={f.sectionSeo}
            open={seoOpen || seoHasError}
            onOpenChange={setSeoOpen}
            summary={f.seoSummary(
              metaTitleValue.trim().length > 0,
              parseKeywords(keywordsValue).length,
              ogImageValue.trim().length > 0,
            )}
            className="scroll-mt-4"
          >
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="category-meta-title">{f.metaTitle}</Label>
                <Input
                  id="category-meta-title"
                  placeholder={f.metaTitlePlaceholder}
                  maxLength={META_TITLE_MAX_LENGTH}
                  {...fieldA11y("metaTitle")}
                  {...register("metaTitle")}
                />
                <FieldError id={errorId("metaTitle")}>
                  {errors.metaTitle?.message}
                </FieldError>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="category-meta-description">
                  {f.metaDescription}
                </Label>
                <Textarea
                  id="category-meta-description"
                  rows={3}
                  placeholder={f.metaDescriptionPlaceholder}
                  maxLength={META_DESCRIPTION_MAX_LENGTH}
                  {...fieldA11y("metaDescription")}
                  {...register("metaDescription")}
                />
                <FieldError id={errorId("metaDescription")}>
                  {errors.metaDescription?.message}
                </FieldError>
              </div>

              {/* TASK-437 — tags and the OG card sit above the SERP preview:
                  neither shows up in it (tags are internal, the OG card is for
                  messengers). TASK-1117 — the hint says that NOTHING reads a
                  category's tags yet, instead of promising search. */}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="category-keywords">{f.keywords}</Label>
                <Input
                  id="category-keywords"
                  placeholder={dict.seoFields.keywordsPlaceholder}
                  {...fieldA11y("keywords", "category-keywords-hint")}
                  {...register("keywords")}
                />
                <p
                  id="category-keywords-hint"
                  className="text-xs text-muted-foreground"
                >
                  {f.keywordsHint}
                </p>
                <FieldError id={errorId("keywords")}>
                  {errors.keywords?.message}
                </FieldError>
              </div>

              <div className="flex flex-col gap-1.5">
                <ContentImageField
                  id="category-og-image"
                  label={dict.seoFields.ogImage}
                  urlPlaceholder={dict.seoFields.ogImagePlaceholder(
                    STOREFRONT_HOST,
                  )}
                  copy={dict.seoFields.ogImageUpload}
                  value={ogImageValue}
                  urlInput={ogImageInput}
                  onRemove={() =>
                    setValue("ogImage", "", {
                      shouldDirty: true,
                      shouldValidate: true,
                    })
                  }
                  fieldError={errors.ogImage?.message}
                  picker={
                    <MediaPicker
                      ariaLabel={dict.seoFields.ogImagePickerAria}
                      onPick={(asset) =>
                        setValue("ogImage", asset.url, {
                          shouldDirty: true,
                          shouldValidate: true,
                        })
                      }
                    />
                  }
                  {...ogImageUpload}
                />
                <p className="text-xs text-muted-foreground">
                  {dict.seoFields.ogImageHint}
                </p>
              </div>

              <SeoSnippetPreview
                title={previewTitle.text}
                titleTier={previewTitle.tier}
                description={previewDescription.text || undefined}
                descriptionTier={previewDescription.tier}
                url={`${STOREFRONT_HOST} › categories › ${previewSlug}`}
                rawTitleLength={metaTitleValue.trim().length}
                rawDescriptionLength={metaDescriptionValue.trim().length}
              />
            </div>
          </CollapsibleSection>
        </div>
      </div>

      <FormActionsBar
        variant="sticky"
        formId={FORM_ID}
        dirtySections={dirtySections}
        onDiscard={() => {
          reset(undefined, { keepDirtyValues: false });
          onDiscardExtra?.();
        }}
        saveLabel={isPending ? dict.common.saving : submitLabel}
        isSaving={isPending}
        // TASK-2538: the bar's list already names the add-on template edits
        // (`extraDirtySections`), so leaving with any of them unsaved asks.
        guardUnsaved
        conflict={stale.panel}
      />
    </form>
  );
}

/** One section card of the form, titled, with its index anchor. */
function FormCard({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  const headingId = `${id}-title`;
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className="flex scroll-mt-4 flex-col gap-4 rounded-lg border bg-card p-4 shadow-card"
    >
      <h3 id={headingId} className="text-sm font-semibold text-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}
