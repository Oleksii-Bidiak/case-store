"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  categoryNamesById,
  useCategoryControllerGetAdminTree,
  useCategoryControllerGetCategoryTree,
} from "@/entities/category";
import { PERM } from "@/entities/permission";
import {
  skippedProductsMessage,
  useProductControllerAdminFindAll,
  type ProductEntity,
} from "@/entities/product";
import {
  useProductSelectionPrune,
  type ProductSelectionFilter,
} from "../model/use-product-selection-prune";
import { usePrunedSelectionNote } from "../model/use-pruned-selection-note";
import { useProductGroupControllerFindAll } from "@/entities/product-group";
import { useAuth } from "@/entities/session";
import { useProductStatusSetter } from "@/features/product-status-toggle";
import { useProductBulkStatus } from "@/features/product-bulk-status";
import { useProductBulkColor } from "@/features/product-bulk-color";
import { useProductBulkGroup } from "@/features/product-bulk-group";
import {
  BulkCompatDialog,
  useProductBulkCompat,
} from "@/features/product-bulk-compat";
import { useProductBulkUndo } from "@/features/product-bulk-undo";
import { useRegistryUndoOffer } from "@/shared/lib/bulk-undo";
import { ProductDeleteAction } from "@/features/product-delete";
import {
  ProductRestoreDialog,
  type RestorableProduct,
} from "@/features/product-restore";
import { useUrlParams } from "@/shared/lib/use-url-params";
import { useTableSort } from "@/shared/lib/use-table-sort";
import { toast } from "@/shared/ui/toast";
import {
  Button,
  Callout,
  DataRegistry,
  LiveAnnouncer,
  SummaryValue,
  useAnnouncer,
  pageSizeFrom,
  treeComboboxItems,
  useDataRegistry,
  type FilterChip,
  type RowActionItem,
} from "@/shared/ui";
import { dict } from "@/shared/config";
import { colorsInUse, countLabel } from "@/shared/lib";
import { MoveToGroupDialog } from "./move-to-group-dialog";
import { SetColorDialog } from "./set-color-dialog";
import {
  EMPTY_PRODUCT_FILTERS,
  ProductFilterSheet,
  useProductFilterBrands,
  useProductFilterDevices,
  type ProductFilters,
} from "./product-filter-sheet";
import {
  productCardRenderer,
  productColumns,
} from "./product-registry-columns";

const d = dict.products;
const t = d.bulk;

/** The registry's settings key — and, per user, its kept selection's. */
const PRODUCT_TABLE_ID = "products";

/* ── quick views ────────────────────────────────────────────────────────── */

type ViewId = "all" | "active" | "hidden" | "out" | "deleted";

/**
 * Each quick view is a PRESET of the three URL params the old selects wrote
 * (`status`, `stock`, `deleted`), so every link shared before wave 198 —
 * `?status=hidden`, `?stock=out`, `?deleted=only` — still opens the same list,
 * now with its view highlighted.
 */
const VIEW_PARAMS: Record<
  ViewId,
  { status?: string; stock?: string; deleted?: string }
> = {
  all: {},
  active: { status: "active" },
  hidden: { status: "hidden" },
  out: { stock: "out" },
  deleted: { deleted: "only" },
};

const VIEW_ORDER: readonly ViewId[] = [
  "all",
  "active",
  "hidden",
  "out",
  "deleted",
];

function viewOf(status: string, stock: string, deleted: string): ViewId | "" {
  for (const id of VIEW_ORDER) {
    const preset = VIEW_PARAMS[id];
    if (
      (preset.status ?? "") === status &&
      (preset.stock ?? "") === stock &&
      (preset.deleted ?? "") === deleted
    ) {
      return id;
    }
  }
  return "";
}

/** The listing filter each quick view stands for — for its counter. */
const VIEW_QUERY: Record<
  ViewId,
  { isActive?: boolean; outOfStock?: boolean; deleted?: boolean }
> = {
  all: {},
  active: { isActive: true },
  hidden: { isActive: false },
  out: { outOfStock: true },
  deleted: { deleted: true },
};

/**
 * The counters on the quick views: the API's own `meta.total` of a one-row
 * request per view — never a number derived from the page on screen. They
 * count the whole catalogue (like the artboard's «Усі 178» next to «Знайдено
 * 12»), so they answer "how big is each worklist", not "how many match".
 */
