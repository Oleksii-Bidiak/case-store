"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  Controller,
  useForm,
  useWatch,
  type FieldErrors,
} from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  GalleryHorizontalEndIcon,
  LinkIcon,
  Loader2Icon,
  PackageIcon,
  Trash2Icon,
} from "lucide-react";
import {
  flattenAdminCategoryTree,
  getAdminCategoryControllerFindAllWithProductCountQueryKey,
  getAdminCategoryControllerFindByIdQueryKey,
  getCategoryControllerGetAdminTreeQueryKey,
  getCategoryControllerGetCategoryTreeQueryKey,
  useAdminCategoryControllerDelete,
  useAdminCategoryControllerFindById,
  useCategoryControllerGetAdminTree,
  type CategoryDeletionImpactEntity,
  type CategoryDeletionResultEntity,
  type CategoryTreeItem,
} from "@/entities/category";
import { getAdminCarouselControllerFindAllQueryKey } from "@/entities/carousel";
import { getProductControllerFindByIdQueryKey } from "@/entities/product";
import { useAuth } from "@/entities/session";
import { PERM } from "@/entities/permission";
import { MAX_TREE_LEVELS, descendantsOf } from "@/shared/lib/sortable-tree";
import { apiErrorStatus, slugify } from "@/shared/lib";
import { cn } from "@/shared/lib/utils";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Callout,
  ErrorState,
  FieldError,
  FormAlert,
  Input,
  Label,
  SegmentedControl,
  Skeleton,
  TreeCombobox,
  treeComboboxItems,
} from "@/shared/ui";
import { toast, UNDO_TOAST_DURATION_MS } from "@/shared/ui/toast";
import { dict } from "@/shared/config";
import {
  CATEGORY_DELETE_DEFAULTS,
  NEW_NAME_MAX_LENGTH,
  makeCategoryDeleteSchema,
  toDeleteCategoryDto,
  type CategoryDeleteFormValues,
  type DeleteMode,
} from "../model/delete-schema";
import {
  deletionErrorIsHiddenTarget,
  deletionErrorIsStale,
  deletionErrorMessage,
  placeDeletionFieldError,
} from "../model/deletion-error";

const d = dict.categories.delete;

/** How many subcategory names the «зникне» row spells out before «і ще N». */
const NAMED_SUBCATEGORIES = 5;
/** How many carousel names the carousels row spells out (TASK-1776). */
const NAMED_CAROUSELS = 3;

/** The reads a delete changes beyond the tree — matched by their URL key. */
const PRODUCT_ADMIN_URL = getProductControllerFindByIdQueryKey("")[0];
/** The carousel list (any params) and every carousel card. */
const CAROUSELS_URL = getAdminCarouselControllerFindAllQueryKey()[0];

export interface CategoryDeleteDialogProps {
  /** The category to delete; `null` closes the dialog. */
  categoryId: string | null;
  onOpenChange: (open: boolean) => void;
  /**
   * Ran after the server confirmed the delete and the caches were refreshed.
   * The tree stays put (the branch disappears on refetch); the category card
   * navigates back to `/categories`, because what it showed no longer exists.
   */
  onDeleted?: () => void;
}

/**
 * «Видалити категорію» (TASK-655, CategoryDelete.dc.html ДН-2.2…2.10).
 *
 * A category is never deleted alone and its products are never deleted at all
 * (decision B-2 of plan 178): the whole branch is tombstoned and every product
 * in it moves to ONE target outside the branch, in one transaction. So the
 * dialog first asks WHERE, then states — before the click and from the
 * server's own `deletionImpact` — what disappears, what moves and what switches.
 *
 * `role="alertdialog"` (Radix AlertDialog): no close on an outside click, the
 * first focus lands on «Скасувати». Below `md` it fills the screen (ДН-2.10).
 *
 * The permission gate is UI-only: without `categories:delete` there is no
 * dialog at all, so nobody is handed a button whose only result is a 403.
 * `PermissionGuard` on the route is the real boundary.
 */
export function CategoryDeleteDialog({
  categoryId,
  onOpenChange,
  onDeleted,
}: CategoryDeleteDialogProps) {
  const { can } = useAuth();
  if (!can(PERM.categoriesDelete)) return null;

  const open = categoryId !== null;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {/* The content — and the form in it — exists only while the dialog is
          open (forms.md, the `review-reply-action.tsx` pattern): closing
          disposes the operator's half-made choice, so the next open starts
          from the server again instead of from an abandoned draft. */}
      {open ? (
        <CategoryDeleteContent
          categoryId={categoryId}
          onClose={() => onOpenChange(false)}
          onDeleted={onDeleted}
        />
      ) : null}
    </AlertDialog>
  );
}

