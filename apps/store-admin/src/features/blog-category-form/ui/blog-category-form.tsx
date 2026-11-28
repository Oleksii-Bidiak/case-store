"use client";

import { useEffect, useRef, type FormEvent } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Button, FieldError, Input, Label, StaleWritePanel } from "@/shared/ui";
import { slugify } from "@/shared/lib/slug";
import {
  useStaleWriteGuard,
  type StaleWriteFresh,
} from "@/shared/lib/use-stale-write-guard";
import { dict } from "@/shared/config";
import {
  BLOG_CATEGORY_LIMITS,
  blogCategorySchema,
  type BlogCategoryFormInput,
  type BlogCategoryFormValues,
} from "../model/blog-category-schema";
import type { BlogCategoryFormSetError } from "../model/save-error";

const f = dict.blogCategoryForm;

/** Edit mode: the version the form is judged against (TASK-2537). */
export interface BlogCategoryFormLock {
  /** The category's `updatedAt` as loaded. */
  current: string;
  /** The category past the cache, mapped to form values. */
  fetchFresh: () => Promise<StaleWriteFresh<Partial<BlogCategoryFormInput>>>;
}

/** What the dialog's save needs from the lock (TASK-2537). */
export interface BlogCategorySaveLock {
  /** Send as `expectedUpdatedAt`. Empty in create mode. */
  expectedUpdatedAt: string;
  /** Call FIRST in `onError`: `true` — a stale 409, the panel handles it. */
  onSaveError: (error: unknown) => boolean;
}

/** Create mode has no lock: nothing to refetch, never a stale 409. */
const NO_FRESH = () =>
  Promise.reject(new Error("A new blog category has no saved version"));

interface BlogCategoryFormProps {
  /**
   * Entity id (edit mode). forms.md Rule 2a: the form follows the category
   * through `values` + `keepDirtyValues` — untouched fields refresh, edited
   * ones stay. A DIFFERENT id re-seeds it whole.
   */
  id?: string;
  defaultValues?: Partial<BlogCategoryFormInput>;
  /**
   * Edit mode (TASK-2537): a colleague's save in between is a 409 and the
   * panel above the buttons.
   */
  lock?: BlogCategoryFormLock;
  /**
   * The dialog's save. `setError` is how a server refusal lands under its
   * field (TASK-1984, Rule 6b) — hand it to `placeBlogCategorySaveError`.
   */
  onSubmit: (
    values: BlogCategoryFormValues,
    setError: BlogCategoryFormSetError,
    save: BlogCategorySaveLock,
  ) => void;
  /** The form holds unsaved edits — the dialog asks before closing then. */
  onDirtyChange?: (dirty: boolean) => void;
  /** «Скасувати» — shown when the host (a dialog) can be closed. */
  onCancel?: () => void;
  isPending: boolean;
  submitLabel?: string;
}

const EMPTY_VALUES: BlogCategoryFormInput = {
  name: "",
  slug: "",
};

const errorId = (field: string) => `blog-category-${field}-error`;

/**
 * Reusable create/edit blog-category form (name + the filter address) — the
 * body of the dialog over the categories list since wave 198
 * (BlogCategoriesProposal КБ4, owner decision 2026-10-01). The slug is named
 * for what it is on the site: `/blog?category=<slug>`.
 */
export function BlogCategoryForm({
  id,
  defaultValues,
  lock,
  onSubmit,
  onDirtyChange,
  onCancel,
  isPending,
  submitLabel = f.submit,
}: BlogCategoryFormProps) {
  const seed: BlogCategoryFormInput = { ...EMPTY_VALUES, ...defaultValues };
  const {
    register,
    control,
    handleSubmit,
    reset,
    setError,
    formState: { errors, dirtyFields },
  } = useForm<BlogCategoryFormInput, unknown, BlogCategoryFormValues>({
    resolver: zodResolver(blogCategorySchema),
    // forms.md Rule 2a in edit mode: follow the category, keep the edits — so
    // «Залишити мої зміни» (TASK-2537) saves the colleague's values in the
    // fields this operator never touched. Create mode seeds once.
    ...(id ? { values: seed } : { defaultValues: seed }),
    resetOptions: { keepDirtyValues: true },
  });

  // A DIFFERENT category starts from its own values — `keepDirtyValues` must
  // not carry the previous one's draft over.
  const seededId = useRef(id);
  useEffect(() => {
    if (seededId.current === id) return;
    seededId.current = id;
    reset(seed, { keepDirtyValues: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const isDirty = Object.values(dirtyFields).some(Boolean);
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  // TASK-2537: the token is the version the operator started editing.
  const stale = useStaleWriteGuard<Partial<BlogCategoryFormInput>>({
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

  const nameValue = useWatch({ control, name: "name" }) ?? "";
  const slugValue = useWatch({ control, name: "slug" });

  return (
    <form onSubmit={onFormSubmit} className="flex flex-col gap-4" noValidate>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="blog-category-name" required>
          {f.name}
        </Label>
        <Input
          id="blog-category-name"
          aria-required="true"
          maxLength={BLOG_CATEGORY_LIMITS.name}
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={errors.name ? errorId("name") : undefined}
          {...register("name")}
        />
        <FieldError id={errorId("name")}>{errors.name?.message}</FieldError>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="blog-category-slug">{f.slug}</Label>
        <div className="flex">
          <span
            aria-hidden="true"
            className="inline-flex shrink-0 items-center rounded-l-md border border-r-0 border-input bg-muted px-2.5 font-mono text-sm text-muted-foreground"
          >
            {f.slugPrefix}
          </span>
          <Input
            id="blog-category-slug"
            placeholder={f.slugPlaceholder}
            className="rounded-l-none font-mono"
            maxLength={BLOG_CATEGORY_LIMITS.slug}
            aria-invalid={errors.slug ? true : undefined}
            aria-describedby={[
              "blog-category-slug-hint",
              errors.slug ? errorId("slug") : undefined,
            ]
              .filter(Boolean)
              .join(" ")}
            {...register("slug")}
          />
        </div>
        {!slugValue && nameValue.trim().length > 0 && (
          <p
            className="text-xs text-muted-foreground"
            data-testid="slug-preview"
          >
            {f.slugPreview(slugify(nameValue))}
          </p>
        )}
        <p
          id="blog-category-slug-hint"
          className="text-xs text-muted-foreground"
        >
          {f.slugHint}
        </p>
        <FieldError id={errorId("slug")}>{errors.slug?.message}</FieldError>
      </div>

      <p className="text-xs text-muted-foreground">{f.chipHint}</p>

      {stale.panel ? <StaleWritePanel {...stale.panel} /> : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onCancel ? (
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            disabled={isPending}
          >
            {dict.common.cancel}
          </Button>
        ) : null}
        <Button type="submit" disabled={isPending || stale.conflict}>
          {isPending ? dict.common.saving : submitLabel}
        </Button>
      </div>
    </form>
  );
}
