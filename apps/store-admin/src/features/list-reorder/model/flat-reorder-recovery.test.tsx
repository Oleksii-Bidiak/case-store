/**
 * Every flat reorder adapter against the G8 API contract (TASK-2606, TASK-2607).
 *
 * - The PATCH carries `expectedIds`: the exact order the tab loaded.
 * - After a 409 `REORDER_STALE` the list is RE-READ — a request reaches the
 *   server even under the app's five-minute `staleTime` — and the fresh order
 *   is what the screen shows.
 * - After a 404 `REORDER_NOT_FOUND` the list is re-read too, and the message
 *   names no row (the missing one is not necessarily the dragged one).
 *
 * The harness reads the list from the query cache the way the widgets do, with
 * a QueryClient configured like `app/providers.tsx`, so a recovery read that
 * forgets `staleTime: 0` is a test failure rather than a silent no-op.
 */

import { http, HttpResponse } from "msw";
import {
  QueryClient,
  useQuery,
  type QueryKey,
  type UseQueryOptions,
} from "@tanstack/react-query";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { LiveAnnouncer } from "@/shared/ui";
import { resetReorderLock } from "@/shared/lib/reorder-lock";
import type { ReorderLifecycleApi } from "@/shared/lib/list-reorder";
import { applyIntent } from "@/shared/lib/sortable-tree";
import {
  getAdminBannerControllerFindAllQueryOptions,
  getAdminBlogControllerFindCategoriesQueryOptions,
  getAdminCarouselControllerFindAllQueryOptions,
  getAdminDeviceControllerFindBrandsQueryOptions,
  getAdminFaqControllerFindAllQueryOptions,
  getAdminPageControllerFindAllQueryOptions,
} from "@/shared/api";
import { getListAdminPickupPointsQueryOptions } from "@/entities/delivery";
import { bannersToItems, useBannerReorder } from "./use-banner-reorder";
import {
  blogCategoriesToItems,
  useBlogCategoryReorder,
} from "./use-blog-category-reorder";
import { carouselsToItems, useCarouselReorder } from "./use-carousel-reorder";
import {
  deviceBrandsToItems,
  useDeviceBrandReorder,
} from "./use-device-brand-reorder";
import { faqItemsToItems, useFaqReorder } from "./use-faq-reorder";
import { pagesToItems, usePageReorder } from "./use-page-reorder";
import {
  pickupPointsToItems,
  usePickupPointReorder,
} from "./use-pickup-point-reorder";

jest.mock("@/shared/ui/toast", () => ({
  UNDO_TOAST_DURATION_MS: 10_000,
  toast: {
    success: jest.fn(),
    error: jest.fn(),
    undo: jest.fn(),
    dismiss: jest.fn(),
  },
}));

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const LABEL: Record<string, string> = {
  [A]: "Перший",
  [B]: "Другий",
  [C]: "Третій",
};

/** A row as the list endpoint returns it — only what `*ToItems` reads. */
type Row = Record<string, string>;

interface Case {
  name: string;
  /** The endpoint path under `/api/admin/`. */
  path: string;
  /** The adapter's list read — the key the cache is seeded under. */
  options: () => { queryKey: QueryKey };
  row: (id: string) => Row;
  useAdapter: (rows: Row[]) => ReorderLifecycleApi;
  /** Body fields besides the two id lists. */
  extra?: Record<string, string>;
}

const asRows = <T,>(rows: Row[]) => rows as unknown as T[];

const CASES: Case[] = [
  {
    name: "banners",
    path: "banners",
    options: () => getAdminBannerControllerFindAllQueryOptions(),
    row: (id) => ({ id, title: LABEL[id], placement: "HERO_SLIDE" }),
    useAdapter: (rows) =>
      useBannerReorder({
        placement: "HERO_SLIDE",
        items: bannersToItems(asRows(rows), "HERO_SLIDE"),
      }),
    extra: { placement: "HERO_SLIDE" },
  },
  {
    name: "blog categories",
    path: "blog/categories",
    options: () => getAdminBlogControllerFindCategoriesQueryOptions(),
    row: (id) => ({ id, name: LABEL[id] }),
    useAdapter: (rows) =>
      useBlogCategoryReorder({ items: blogCategoriesToItems(asRows(rows)) }),
  },
  {
    name: "carousels",
    path: "carousels",
    options: () => getAdminCarouselControllerFindAllQueryOptions(),
    row: (id) => ({ id, title: LABEL[id] }),
    useAdapter: (rows) =>
      useCarouselReorder({ items: carouselsToItems(asRows(rows)) }),
  },
  {
    name: "device brands",
    path: "devices/brands",
    options: () => getAdminDeviceControllerFindBrandsQueryOptions(),
    row: (id) => ({ id, name: LABEL[id] }),
    useAdapter: (rows) =>
      useDeviceBrandReorder({ items: deviceBrandsToItems(asRows(rows)) }),
  },
  {
    name: "FAQ",
    path: "faq",
    options: () => getAdminFaqControllerFindAllQueryOptions(),
    row: (id) => ({ id, question: LABEL[id] }),
    useAdapter: (rows) =>
      useFaqReorder({ items: faqItemsToItems(asRows(rows)) }),
  },
  {
    name: "pages",
    path: "pages",
    options: () => getAdminPageControllerFindAllQueryOptions(),
    row: (id) => ({ id, title: LABEL[id] }),
    useAdapter: (rows) => usePageReorder({ items: pagesToItems(asRows(rows)) }),
  },
  {
    name: "pickup points",
    path: "pickup-points",
    options: () => getListAdminPickupPointsQueryOptions(),
    row: (id) => ({ id, name: LABEL[id] }),
    useAdapter: (rows) =>
      usePickupPointReorder({ items: pickupPointsToItems(asRows(rows)) }),
  },
];