/* ───────────────────────────── the content ───────────────────────────── */

function CategoryDeleteContent({
  categoryId,
  onClose,
  onDeleted,
}: {
  categoryId: string;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  // The preview must be TODAY's numbers, not a five-minute-old cache from the
  // card the operator came from: what is about to move is the whole point.
  const detail = useAdminCategoryControllerFindById(categoryId, {
    query: { staleTime: 0, refetchOnMount: "always" },
  });
  // The same for the tree: the branch kept out of the pickers is computed
  // from it, so a subcategory a colleague added a minute ago must be in it.
  const treeQuery = useCategoryControllerGetAdminTree({
    query: { refetchOnMount: "always" },
  });
  const items = useMemo(
    () => flattenAdminCategoryTree(treeQuery.data?.data),
    [treeQuery.data],
  );
  const remove = useAdminCategoryControllerDelete();
  const contentId = useId();

  // `refetchOnMount` does not take the cached card off the screen: until a
  // read made for THIS dialog lands, its numbers are not shown and the
  // confirm button does not exist (the loading or error state stands instead).
  // A failed later re-read keeps the numbers this dialog already got.
  const [cachedAt] = useState(() => detail.dataUpdatedAt);
  const category =
    detail.dataUpdatedAt > cachedAt ? detail.data?.data : undefined;
  const impact = category?.deletionImpact;
  const name = category?.name ?? items.find((i) => i.id === categoryId)?.label;
  const gone = apiErrorStatus(detail.error) === 404;

  const isEmpty = impact ? isEmptyBranch(impact) : false;
  const busy = remove.isPending;
  const formId = `${contentId}-form`;
  const lead = !impact
    ? d.leadUnknown
    : isEmpty
      ? d.leadEmpty
      : impact.subcategoryCount > 0
        ? d.lead
        : d.leadLeaf;

  return (
    <AlertDialogContent
      className={cn(
        "md:max-w-150",
        // ДН-2.10: on a phone the dialog is the screen, with the same 1rem
        // gutter the plain Dialog keeps below `md`.
        "max-md:inset-4 max-md:w-auto max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:content-start max-md:overflow-y-auto",
      )}
      // A delete in flight cannot be walked away from half-way: Escape waits.
      onEscapeKeyDown={(event) => {
        if (busy) event.preventDefault();
      }}
    >
      <AlertDialogHeader>
        <AlertDialogTitle className="leading-snug">
          {d.title(name ?? "")}
        </AlertDialogTitle>
        <AlertDialogDescription>{lead}</AlertDialogDescription>
      </AlertDialogHeader>

      {impact && category ? (
        <CategoryDeleteForm
          formId={formId}
          categoryId={categoryId}
          name={category.name}
          slug={category.slug}
          impact={impact}
          items={items}
          // A cached tree waits for the re-read made on opening, like the numbers.
          treeLoading={
            treeQuery.isLoading ||
            (treeQuery.isFetching && !treeQuery.isFetchedAfterMount)
          }
          // Only a failure with nothing cached is a dead end: a failed
          // background refetch still leaves the last good tree to pick from.
          treeFailed={treeQuery.isError && !treeQuery.data}
          treeRetrying={treeQuery.isFetching}
          onRetryTree={() => void treeQuery.refetch()}
          remove={remove}
          onClose={onClose}
          onDeleted={onDeleted}
        />
      ) : detail.isError ? (
        // Never zeros-as-facts: without the server's numbers there is no form.
        <FormAlert>{gone ? d.goneError : d.loadError}</FormAlert>
      ) : (
        <div aria-busy="true" className="flex flex-col gap-2">
          <p role="status" className="text-sm text-muted-foreground">
            {d.loading}
          </p>
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      )}

      {/* ONE footer for every state: «Скасувати» is where the alertdialog
          puts the first focus, and it must not be unmounted from under that
          focus when the numbers arrive. The confirm button joins the form
          through `form=`, so it can live here. */}
      <AlertDialogFooter>
        <AlertDialogCancel disabled={busy} className="max-md:h-11">
          {dict.common.cancel}
        </AlertDialogCancel>
        {impact && category ? (
          <Button
            type="submit"
            form={formId}
            variant="destructive"
            disabled={busy}
            // ДН-2.7: in flight the button stays red with a white spinner —
            // the grey «disabled» look would read as «not allowed», while
            // this is «already doing it». It is disabled only while busy.
            className="max-md:h-11 disabled:bg-destructive disabled:text-white"
          >
            {busy ? (
              <Loader2Icon
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            ) : null}
            {busy
              ? d.busy
              : !isEmpty && impact.productCount > 0
                ? d.confirmMove(impact.productCount)
                : d.confirm}
          </Button>
        ) : detail.isError && !gone ? (
          <Button
            type="button"
            variant="outline"
            className="max-md:h-11"
            onClick={() => void detail.refetch()}
          >
            {d.retry}
          </Button>
        ) : null}
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}

/** ДН-2.9: nothing to move, nothing below, nothing pointing at it. */
function isEmptyBranch(impact: CategoryDeletionImpactEntity): boolean {
  return (
    impact.subcategoryCount === 0 &&
    impact.productCount === 0 &&
    impact.carouselCount === 0 &&
    // Soft-deleted products block a target-less delete too (TASK-655): the
    // server would refuse with CATEGORY_MOVE_TARGET_REQUIRED.
    impact.deletedProductCount === 0
  );
}

/**
 * Drop the cached detail of every deleted category, so going back to its card
 * (the 5-minute `staleTime`) does not paint a category that no longer exists.
 *
 * NOT while something still watches it. At this moment the dialog's own
 * preview and — when deleting from the card — the card itself are mounted;
 * removing a query under a live observer makes it fetch again, and that
 * fetch is a 404 racing the navigation away. Such a query is dropped the
 * moment its last observer leaves instead.
 */
function forgetDeletedCategories(
  queryClient: QueryClient,
  ids: Iterable<string>,
) {
  const cache = queryClient.getQueryCache();
  for (const id of ids) {
    const queryKey = getAdminCategoryControllerFindByIdQueryKey(id);
    for (const query of cache.findAll({ queryKey })) {
      if (query.getObserversCount() === 0) {
        cache.remove(query);
        continue;
      }
      const unsubscribe = cache.subscribe((event) => {
        if (event.query !== query) return;
        if (event.type === "removed") {
          unsubscribe();
        } else if (
          event.type === "observerRemoved" &&
          query.getObserversCount() === 0
        ) {
          unsubscribe();
          cache.remove(query);
        }
      });
    }
  }
}

/* ─────────────────────────────── the form ─────────────────────────────── */

interface CategoryDeleteFormProps {
  /** The footer's confirm button submits this form through `form=`. */
  formId: string;
  categoryId: string;
  name: string;
  slug: string;
  impact: CategoryDeletionImpactEntity;
  items: CategoryTreeItem[];
  treeLoading: boolean;
  /** The tree read failed and nothing is cached — no target can be offered. */
  treeFailed: boolean;
  treeRetrying: boolean;
  onRetryTree: () => void;
  remove: ReturnType<typeof useAdminCategoryControllerDelete>;
  onClose: () => void;
  onDeleted?: () => void;
}

function CategoryDeleteForm({
  formId,
  categoryId,
  name,
  slug,
  impact,
  items,
  treeLoading,
  treeFailed,
  treeRetrying,
  onRetryTree,
  remove,
  onClose,
  onDeleted,
}: CategoryDeleteFormProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can } = useAuth();
  const canCreate = can(PERM.categoriesWrite);
  const baseId = useId();
  const [serverError, setServerError] = useState<string | null>(null);
  /**
   * TASK-1837: the API refused `id` as HIDDEN while the tree in hand (`items`)
   * still showed it as shown. Until the re-read tree arrives the server's word
   * stands, so the warning — and with it the consent — is there at once; once
   * `items` is a new array, the fresh tree speaks for itself.
   */
  const [refusedHidden, setRefusedHidden] = useState<{
    id: string;
    items: CategoryTreeItem[];
  } | null>(null);

  const isEmpty = isEmptyBranch(impact);
  const schema = useMemo(() => makeCategoryDeleteSchema(isEmpty), [isEmpty]);
  const {
    control,
    register,
    handleSubmit,
    setFocus,
    setError,
    clearErrors,
    formState,
  } = useForm<CategoryDeleteFormValues>({
    // Default `onSubmit` mode (forms.md Rule 4a): nothing is said before the
    // first press of the button.
    resolver: zodResolver(schema),
    defaultValues: CATEGORY_DELETE_DEFAULTS,
  });
  const errors = formState.errors;
  const [mode, targetId, newName, parentId] = useWatch({
    control,
    name: ["mode", "targetId", "name", "parentId"],
  });

  /* ── the tree, minus the branch being deleted ───────────────────────── */

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const descendants = useMemo(
    () => descendantsOf(items, categoryId),
    [categoryId, items],
  );
  const doomed = useMemo(
    () => new Set([categoryId, ...descendants]),
    [categoryId, descendants],
  );
  const pickerItems = useMemo(() => {
    const nested = flattenNested(items);
    return treeComboboxItems(nested).filter((i) => !doomed.has(i.value));
  }, [doomed, items]);
  /**
   * Is this category itself hidden (TASK-1837)? Its OWN flag (or the API's
   * 409 for it). A hidden ANCESTOR hides it from the site too (TASK-2624) —
   * that half is `nearestHidden`, told apart so the texts can name it.
   */
  const isHidden = (id: string) =>
    byId.get(id)?.isActive === false ||
    (refusedHidden?.id === id && refusedHidden.items === items);
  // ДН-2.3: each target says how many products it already holds, so the
  // operator sees where the moved ones will land among. A hidden one stays
  // selectable but says so (TASK-1837) — the tree's «Приховано» in short —
  // and so does a shown one under a hidden ancestor (TASK-2624).
  const targetItems = useMemo(
    () =>
      pickerItems.map((i) => {
        const node = byId.get(i.value);
        const count = node?.subtreeProductCount ?? 0;
        return {
          ...i,
          meta:
            node?.isActive === false
              ? d.targetOptionHidden(count)
              : nearestHidden(byId, i.value) !== null
                ? d.targetOptionUnderHidden(count)
                : d.targetOptionCount(count),
        };
      }),
    [byId, pickerItems],
  );
  // A new category is created ONE level below its parent, so a parent already
  // at the structural cap would be refused by the tree rules — never offered.
  const parentItems = useMemo(
    () =>
      pickerItems
        .filter((i) => (byId.get(i.value)?.depth ?? 1) < MAX_TREE_LEVELS)
        .map((i) =>
          byId.get(i.value)?.isActive === false
            ? { ...i, meta: d.parentOptionHidden }
            : i,
        ),
    [byId, pickerItems],
  );

  /* ── where the products go, as a phrase ─────────────────────────────── */

  const trimmedName = newName.trim();
  const target: string | null =
    mode === "existing"
      ? targetId && byId.has(targetId)
        ? d.targetExisting(byId.get(targetId)!.label)
        : null
      : trimmedName
        ? parentId && byId.has(parentId)
          ? d.targetNewUnder(trimmedName, byId.get(parentId)!.label)
          : d.targetNewRoot(trimmedName)
        : null;

  const subcategoryNames = items
    .filter((i) => descendants.has(i.id))
    .map((i) => i.label);

  // TASK-1837: the picked existing target is hidden — the moved products leave
  // the site. The warning below says so, and ONLY then does the request carry
  // `allowHiddenTarget` (computed in the same render the operator confirms).
  const targetNode =
    mode === "existing" && targetId ? byId.get(targetId) : undefined;
  const hiddenTargetName =
    targetNode && isHidden(targetNode.id) ? targetNode.label : null;
  // TASK-2624: shown itself, but under a hidden ancestor — the storefront
  // hides it all the same (`isCategoryOnSale`), and so does the API's check.
  const hiddenAncestorName =
    targetNode && hiddenTargetName === null
      ? nearestHidden(byId, targetNode.id)
      : null;
  const targetOffSite =
    hiddenTargetName !== null || hiddenAncestorName !== null;
  // A new category under a hidden parent (or ancestor) is created shown, but
  // the storefront hides everything under a hidden ancestor (TASK-2552): the
  // menu will not lead to it and the moved products are off the site.
  const hiddenParentName =
    mode === "new" && parentId ? nearestHidden(byId, parentId) : null;
  const productsOffSite = targetOffSite || hiddenParentName !== null;

  /* ── submit ─────────────────────────────────────────────────────────── */

  const busy = remove.isPending;

  const onValid = (values: CategoryDeleteFormValues) => {
    setServerError(null);
    const body = toDeleteCategoryDto(values, isEmpty, {
      // `impact` is the read this render shows (TASK-2551): its numbers and
      // its fingerprint go together, so a re-read after a 409 sends the new one.
      expectedBranchVersion: impact.branchVersion,
      // `targetOffSite` is what this render shows for THIS target — the
      // consent is given only for a warning the operator has seen.
      allowHiddenTarget:
        !isEmpty &&
        values.mode === "existing" &&
        values.targetId === targetId &&
        targetOffSite,
    });
    const requestMode = isEmpty ? "none" : values.mode;
    const newSlug = slugify(values.name.trim());
    const movedTo =
      values.mode === "existing"
        ? (byId.get(values.targetId)?.label ?? "")
        : values.name.trim();
    // TASK-1841 / TASK-2625: the toast repeats the warning this render showed —
    // naming the target itself, or the hidden category above it that has to
    // be shown (the consent above; the new category's parent chain).
    const hiddenBy: HiddenBy | null =
      body.allowHiddenTarget === true
        ? hiddenTargetName !== null
          ? { name: hiddenTargetName, self: true }
          : hiddenAncestorName !== null
            ? { name: hiddenAncestorName, self: false }
            : null
        : !isEmpty &&
            values.mode === "new" &&
            values.parentId === parentId &&
            hiddenParentName !== null
          ? { name: hiddenParentName, self: false }
          : null;

    remove.mutate(
      { id: categoryId, data: body },
      {
        onSuccess: (response) => {
          // TASK-1775: the server says what it DID — the target's id (also of
          // a category created here) and the real counts, which may differ
          // from the preview if products arrived in between.
          const result = response.data;
          const resultTargetId = result.targetId ?? body.moveToId ?? null;
          void queryClient.invalidateQueries({
            queryKey: getCategoryControllerGetAdminTreeQueryKey(),
          });
          void queryClient.invalidateQueries({
            queryKey:
              getAdminCategoryControllerFindAllWithProductCountQueryKey(),
          });
          if (resultTargetId) {
            // The target's card shows counts and its own deletion preview.
            void queryClient.invalidateQueries({
              queryKey:
                getAdminCategoryControllerFindByIdQueryKey(resultTargetId),
            });
          }
          // The products did not change — their category did: the list shows
          // it in a column and filters by it, and a cached card would save the
          // product back with a tombstoned category id.
          void queryClient.invalidateQueries({
            // `/api/products/admin/` — the list (`…/list`) and every card.
            predicate: ({ queryKey: [url] }) =>
              typeof url === "string" && url.startsWith(PRODUCT_ADMIN_URL),
          });
          // The carousels that pointed into the branch now point at the target
          // (TASK-1776); the carousel table names them from the public tree.
          void queryClient.invalidateQueries({
            predicate: ({ queryKey: [url] }) =>
              typeof url === "string" && url.startsWith(CAROUSELS_URL),
          });
          void queryClient.invalidateQueries({
            queryKey: getCategoryControllerGetCategoryTreeQueryKey(),
          });

          toastResult({
            name,
            target: movedTo,
            result,
            targetId: resultTargetId,
            hiddenBy,
          });

          onClose();
          onDeleted?.();
          // What was deleted no longer resolves; a cached card must not
          // render it again on the way back in.
          forgetDeletedCategories(queryClient, doomed);
        },
        onError: (error) => {
          // TASK-1984 Rule 6b: a refusal about the new category's name — a
          // 400 on `moveToNew.name`, or its derived slug taken — goes under
          // that field, not into the box.
          if (
            requestMode === "new" &&
            placeDeletionFieldError(error, newSlug, setError)
          ) {
            setFocus("name");
            return;
          }
          // The choice stays exactly as it was — only the box appears.
          setServerError(
            deletionErrorMessage(error, {
              mode: requestMode,
              slug: newSlug,
              target: movedTo,
            }),
          );
          if (body.moveToId && deletionErrorIsHiddenTarget(error)) {
            // The warning shows at once; the tree re-read below confirms it.
            setRefusedHidden({ id: body.moveToId, items });
          }
          if (deletionErrorIsStale(error)) {
            void queryClient.invalidateQueries({
              queryKey: getCategoryControllerGetAdminTreeQueryKey(),
            });
            void queryClient.invalidateQueries({
              queryKey: getAdminCategoryControllerFindByIdQueryKey(categoryId),
            });
          }
        },
      },
    );
  };

  /**
   * ДН-2.11, from the server's answer (TASK-1775). «Показати товари» opens
   * the product list filtered by the target — its id comes back in the
   * answer, also for a category created in this dialog.
   *
   * The answer splits what moved: `movedLiveProducts` are the products the
   * list shows (active or hidden), `movedProducts - movedLiveProducts` the
   * soft-deleted ones that moved along (TASK-1836, invariant I1). Both are
   * counted in the delete's own transaction, so products added between the
   * preview and the confirm are named correctly — no guessing from the
   * preview. «Показати товари» only when a live product moved.
   */
  const toastResult = ({
    name: deletedName,
    target,
    result,
    targetId: resultTargetId,
    hiddenBy,
  }: {
    name: string;
    target: string;
    result: CategoryDeletionResultEntity;
    targetId: string | null;
    /**
     * Moved off the site till a category is shown (TASK-1837/1841/2625): the
     * target itself, or the hidden category above it.
     */
    hiddenBy: HiddenBy | null;
  }) => {
    const live = result.movedLiveProducts;
    const deleted = Math.max(0, result.movedProducts - live);
    const carousels = result.switchedCarousels;
    if (live > 0) {
      const message = [
        d.toastMoved(deletedName, live, target),
        ...(hiddenBy
          ? [
              hiddenBy.self
                ? d.toastHiddenTail(target, carousels)
                : d.toastHiddenAncestorTail(hiddenBy.name, carousels),
            ]
          : []),
        ...(deleted > 0 ? [d.toastAlsoDeleted(deleted)] : []),
      ].join(" ");
      toast.success(message, {
        duration: UNDO_TOAST_DURATION_MS,
        ...(resultTargetId
          ? {
              action: {
                label: d.toastShowProducts,
                onClick: () => {
                  router.push(
                    `/products?categoryId=${encodeURIComponent(resultTargetId)}`,
                  );
                },
              },
            }
          : {}),
      });
      return;
    }
    // Nothing visible moved, but carousels may now point at a hidden target.
    const carouselTail =
      hiddenBy && carousels > 0
        ? ` ${
            hiddenBy.self
              ? d.toastHiddenCarousels(target, carousels)
              : d.toastHiddenAncestorCarousels(hiddenBy.name, carousels)
          }`
        : "";
    if (deleted > 0) {
      toast.success(
        `${d.toastMovedDeleted(deletedName, deleted, target)}${carouselTail}`,
      );
    } else {
      toast.success(`${d.toastDone(deletedName)}${carouselTail}`);
    }
  };

  const targetInputId = `${baseId}-target`;
  const nameInputId = `${baseId}-name`;

  /** forms.md Rule 4a: a blocked submit moves focus to what blocks it. */
  const onInvalid = (invalid: FieldErrors<CategoryDeleteFormValues>) => {
    if (invalid.targetId) {
      document.getElementById(targetInputId)?.focus();
    } else if (invalid.name) {
      setFocus("name");
    }
  };

  /* ── render ─────────────────────────────────────────────────────────── */

  const modeHintId = `${baseId}-mode-hint`;
  const targetHintId = `${baseId}-target-hint`;
  const targetErrorId = `${baseId}-target-error`;
  const nameHintId = `${baseId}-name-hint`;
  const nameErrorId = `${baseId}-name-error`;
  const parentInputId = `${baseId}-parent`;
  const parentHintId = `${baseId}-parent-hint`;
  const parentErrorId = `${baseId}-parent-error`;
  const consequencesId = `${baseId}-consequences`;
  const hasChildren = impact.subcategoryCount > 0;

  return (
    <form
      id={formId}
      noValidate
      onSubmit={handleSubmit(onValid, onInvalid)}
      className="flex flex-col gap-4"
      aria-busy={busy}
    >
      {isEmpty ? null : (
        <fieldset
          disabled={busy}
          className="flex min-w-0 flex-col gap-3 disabled:opacity-60"
        >
          <legend className="mb-2 text-sm font-medium text-foreground">
            {d.modeLabel}
          </legend>
          <Controller
            control={control}
            name="mode"
            render={({ field }) => (
              <SegmentedControl<DeleteMode>
                aria-label={d.modeLabel}
                variant="pill"
                value={field.value}
                onValueChange={(next) => {
                  // The other mode's message would otherwise linger under a
                  // field that is no longer on screen.
                  clearErrors();
                  field.onChange(next);
                }}
                options={[
                  { value: "existing", label: d.modeExisting },
                  {
                    value: "new",
                    label: d.modeNew,
                    disabled: !canCreate,
                    describedBy: canCreate ? undefined : modeHintId,
                  },
                ]}
              />
            )}
          />
          {canCreate ? null : (
            <p id={modeHintId} className="text-xs text-muted-foreground">
              {d.modeNewLocked}
            </p>
          )}

          {treeFailed ? (
            // Never an empty picker answering «Такої категорії немає»: the
            // list is not empty, it did not arrive.
            <ErrorState
              message={d.treeLoadError}
              onRetry={onRetryTree}
              isRetrying={treeRetrying}
            />
          ) : null}

          {mode === "existing" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={targetInputId} className="sr-only">
                {d.targetLabel}
              </Label>
              <Controller
                control={control}
                name="targetId"
                render={({ field }) => (
                  <TreeCombobox
                    id={targetInputId}
                    items={targetItems}
                    value={field.value}
                    onChange={field.onChange}
                    placeholder={d.targetPlaceholder}
                    emptyText={d.targetEmpty}
                    isLoading={treeLoading}
                    disabled={busy || treeFailed}
                    showSelectedPath
                    aria-invalid={errors.targetId ? true : undefined}
                    aria-describedby={
                      errors.targetId
                        ? `${targetHintId} ${targetErrorId}`
                        : targetHintId
                    }
                  />
                )}
              />
              <FieldError id={targetErrorId}>
                {errors.targetId?.message}
              </FieldError>
              <p id={targetHintId} className="text-xs text-muted-foreground">
                {targetOffSite ? (
                  <>
                    <Badge variant="secondary" className="mr-1.5">
                      {hiddenTargetName !== null
                        ? d.targetSelectedHidden
                        : d.targetSelectedUnderHidden}
                    </Badge>{" "}
                  </>
                ) : null}
                {d.targetExcluded(name, hasChildren)}
              </p>
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={nameInputId} required>
                  {d.newName}
                </Label>
                {/* No `key`: the field keeps its node — and the caret — for
                    the life of the dialog (forms.md). */}
                <Input
                  id={nameInputId}
                  autoComplete="off"
                  maxLength={NEW_NAME_MAX_LENGTH}
                  aria-required="true"
                  aria-invalid={errors.name ? true : undefined}
                  aria-describedby={
                    errors.name ? `${nameHintId} ${nameErrorId}` : nameHintId
                  }
                  {...register("name")}
                />
                <FieldError id={nameErrorId}>{errors.name?.message}</FieldError>
                <p id={nameHintId} className="text-xs text-muted-foreground">
                  {d.newNameHint(slugify(trimmedName))}
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={parentInputId}>{d.newParent}</Label>
                <Controller
                  control={control}
                  name="parentId"
                  render={({ field }) => (
                    <TreeCombobox
                      id={parentInputId}
                      items={parentItems}
                      value={field.value}
                      onChange={field.onChange}
                      placeholder={d.newParentRoot}
                      clearLabel={d.newParentRoot}
                      emptyText={d.targetEmpty}
                      isLoading={treeLoading}
                      // Without the tree the root is the only known-legal
                      // parent — it stays, nothing else is offered.
                      disabled={busy || treeFailed}
                      showSelectedPath
                      // A server 400 on `moveToNew.parentId` is placed here
                      // (TASK-1984, Rule 6a) — never on a field with no message.
                      aria-invalid={errors.parentId ? true : undefined}
                      aria-describedby={
                        errors.parentId
                          ? `${parentHintId} ${parentErrorId}`
                          : parentHintId
                      }
                    />
                  )}
                />
                <FieldError id={parentErrorId}>
                  {errors.parentId?.message}
                </FieldError>
                <p id={parentHintId} className="text-xs text-muted-foreground">
                  {d.newParentHint(name)}
                </p>
              </div>
            </div>
          )}
        </fieldset>
      )}

      <div className="flex flex-col gap-2">
        <p
          id={consequencesId}
          className="text-xs font-medium text-muted-foreground"
        >
          {d.consequences}
        </p>
        <ul
          aria-labelledby={consequencesId}
          className="flex flex-col rounded-md border border-border"
        >
          <ConsequenceRow
            tone="danger"
            icon={<Trash2Icon />}
            count={d.goneCount(1 + impact.subcategoryCount)}
            text={d.goneText(
              1 + impact.subcategoryCount,
              name,
              impact.subcategoryCount,
            )}
            sub={
              isEmpty
                ? d.goneSubEmpty
                : hasChildren && subcategoryNames.length > 0
                  ? d.goneSubNames(
                      subcategoryNames
                        .slice(0, NAMED_SUBCATEGORIES)
                        .join(" · "),
                      Math.max(
                        0,
                        impact.subcategoryCount -
                          Math.min(
                            subcategoryNames.length,
                            NAMED_SUBCATEGORIES,
                          ),
                      ),
                    )
                  : d.goneSubOne
            }
          />
          {/* ДН-2.2: until the target is known only the loss is certain —
              where things go is not a fact yet, so it is not shown. */}
          {!isEmpty && target !== null ? (
            <>
              {impact.productCount > 0 ? (
                <ConsequenceRow
                  // TASK-1837 / TASK-2610: «не ховається» would be false for a hidden
                  // target and for a new one under a hidden parent or ancestor.
                  tone={productsOffSite ? "warning" : "neutral"}
                  icon={<PackageIcon />}
                  count={d.productsCount(impact.productCount)}
                  text={d.productsText(impact.productCount, target)}
                  sub={[
                    productsOffSite ? d.productsSubHidden : d.productsSub,
                    impact.deletedProductCount > 0
                      ? d.productsDeletedToo(impact.deletedProductCount)
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" ")}
                />
              ) : impact.deletedProductCount > 0 ? (
                <ConsequenceRow
                  icon={<PackageIcon />}
                  count={d.deletedOnlyCount(impact.deletedProductCount)}
                  text={d.productsText(impact.deletedProductCount, target)}
                  sub={d.deletedOnlySub}
                />
              ) : null}
              {impact.carouselCount > 0 ? (
                <ConsequenceRow
                  // TASK-1841: a hidden target (or one under a hidden
                  // ancestor, TASK-2624) leaves the carousel empty.
                  tone={targetOffSite ? "warning" : "neutral"}
                  icon={<GalleryHorizontalEndIcon />}
                  count={d.carouselsCount(impact.carouselCount)}
                  text={d.carouselsText(
                    impact.carouselCount,
                    impact.carousels
                      .slice(0, NAMED_CAROUSELS)
                      .map((c) => c.name),
                    target,
                  )}
                  sub={
                    targetOffSite
                      ? d.carouselsSubHidden(impact.carouselCount)
                      : d.carouselsSub(impact.carouselCount)
                  }
                />
              ) : null}
            </>
          ) : null}
          {isEmpty || target !== null ? (
            <ConsequenceRow
              icon={<LinkIcon />}
              count={d.address}
              text={d.addressText(slug)}
              sub={isEmpty ? d.addressSubEmpty : d.addressSub}
            />
          ) : null}
        </ul>
      </div>

      {!isEmpty && hiddenTargetName !== null ? (
        <Callout variant="warning">
          {d.hiddenTargetWarning(
            hiddenTargetName,
            impact.productCount,
            impact.carouselCount,
          )}
        </Callout>
      ) : null}

      {!isEmpty && hiddenAncestorName !== null && targetNode ? (
        <Callout variant="warning">
          {d.hiddenAncestorWarning(
            targetNode.label,
            hiddenAncestorName,
            impact.productCount,
            impact.carouselCount,
          )}
        </Callout>
      ) : null}

      {!isEmpty && hiddenParentName !== null ? (
        <Callout variant="muted">
          {d.newParentHiddenNote(hiddenParentName)}
        </Callout>
      ) : null}

      {/* Templates speak to products: a branch of empty subcategories (or
          one only carousels point into) still needs a target, but has no
          product a template could reshape. */}
      {!isEmpty &&
      target !== null &&
      impact.productCount + impact.deletedProductCount > 0 ? (
        <Callout variant="warning">{d.templatesWarning(target)}</Callout>
      ) : null}

      <FormAlert title={d.errorTitle}>{serverError}</FormAlert>
    </form>
  );
}

