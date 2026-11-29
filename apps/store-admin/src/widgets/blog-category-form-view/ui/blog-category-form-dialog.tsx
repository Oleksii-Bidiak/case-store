"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  BlogCategoryForm,
  blogCategoryFormValuesToCreateDto,
  blogCategoryFormValuesToUpdateDto,
  placeBlogCategorySaveError,
  type BlogCategoryFormLock,
  type BlogCategoryFormSetError,
  type BlogCategoryFormValues,
  type BlogCategorySaveLock,
} from "@/features/blog-category-form";
import {
  fetchFreshBlogCategory,
  getAdminBlogControllerFindCategoriesQueryKey,
  getAdminBlogControllerFindCategoryQueryKey,
  useAdminBlogControllerCreateCategory,
  useAdminBlogControllerFindCategory,
  useAdminBlogControllerUpdateCategory,
} from "@/entities/blog";
import { PERM } from "@/entities/permission";
import { useAuth } from "@/entities/session";
import { useUrlParams } from "@/shared/lib/use-url-params";
import { refusalMessage } from "@/shared/lib/refusal-message";
import { useDirtyDialogGuard } from "@/shared/lib/unsaved-changes";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Skeleton,
} from "@/shared/ui";
import { dict } from "@/shared/config";

const c = dict.blogCategories;

/**
 * The blog-category form as a dialog over the list (BlogCategoriesProposal
 * КБ4, owner decision 2026-10-01) — replacing the `/blog/categories/new` and
 * `/[id]/edit` pages, which now redirect here so their links keep working.
 *
 * The dialog is driven by the URL — `?new=1` or `?edit=<id>` — so it survives
 * a reload, can be linked to, and the list's «⋯ → Редагувати» is a plain link.
 * Closing drops the param. Opens only for `blog:write`, the key every admin
 * blog endpoint requires.
 *
 * TASK-2537 / TASK-2538: an edit carries the category's `updatedAt` the draft
 * started from; a colleague's save in between is a 409 and the panel above
 * the buttons. Esc, the overlay, ✕ and «Скасувати» ask before dropping a
 * draft. The edit body reads the category through its own query, which the
 * panel's fresh fetch refreshes — the form follows it (Rule 2a).
 */
export function BlogCategoryFormDialog() {
  const searchParams = useSearchParams();
  const updateParams = useUrlParams();
  const { can } = useAuth();

  const editId = searchParams.get("edit") ?? "";
  const isCreate = searchParams.get("new") !== null && !editId;
  const open = can(PERM.blogWrite) && (isCreate || editId !== "");

  const close = () => updateParams({ new: undefined, edit: undefined });

  const [isDirty, setIsDirty] = useState(false);
  const guardedOpenChange = useDirtyDialogGuard(open && isDirty, (next) => {
    if (!next) close();
  });
  const guardedClose = () => guardedOpenChange(false);

  return (
    <Dialog open={open} onOpenChange={guardedOpenChange}>
      {open ? (
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {isCreate ? c.createHeading : c.editHeading}
            </DialogTitle>
          </DialogHeader>
          {isCreate ? (
            <CreateBody
              onDone={close}
              onCancel={guardedClose}
              onDirtyChange={setIsDirty}
            />
          ) : (
            <EditBody
              categoryId={editId}
              onDone={close}
              onCancel={guardedClose}
              onDirtyChange={setIsDirty}
            />
          )}
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function useInvalidateCategories() {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({
      queryKey: getAdminBlogControllerFindCategoriesQueryKey(),
    });
}

interface BodyProps {
  /** The save went through: close without asking. */
  onDone: () => void;
  /** «Скасувати» — asks first when the form holds a draft. */
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
}

function CreateBody({ onDone, onCancel, onDirtyChange }: BodyProps) {
  const create = useAdminBlogControllerCreateCategory();
  const invalidate = useInvalidateCategories();

  const handleSubmit = (
    values: BlogCategoryFormValues,
    setError: BlogCategoryFormSetError,
  ) => {
    create.mutate(
      { data: blogCategoryFormValuesToCreateDto(values) },
      {
        onSuccess: () => {
          void invalidate();
          toast.success(c.toastCreated);
          onDone();
        },
        // TASK-1984 Rule 6b: a taken slug or a refused field lands under
        // that field; anything else is a toast in the server's words.
        onError: (error) => {
          if (placeBlogCategorySaveError(error, setError)) return;
          toast.error(refusalMessage(error) ?? c.toastCreateFailed);
        },
      },
    );
  };

  return (
    <BlogCategoryForm
      onSubmit={handleSubmit}
      onCancel={onCancel}
      onDirtyChange={onDirtyChange}
      isPending={create.isPending}
      submitLabel={c.createSubmit}
    />
  );
}

function EditBody({
  categoryId,
  onDone,
  onCancel,
  onDirtyChange,
}: BodyProps & { categoryId: string }) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateCategories();
  const { data, isLoading, isError, error } =
    useAdminBlogControllerFindCategory(categoryId);
  const update = useAdminBlogControllerUpdateCategory();
  const category = data?.data;
  const isNotFound = error?.response?.status === 404;

  // A link to a category that is gone closes the dialog over the list, as the
  // edit page used to redirect back to it.
  useEffect(() => {
    if (isNotFound) onDone();
  }, [isNotFound, onDone]);

  // TASK-2537: the version the draft is judged against, and the way back to
  // the server's one — the fresh fetch lands in this body's own query.
  const lock: BlogCategoryFormLock | undefined = category
    ? {
        current: category.updatedAt,
        fetchFresh: async () => {
          const fresh = await fetchFreshBlogCategory(queryClient, categoryId);
          void invalidate();
          return {
            version: fresh.updatedAt,
            values: { name: fresh.name, slug: fresh.slug },
          };
        },
      }
    : undefined;

  const handleSubmit = (
    values: BlogCategoryFormValues,
    setError: BlogCategoryFormSetError,
    save: BlogCategorySaveLock,
  ) => {
    update.mutate(
      {
        id: categoryId,
        data: {
          ...blogCategoryFormValuesToUpdateDto(values),
          expectedUpdatedAt: save.expectedUpdatedAt,
        },
      },
      {
        onSuccess: (response) => {
          // The version just written, into the query this body reads — a
          // quick reopen must not start from the one it replaced.
          queryClient.setQueryData(
            getAdminBlogControllerFindCategoryQueryKey(categoryId),
            response,
          );
          void invalidate();
          toast.success(c.toastUpdated);
          onDone();
        },
        onError: (error) => {
          // A colleague saved first: the panel — checked before the
          // slug-taken 409, which shares the status.
          if (save.onSaveError(error)) return;
          if (placeBlogCategorySaveError(error, setError)) return;
          toast.error(refusalMessage(error) ?? c.toastUpdateFailed);
        },
      },
    );
  };

  if (isLoading) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <span role="status" className="sr-only">
          {dict.common.loading}
        </span>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  if (isError && !isNotFound) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {c.loadOneError}
      </p>
    );
  }
  if (!category) return null;
  return (
    <BlogCategoryForm
      id={categoryId}
      defaultValues={{ name: category.name, slug: category.slug }}
      lock={lock}
      onSubmit={handleSubmit}
      onCancel={onCancel}
      onDirtyChange={onDirtyChange}
      isPending={update.isPending}
    />
  );
}