function useViewCount(view: ViewId) {
  return useProductControllerAdminFindAll({
    page: 1,
    limit: 1,
    ...VIEW_QUERY[view],
  });
}

function sortLabel(sortBy: string, sortOrder: "asc" | "desc"): string {
  const asc = sortOrder === "asc";
  switch (sortBy) {
    case "name":
      return asc ? d.sortNameAsc : d.sortNameDesc;
    case "price":
      return asc ? d.sortPriceAsc : d.sortPriceDesc;
    case "stock":
      return asc ? d.sortStockAsc : d.sortStockDesc;
    case "deletedAt":
      return asc ? d.sortDeletedAsc : d.sortDeletedDesc;
    default:
      return asc ? d.sortCreatedAsc : d.sortCreatedDesc;
  }
}

const digitsOnly = (value: string | null) =>
  value && /^\d+$/.test(value) ? value : "";

/**
 * The product list on the shared registry (wave 198, TASK-1048,
 * ProductsProposal Т1–Т7). What moved where, so nothing the old table did is
 * lost:
 *
 * - the three selects (status, stock, deleted) → the quick views AND the
 *   «Фільтри» sheet, writing the very same URL params;
 * - the per-row status toggle → a read-only «Показується / Приховано» badge and
 *   «⋯ → Показати / Приховати» (`products:write`, TASK-1323);
 * - «Редагувати» and «Видалити» → «⋯» (`products:write` / `products:delete`);
 * - the bulk bar → the registry's permanent bar (TASK-838) with the same four
 *   actions; the persistent «Скасувати останню масову дію» (TASK-837) → the
 *   bar's «⋯», plus a «Скасувати» toast after every bulk write;
 * - «Створено» and its sort → «Колонки» (hidden by default; «Оновлено» shows).
 *
 * Every bulk endpoint — and so the undo — needs `products:write`. Without it
 * there is no checkbox column, no bulk bar and no «Додати товар» (Т6).
 *
 * «Видалені» (TASK-656, Т8–Т12) is a worklist of one action: an outline
 * «Відновити» in the trailing cell (`products:delete`), no «⋯», no checkboxes,
 * no bulk bar and no «Додати товар». The explanation above the summary says
 * what a deleted product is and — to whoever has the button — that it comes
 * back hidden.
 *
 * The selection survives paging (registry rule). The undo snapshot therefore
 * reads every row the operator has SEEN this visit, not just the page on
 * screen — a product picked on page 1 and acted on from page 2 still gets its
 * previous value back.
 *
 * Since TASK-2530 the selection also survives a reload and every bulk action
 * (remembered per user in this browser). The kept ids that are not on screen
 * are re-checked against the current filter: what left it or was deleted is
 * dropped with one line in the bulk bar, and what came back joins the seen
 * rows, so the undo snapshot covers a pick made before the reload.
 *
 * `LiveAnnouncer` wraps the view: the bulk hooks announce through
 * `useAnnouncer()`, which must run BELOW the provider.
 */
export function AdminProductTable() {
  return (
    <LiveAnnouncer>
      <AdminProductTableView />
    </LiveAnnouncer>
  );
}