/** The hidden category the moved products wait on (TASK-2625). */
interface HiddenBy {
  name: string;
  /** `true` — the target itself; `false` — a hidden category above it. */
  self: boolean;
}

/** One line of «Що станеться»: a bold count, what happens, and why. */
function ConsequenceRow({
  tone = "neutral",
  icon,
  count,
  text,
  sub,
}: {
  tone?: "neutral" | "danger" | "warning";
  icon: ReactNode;
  count: string;
  text: string;
  sub: string;
}) {
  return (
    <li
      data-tone={tone}
      className="flex items-start gap-2.5 border-t border-border px-3 py-2.5 text-sm text-foreground first:border-t-0"
    >
      <span
        aria-hidden="true"
        className={cn(
          "mt-0.5 shrink-0 [&_svg]:size-4",
          tone === "danger"
            ? "text-destructive"
            : tone === "warning"
              ? "text-warning"
              : "text-muted-foreground",
        )}
      >
        {icon}
      </span>
      <span className="min-w-0">
        <span className="font-semibold tabular-nums">{count}</span> {text}
        <span className="block text-xs text-muted-foreground">{sub}</span>
      </span>
    </li>
  );
}

/**
 * The name of `id` or of its nearest ancestor that is hidden (TASK-1837), or
 * `null` when the whole chain is shown. A category under a hidden ancestor is
 * unreachable from the storefront menu even while its own flag is on.
 */
function nearestHidden(
  byId: Map<string, CategoryTreeItem>,
  id: string,
): string | null {
  const seen = new Set<string>();
  let node = byId.get(id);
  while (node && !seen.has(node.id)) {
    if (!node.isActive) return node.label;
    seen.add(node.id);
    node = node.parentId ? byId.get(node.parentId) : undefined;
  }
  return null;
}

/**
 * Rebuild the nested shape `treeComboboxItems` walks from the flat, ordered
 * tree (array order within a parent IS sibling order), so the picker and the
 * subtree exclusion read the SAME `flattenAdminCategoryTree` result.
 */
function flattenNested(items: CategoryTreeItem[]) {
  interface Node {
    id: string;
    name: string;
    children: Node[];
  }
  const nodes = new Map<string, Node>(
    items.map((i) => [i.id, { id: i.id, name: i.label, children: [] }]),
  );
  const roots: Node[] = [];
  for (const item of items) {
    const node = nodes.get(item.id)!;
    const parent = item.parentId ? nodes.get(item.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}