function Harness({ c }: { c: Case }) {
  const { data } = useQuery(
    c.options() as UseQueryOptions<{ data: Row[] }, Error, { data: Row[] }>,
  );
  const reorder = c.useAdapter(data?.data ?? []);
  const moveFirstDown = () => {
    const id = reorder.items[0].id;
    const outcome = applyIntent(reorder.items, id, "down");
    if (outcome.kind === "moved") reorder.move(outcome.items, id);
  };
  return (
    <div>
      <button type="button" onClick={moveFirstDown}>
        move-first-down
      </button>
      <div data-testid="order">{reorder.items.map((i) => i.id).join(",")}</div>
    </div>
  );
}

let bodies: unknown[] = [];
let listCalls = 0;

function mockApi(c: Case, status: 409 | 404, fresh: string[]) {
  server.use(
    http.get(`*/api/admin/${c.path}`, () => {
      listCalls += 1;
      return HttpResponse.json({ data: fresh.map(c.row) });
    }),
    http.patch(`*/api/admin/${c.path}/reorder`, async ({ request }) => {
      bodies.push(await request.json());
      const error = status === 409 ? "REORDER_STALE" : "REORDER_NOT_FOUND";
      return HttpResponse.json(
        { statusCode: status, error, message: "x" },
        { status },
      );
    }),
  );
}

/** Seeded and fresh for five minutes — exactly what the app's default makes it. */
function renderSeeded(c: Case, loaded: string[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 5 * 60 * 1000 },
      mutations: { retry: false },
    },
  });
  queryClient.setQueryData(c.options().queryKey, {
    data: loaded.map(c.row),
  });
  return renderWithProviders(
    <LiveAnnouncer>
      <Harness c={c} />
    </LiveAnnouncer>,
    { queryClient },
  );
}

const order = () => screen.getByTestId("order").textContent;
const assertive = () =>
  screen.getByTestId("tree-live-assertive").textContent ?? "";

beforeEach(() => {
  resetReorderLock();
  bodies = [];
  listCalls = 0;
});

describe.each(CASES)("$name reorder", (c) => {
  it("sends the loaded order as expectedIds; a 409 re-reads the list and shows the fresh order", async () => {
    // Another tab already put C first; this one still shows A, B, C.
    mockApi(c, 409, [C, A, B]);
    renderSeeded(c, [A, B, C]);
    expect(order()).toBe([A, B, C].join(","));
    expect(listCalls).toBe(0);

    await userEvent.click(
      screen.getByRole("button", { name: "move-first-down" }),
    );

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      ...c.extra,
      orderedIds: [B, A, C],
      expectedIds: [A, B, C],
    });
    await waitFor(() =>
      expect(assertive()).toBe(dict.reorderList.rejected.REORDER_STALE),
    );
    await waitFor(() => expect(listCalls).toBe(1));
    await waitFor(() => expect(order()).toBe([C, A, B].join(",")));
  });

  it("a 404 re-reads the list too and names no row", async () => {
    // Another tab removed B.
    mockApi(c, 404, [A, C]);
    renderSeeded(c, [A, B, C]);

    await userEvent.click(
      screen.getByRole("button", { name: "move-first-down" }),
    );

    await waitFor(() =>
      expect(assertive()).toBe(dict.reorderList.rejected.REORDER_NOT_FOUND),
    );
    await waitFor(() => expect(listCalls).toBe(1));
    await waitFor(() => expect(order()).toBe([A, C].join(",")));
  });
});