function AdminProductTableView() {
  const searchParams = useSearchParams();
  const updateParams = useUrlParams();
  const deletedParam = searchParams.get("deleted") ?? "";
  const isDeletedView = deletedParam === "only";
  // Т8: «Видалені» reads newest-DELETION-first until a column is picked — the
  // product removed by mistake a minute ago belongs on page 1 (TASK-656).
  // Sent explicitly rather than left to the API's own default so the summary
  // line can never name a sort the request did not ask for.
  const {
    sortBy: requestedSortBy,
    sortOrder,
    onSort,
  } = useTableSort(
    searchParams,
    updateParams,
    isDeletedView ? "deletedAt" : "createdAt",
  );
  // A `?sortBy=deletedAt` carried over from «Видалені» means nothing on a live
  // list — the API falls back to `createdAt`, so the request and the summary
  // line say so too instead of naming a sort that did not happen.
  const sortBy =
    !isDeletedView && requestedSortBy === "deletedAt"
      ? "createdAt"
      : requestedSortBy;
  const { can, arePermissionsLoading, userId } = useAuth();
  const canWrite = can(PERM.productsWrite);
  const canDelete = can(PERM.productsDelete);

  const searchParam = searchParams.get("search") ?? "";
  const page = Math.max(1, Number(searchParams.get("page")) || 1);
  const pageSize = pageSizeFrom(searchParams);
  const statusParam = searchParams.get("status") ?? "";
  const stockParam = searchParams.get("stock") ?? "";
  const categoryParam = searchParams.get("categoryId") ?? "";
  const brandParam = searchParams.get("brandId") ?? "";
  const deviceParam = searchParams.get("deviceModelId") ?? "";
  const minPriceParam = digitsOnly(searchParams.get("minPrice"));
  const maxPriceParam = digitsOnly(searchParams.get("maxPrice"));

  // The filter alone — also what a kept selection is re-checked against.
  const listFilter: ProductSelectionFilter = {
    search: searchParam || undefined,
    isActive:
      statusParam === "active"
        ? true
        : statusParam === "hidden"
          ? false
          : undefined,
    outOfStock: stockParam === "out" ? true : undefined,
    inStock: stockParam === "in" ? true : undefined,
    // Sent only when asked for: an absent flag means "live products".
    deleted: isDeletedView ? true : undefined,
    categoryId: categoryParam || undefined,
    brandId: brandParam || undefined,
    deviceModelId: deviceParam || undefined,
    minPrice: minPriceParam ? Number(minPriceParam) : undefined,
    maxPrice: maxPriceParam ? Number(maxPriceParam) : undefined,
  };

  const { data, isLoading, isFetching, isError, refetch, dataUpdatedAt } =
    useProductControllerAdminFindAll({
      page,
      limit: pageSize,
      sortBy,
      sortOrder,
      ...listFilter,
    });

  const viewCounts = {
    all: useViewCount("all"),
    active: useViewCount("active"),
    hidden: useViewCount("hidden"),
    out: useViewCount("out"),
    deleted: useViewCount("deleted"),
  };

  // TASK-717: the category of a product is a LEAF, often three levels down, so
  // names come from the whole tree — the admin tree for a `categories:write`
  // holder, the public (active-only, levels 1–4) tree otherwise.
  const canReadAdminTree = can(PERM.categoriesWrite);
  const adminTreeQuery = useCategoryControllerGetAdminTree({
    query: { enabled: canReadAdminTree },
  });
  const publicTreeQuery = useCategoryControllerGetCategoryTree({
    query: { enabled: !canReadAdminTree },
  });
  const tree = canReadAdminTree
    ? adminTreeQuery.data?.data
    : publicTreeQuery.data?.data;
  const categoryNames = useMemo(() => categoryNamesById(tree), [tree]);
  const categoryItems = useMemo(() => treeComboboxItems(tree), [tree]);

  // Names for the brand / device chips — asked only while such a filter is
  // applied. The sheet reads the same two lists (same cache entries) on open.
  const brandsQuery = useProductFilterBrands(Boolean(brandParam));
  const devicesQuery = useProductFilterDevices(Boolean(deviceParam));

  const products = useMemo(() => data?.data ?? [], [data]);
  const total = data?.meta?.total;
  const totalPages = data?.meta?.totalPages ?? 1;

  const columns = useMemo(
    () => productColumns({ isDeletedView, categoryNames }),
    [categoryNames, isDeletedView],
  );
  const renderCard = useMemo(
    () => productCardRenderer({ isDeletedView }),
    [isDeletedView],
  );

  const filterKey = [
    searchParam,
    statusParam,
    stockParam,
    deletedParam,
    categoryParam,
    brandParam,
    deviceParam,
    minPriceParam,
    maxPriceParam,
  ].join("|");

  const registry = useDataRegistry({
    tableId: PRODUCT_TABLE_ID,
    columns,
    rows: products,
    getRowId: getProductId,
    selectionResetKey: filterKey,
    // TASK-2530: the pick survives a reload and every bulk action, per user.
    persistSelection: { tableId: PRODUCT_TABLE_ID, userId },
  });
  const { selection } = registry;

  // Every row seen this visit, for the undo snapshot (see the doc comment).
  const seenRows = useRef(new Map<string, ProductEntity>());
  useEffect(() => {
    for (const product of products) seenRows.current.set(product.id, product);
  }, [products]);

  /* ── kept selection: re-checked against the filter (TASK-2530) ─────── */

  const { announcePolite } = useAnnouncer();
  // TASK-2709: the line about dropped picks is kept with the selection, so it
  // outlives a reload; a new filter drops it, as it drops the selection.
  const prunedNote = usePrunedSelectionNote({
    tableId: PRODUCT_TABLE_ID,
    userId,
    resetKey: filterKey,
  });
  const { add: addPruned } = prunedNote;
  const pageIds = useMemo(() => products.map(getProductId), [products]);
  const { deselect } = selection;
  const rememberRows = useCallback((rows: readonly ProductEntity[]) => {
    for (const row of rows) seenRows.current.set(row.id, row);
  }, []);
  const dropPruned = useCallback(
    (ids: string[]) => {
      deselect(ids);
      addPruned(ids.length);
      announcePolite(d.selectionPruned(ids.length));
    },
    [addPruned, announcePolite, deselect],
  );
  const isRecheckingSelection = useProductSelectionPrune({
    selectedIds: selection.selectedIds,
    pageIds,
    filter: listFilter,
    enabled: canWrite && !isDeletedView && !isLoading,
    onRows: rememberRows,
    onPruned: dropPruned,
  });

  /* ── bulk writes + undo ────────────────────────────────────────────── */

  const bulkUndo = useProductBulkUndo();
  const pendingStatus = useRef<boolean>(true);

  const bulk = useProductBulkStatus({
    // TASK-2530: the selection is kept after every bulk write (no clear);
    // `offerUndo` stays the last call so the undo announcement is unchanged.
    onSuccess: ({ updatedCount, skipped }) => {
      if (!pendingStatus.current) {
        offerUndo(d.toastHidden);
        return;
      }
      // TASK-2573: a bulk show writes only ready products. Nothing written ⇒
      // no success and nothing to undo — only the report of what stayed hidden.
      if (updatedCount > 0) {
        offerUndo(d.toastShown, {
          count: updatedCount,
          skippedIds: skipped.map((item) => item.id),
        });
      }
      if (skipped.length > 0) toast.error(skippedProductsMessage(skipped));
    },
  });

  const [isGroupDialogOpen, setGroupDialogOpen] = useState(false);
  // Fetched only once the dialog is open (TASK-423).
  const groupsQuery = useProductGroupControllerFindAll(undefined, {
    query: { enabled: isGroupDialogOpen },
  });
  const bulkGroup = useProductBulkGroup({
    onSuccess: () => {
      setGroupDialogOpen(false);
      offerUndo(d.toastGrouped);
    },
  });

  const [isColorDialogOpen, setColorDialogOpen] = useState(false);
  const bulkColor = useProductBulkColor({
    onSuccess: () => {
      setColorDialogOpen(false);
      offerUndo(d.toastColored);
    },
  });

  // TASK-1955: «Сумісність…» — a devices:write action, so it has its own gate
  // inside the products:write bulk bar. No undo toast: add and remove undo each
  // other, and the action log keeps every run — so every run asks first and
  // lists the products (TASK-2539).
  const canEditCompat = can(PERM.devicesWrite);
  const [isCompatDialogOpen, setCompatDialogOpen] = useState(false);
  // The selected rows, captured when the dialog opens: the selection survives
  // paging, so they come from every row seen this visit, with their current
  // compat (the admin list carries it since TASK-1955).
  const [compatRows, setCompatRows] = useState<ProductEntity[]>([]);
  const bulkCompat = useProductBulkCompat({
    onSuccess: () => {
      setCompatDialogOpen(false);
    },
    // TASK-2539: no undo here, so every compat prompt names the products.
    nameOf: (id) => seenRows.current.get(id)?.name,
  });

  const isMutating =
    bulk.isPending ||
    bulkGroup.isPending ||
    bulkColor.isPending ||
    bulkCompat.isPending ||
    bulkUndo.isPending;
  // The undo snapshot is read from the rows seen so far (TASK-2530 keeps the
  // selection across writes and reloads): while the list or the kept-selection
  // re-check is still reading, it would miss rows or hold their values from
  // before the last write, and the undo would put back the wrong thing.
  const isSnapshotStale = isFetching || isRecheckingSelection;
  const bulkDisabled = isMutating || isSnapshotStale;
  // The toast, the «⋯» item and the click-time staleness check (TASK-2539).
  // Gated on every forward write: an undo replayed while a newer one is in
  // flight would land first and let that write commit an offer that can never
  // be reached (TASK-837). The forward hooks above call `offerUndo` only from
  // their `onSuccess`, long after this line has run.
  const { offerUndo, overflowItem: undoItem } = useRegistryUndoOffer({
    bulkUndo,
    forwardPending: isMutating,
    label: t.undo,
    itemForms: d.itemForms,
  });

  const selectedIds = () => [...selection.selectedIds];
  const snapshotRows = (ids: readonly string[]) =>
    ids
      .map((id) => seenRows.current.get(id))
      .filter((row): row is ProductEntity => row !== undefined);

  const setStatus = (isActive: boolean) => {
    const ids = selectedIds();
    pendingStatus.current = isActive;
    bulkUndo.prepare("status", ids, snapshotRows(ids), isActive);
    bulk.setStatus(ids, isActive);
  };

  /* ── row actions ───────────────────────────────────────────────────── */

  const statusSetter = useProductStatusSetter();
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);

  const rowActions = (product: ProductEntity): RowActionItem[] => {
    const items: RowActionItem[] = [
      { label: d.rowOpen, href: `/products/${product.id}` },
    ];
    if (canWrite) {
      items.push({
        label: dict.common.edit,
        href: `/products/${product.id}/edit`,
      });
    }
    items.push({
      label: d.rowPreview,
      href: `/products/preview/${product.slug}`,
      newTab: true,
    });
    if (canWrite) {
      items.push({
        label: product.isActive
          ? dict.statusToggle.productDeactivate
          : dict.statusToggle.productActivate,
        onSelect: () => statusSetter.setActive(product, !product.isActive),
        disabled: statusSetter.isPending,
        separatorBefore: true,
      });
    }
    if (canDelete) {
      items.push({
        label: d.rowDelete,
        onSelect: () => setDeleteTarget({ id: product.id, name: product.name }),
        destructive: true,
        separatorBefore: !canWrite,
      });
    }
    return items;
  };

  /* ── «Видалені»: restore (TASK-656) ─────────────────────────────────── */

  const [restoreTarget, setRestoreTarget] = useState<RestorableProduct | null>(
    null,
  );

  // `can()` answers false until the permissions arrive, so the button never
  // flashes in for a session that will turn out not to have it.
  const restoreAction =
    isDeletedView && canDelete
      ? (product: ProductEntity) => (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-md:h-11"
            aria-label={d.restoreActionAria(product.name)}
            onClick={() =>
              setRestoreTarget({
                id: product.id,
                name: product.name,
                slug: product.slug,
                sku: product.sku,
              })
            }
          >
            {d.restoreAction}
          </Button>
        )
      : isDeletedView && arePermissionsLoading
        ? // Keep the wide trailing cell reserved while the rights load, so the
          // columns do not jump when the button arrives.
          () => null
        : undefined;

  const deletedNotice = isDeletedView ? (
    <Callout>
      {d.deletedNotice}{" "}
      {canDelete ? (
        <>
          {d.deletedNoticeRestoreLead}{" "}
          <b className="font-semibold">{d.deletedNoticeRestoreHidden}</b>{" "}
          {d.deletedNoticeRestoreTail}
        </>
      ) : arePermissionsLoading ? null : (
        d.deletedNoticeNoRight
      )}
    </Callout>
  ) : null;

  /* ── filters, chips ────────────────────────────────────────────────── */

  const activeView = viewOf(statusParam, stockParam, deletedParam);

  const applied: ProductFilters = {
    status: isDeletedView
      ? "deleted"
      : statusParam === "active" || statusParam === "hidden"
        ? statusParam
        : "",
    stock: stockParam === "in" || stockParam === "out" ? stockParam : "",
    categoryId: categoryParam,
    brandId: brandParam,
    minPrice: minPriceParam,
    maxPrice: maxPriceParam,
    deviceModelId: deviceParam,
  };

  const clear = (...keys: string[]) =>
    updateParams(
      Object.fromEntries([...keys, "page"].map((key) => [key, undefined])),
    );

  const chips: FilterChip[] = [];
  // A combination a quick view already shows needs no chip as well.
  if (!activeView) {
    if (applied.status && applied.status !== "deleted") {
      chips.push({
        key: "status",
        label: d.chipStatus(
          applied.status === "active"
            ? d.filterStatusActive
            : d.filterStatusHidden,
        ),
        onRemove: () => clear("status"),
      });
    }
    if (isDeletedView) {
      chips.push({
        key: "deleted",
        label: d.chipStatus(d.filterDeleted),
        onRemove: () => clear("deleted"),
      });
    }
    if (applied.stock) {
      chips.push({
        key: "stock",
        label: d.chipStock(
          applied.stock === "in" ? d.filterStockIn : d.filterStockOut,
        ),
        onRemove: () => clear("stock"),
      });
    }
  }
  if (categoryParam) {
    chips.push({
      key: "category",
      label: d.chipCategory(
        categoryNames.get(categoryParam) ?? d.cardEmptyValue,
      ),
      onRemove: () => clear("categoryId"),
    });
  }
  if (brandParam) {
    chips.push({
      key: "brand",
      label: d.chipBrand(
        brandsQuery.brands.find((brand) => brand.id === brandParam)?.name ??
          d.cardEmptyValue,
      ),
      onRemove: () => clear("brandId"),
    });
  }
  if (minPriceParam || maxPriceParam) {
    chips.push({
      key: "price",
      label: d.chipPrice(minPriceParam, maxPriceParam),
      onRemove: () => clear("minPrice", "maxPrice"),
    });
  }
  if (deviceParam) {
    chips.push({
      key: "device",
      label: d.chipDevice(
        devicesQuery.items.find((item) => item.value === deviceParam)?.label ??
          d.cardEmptyValue,
      ),
      onRemove: () => clear("deviceModelId"),
    });
  }

  const isFiltered = Boolean(
    statusParam ||
    stockParam ||
    categoryParam ||
    brandParam ||
    deviceParam ||
    minPriceParam ||
    maxPriceParam,
  );

  const viewItems = VIEW_ORDER.map((id) => ({
    id,
    label:
      id === "all"
        ? d.viewAll
        : id === "active"
          ? d.viewActive
          : id === "hidden"
            ? d.viewHidden
            : id === "out"
              ? d.viewOut
              : d.filterDeleted,
    count: viewCounts[id].data?.meta?.total,
  }));

  const refreshAll = () => {
    void refetch();
    for (const id of VIEW_ORDER) void viewCounts[id].refetch();
  };

  const selectable = canWrite && !isDeletedView;

  return (
    <>
      <DataRegistry
        registry={registry}
        title={d.heading}
        headerActions={
          // Т8: nothing is created from the list of deleted products.
          canWrite && !isDeletedView ? (
            <Button asChild>
              <Link href="/products/new">{d.add}</Link>
            </Button>
          ) : null
        }
        quickViews={{
          items: viewItems,
          activeId: activeView,
          onChange: (id) => {
            const preset = VIEW_PARAMS[id as ViewId];
            updateParams({
              status: preset.status,
              stock: preset.stock,
              deleted: preset.deleted,
              page: undefined,
            });
          },
        }}
        search={{
          value: searchParam,
          placeholder: d.searchPlaceholder,
          label: d.searchAria,
        }}
        filters={{
          count: chips.length,
          renderSheet: ({ open, onOpenChange }) => (
            <ProductFilterSheet
              open={open}
              onOpenChange={onOpenChange}
              applied={applied}
              categories={categoryItems}
              onApply={(next) =>
                updateParams({
                  status:
                    next.status === "active" || next.status === "hidden"
                      ? next.status
                      : undefined,
                  deleted: next.status === "deleted" ? "only" : undefined,
                  stock: next.stock || undefined,
                  categoryId: next.categoryId || undefined,
                  brandId: next.brandId || undefined,
                  deviceModelId: next.deviceModelId || undefined,
                  minPrice: next.minPrice || undefined,
                  maxPrice: next.maxPrice || undefined,
                  page: undefined,
                })
              }
            />
          ),
        }}
        views={{ defaultName: d.viewDefault, defaultQuickViewId: "all" }}
        onRefresh={refreshAll}
        isRefreshing={isFetching}
        notice={deletedNotice}
        chips={chips}
        onClearAllChips={() =>
          updateParams({
            ...Object.fromEntries(
              Object.keys(EMPTY_PRODUCT_FILTERS).map((key) => [key, undefined]),
            ),
            status: undefined,
            stock: undefined,
            deleted: undefined,
            page: undefined,
          })
        }
        summary={
          total === undefined ? null : isDeletedView ? (
            <>
              {d.deletedSummary} <SummaryValue>{total}</SummaryValue>
            </>
          ) : (
            <>
              {d.summaryFound}{" "}
              <SummaryValue>{countLabel(total, d.itemForms)}</SummaryValue>
            </>
          )
        }
        sortLabel={sortLabel(sortBy, sortOrder)}
        updatedAt={dataUpdatedAt || undefined}
        itemForms={d.itemForms}
        getRowLabel={getProductName}
        getRowHref={
          isDeletedView ? undefined : (product) => `/products/${product.id}`
        }
        rowActions={isDeletedView ? undefined : rowActions}
        rowAction={restoreAction}
        sort={{ sortBy, sortOrder, onSort }}
        totals
        // Т8: «Видалених на сторінці: 3» — not «Разом … товари».
        totalsLabel={isDeletedView ? d.deletedTotalsOnPage : undefined}
        // Т1/Т8: the label lines up with the names, not under «Фото».
        totalsLabelFrom="name"
        renderCard={renderCard}
        selectable={selectable}
        bulk={{
          idleHint: d.bulkIdleHint,
          isPending: isMutating,
          overflowWhenIdle: true,
          overflow: [undoItem],
          notice:
            prunedNote.count > 0
              ? d.selectionPruned(prunedNote.count)
              : undefined,
          // The line is about the selection just cleared — it goes with it.
          onCleared: prunedNote.clear,
          actions: (
            <>
              {canEditCompat ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={bulkDisabled}
                  onClick={() => {
                    setCompatRows(snapshotRows(selectedIds()));
                    setCompatDialogOpen(true);
                  }}
                >
                  {dict.bulkCompat.action}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={bulkDisabled}
                onClick={() => setStatus(true)}
              >
                {d.bulkShow}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={bulkDisabled}
                onClick={() => setStatus(false)}
              >
                {d.bulkHide}
              </Button>
              {/* No bulk delete, on purpose: a soft delete frees slug and
                  артикул, and the API has no bulk form of it either. */}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={bulkDisabled}
                onClick={() => setGroupDialogOpen(true)}
              >
                {d.bulkGroup}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={bulkDisabled}
                onClick={() => setColorDialogOpen(true)}
              >
                {d.bulkColor}
              </Button>
            </>
          ),
        }}
        isLoading={isLoading}
        isError={isError}
        errorMessage={d.loadError}
        onRetry={() => void refetch()}
        isRetrying={isFetching}
        isRefetching={isFetching && !isLoading}
        emptyState={d.empty}
        searchQuery={searchParam || undefined}
        isFiltered={isFiltered}
        pagination={{ page, totalPages, pageSize }}
      />

      {/* TASK-812: the hide / clear-colour AlertDialogs (portalled). */}
      {bulk.confirmDialog}
      {bulkColor.confirmDialog}
      {bulkCompat.confirmDialog}

      <BulkCompatDialog
        open={isCompatDialogOpen}
        onOpenChange={setCompatDialogOpen}
        rows={compatRows}
        isPending={bulkCompat.isPending}
        onConfirm={(change) => bulkCompat.run(selectedIds(), change)}
      />

      <MoveToGroupDialog
        open={isGroupDialogOpen}
        onOpenChange={setGroupDialogOpen}
        selectedCount={selection.selectedCount}
        groups={groupsQuery.data?.data ?? []}
        isLoadingGroups={groupsQuery.isLoading}
        isPending={bulkGroup.isPending}
        canCreate={canWrite}
        onConfirm={(groupId) => {
          const ids = selectedIds();
          bulkUndo.prepare("group", ids, snapshotRows(ids), groupId);
          bulkGroup.setGroup(ids, groupId);
        }}
      />

      <SetColorDialog
        open={isColorDialogOpen}
        onOpenChange={setColorDialogOpen}
        selectedCount={selection.selectedCount}
        // Suggestions come from the rows on screen — the neighbourhood whose
        // spelling the operator should match.
        suggestions={colorsInUse(products)}
        isPending={bulkColor.isPending}
        onConfirm={(color) => {
          const ids = selectedIds();
          bulkUndo.prepare("color", ids, snapshotRows(ids), color);
          bulkColor.setColor(ids, color);
        }}
      />

      {deleteTarget ? (
        <ProductDeleteAction
          productId={deleteTarget.id}
          name={deleteTarget.name}
          open
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
        />
      ) : null}

      <ProductRestoreDialog
        product={restoreTarget}
        onOpenChange={(open) => {
          if (!open) setRestoreTarget(null);
        }}
      />
    </>
  );
}

function getProductId(product: ProductEntity): string {
  return product.id;
}

function getProductName(product: ProductEntity): string {
  return product.name;
}
