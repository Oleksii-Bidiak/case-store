/**
 * `AdminCarouselTable` — the sortable carousel view (TASK-139/288; reordering added in
 * TASK-428).
 *
 * ONE LIST = ONE GRID since TASK-660: `Carousel.placement` is gone (the homepage blocks
 * decide where a carousel shows), so every carousel lives in one grid and a move names
 * every id — and no placement.
 *
 * KEYBOARD-ONLY moves, by design: jsdom has no layout, so dnd-kit's collision detection
 * cannot run. Pointer correctness rests on the pointer path sharing ONE `applyMove()`
 * reducer with the keyboard path (pinned in `shared/lib/sortable-tree`).
 */

import { http, HttpResponse } from "msw";
import {
  fireEvent,
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { resetReorderLock } from "@/shared/lib/reorder-lock";
import { toast } from "@/shared/ui/toast";
import { AdminCarouselTable } from "./admin-carousel-table";

/* ─────────────────────────────── fixtures ──────────────────────────────── */

// Three carousels in ONE list (TASK-660). TAB keeps its name from the placement era —
// it is now just the first row, and a move must name it too.
const R1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // Хіти тижня (rail, published)
const R2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // Редакція обирає (rail, draft)
const TAB = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // Популярне (tab, published)

const TITLES: Record<string, string> = {
  [R1]: "Хіти тижня",
  [R2]: "Редакція обирає",
  [TAB]: "Популярне",
};

const RAILS = [R1, R2];
/** The whole list as the server orders it: TAB first, then the RAILS order. */
const ALL = [TAB, ...RAILS];

function row(id: string) {
  const isDraft = id === R2;
  return {
    id,
    title: TITLES[id],
    source: isDraft ? "MANUAL" : "BESTSELLING",
    categoryId: null,
    itemLimit: 12,
    sortOrder: 0,
    status: isDraft ? "DRAFT" : "PUBLISHED",
    publishedAt: isDraft ? null : "2026-07-01T00:00:00.000Z",
    scheduledAt: null,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

function listResponse(railOrder: string[] = RAILS) {
  const data = [row(TAB), ...railOrder.map(row)].map((r, i) => ({
    ...r,
    sortOrder: i,
  }));
  return {
    data,
    meta: { total: data.length, page: 1, limit: data.length, totalPages: 1 },
  };
}

/** Every PATCH body the widget sent, in order. */
let bodies: unknown[] = [];
/** GET count — the "resyncs from the response alone" assertion reads it. */
let listCalls = 0;

/** The endpoint returns the FULL refreshed list, as the real one does. */
function mockReorder(
  respond: () => Response | Promise<Response> = () =>
    HttpResponse.json(listResponse([R2, R1])),
) {
  server.use(
    http.get("*/api/admin/carousels", () => {
      listCalls += 1;
      return HttpResponse.json(listResponse());
    }),
    http.patch("*/api/admin/carousels/reorder", async ({ request }) => {
      bodies.push(await request.json());
      return respond();
    }),
  );
}

beforeEach(() => {
  resetReorderLock();
  bodies = [];
  listCalls = 0;
});

/* ─────────────────────────────── DOM helpers ───────────────────────────── */

const rowEl = (id: string): HTMLTableRowElement => {
  const el = document.getElementById(`carousel-row-${id}`);
  if (!el) throw new Error(`row ${TITLES[id] ?? id} is not rendered`);
  return el as HTMLTableRowElement;
};

/** Row ids of THE grid, in rendered order. */
const railIds = (): string[] => {
  const grid = screen.getByRole("grid", { name: dict.carousels.gridLabel });
  return Array.from(
    grid.querySelectorAll<HTMLTableRowElement>("tr[id^='carousel-row-']"),
  ).map((r) => r.id.replace("carousel-row-", ""));
};

const polite = () => screen.getByTestId("tree-live-polite").textContent ?? "";
const assertive = () =>
  screen.getByTestId("tree-live-assertive").textContent ?? "";

const WRITER = ["carousels:write"];

function renderTable(permissions: string[] = WRITER) {
  return renderWithProviders(<AdminCarouselTable />, { auth: { permissions } });
}

async function openRowMenu(title: string) {
  await userEvent.click(
    await screen.findByRole("button", {
      name: dict.common.registry.rowActionsAria(title),
    }),
  );
}

async function renderGrids() {
  const result = renderTable();
  await screen.findByRole("grid", { name: dict.carousels.gridLabel });
  await waitFor(() => expect(railIds()).toHaveLength(3));
  return result;
}

/** Keyboard: pick up, move up one slot, drop. */
function keyboardMoveUp(id: string) {
  rowEl(id).focus();
  fireEvent.keyDown(rowEl(id), { key: " " });
  fireEvent.keyDown(rowEl(id), { key: "ArrowUp" });
  fireEvent.keyDown(rowEl(id), { key: " " });
}

/* ──────────────────────────────── the suite ────────────────────────────── */

describe("AdminCarouselTable — rendering", () => {
  it("says where the source comes from in words, with the count and status", async () => {
    mockReorder();
    await renderGrids();

    expect(screen.getByText("Хіти тижня")).toBeInTheDocument();
    expect(screen.getByText("Редакція обирає")).toBeInTheDocument();
    expect(
      screen.getAllByText(
        dict.carousels.sourceAuto(dict.carousels.sourceLabels.BESTSELLING),
      ),
    ).toHaveLength(2);
    expect(
      screen.getByText(dict.carousels.sourceLabels.MANUAL),
    ).toBeInTheDocument();
    // «показує 12» for an automatic source — the count is in the list payload.
    expect(
      within(rowEl(R1)).getAllByText(dict.carousels.shows(12)).length,
    ).toBeGreaterThan(0);
    expect(
      within(rowEl(R2)).queryByText(dict.carousels.shows(12)),
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByText(dict.carousels.statusLabels.PUBLISHED).length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      within(rowEl(R2)).getAllByText(dict.carousels.statusLabels.DRAFT).length,
    ).toBeGreaterThan(0);
  });

  it("names a CATEGORY source by the category's name", async () => {
    server.use(
      http.get("*/api/admin/carousels", () =>
        HttpResponse.json({
          data: [
            {
              ...row(R1),
              source: "CATEGORY",
              categoryId: "cat-1",
            },
          ],
          meta: { total: 1, page: 1, limit: 1, totalPages: 1 },
        }),
      ),
      http.get("*/api/categories/tree", () =>
        HttpResponse.json({
          data: [
            {
              id: "cat-1",
              name: "Чохли",
              slug: "cases",
              isActive: true,
              sortOrder: 0,
              updatedAt: "2026-01-01T00:00:00.000Z",
              children: [],
            },
          ],
        }),
      ),
    );
    renderTable();

    expect(
      await screen.findByText(dict.carousels.sourceCategory("Чохли")),
    ).toBeInTheDocument();
  });

  // TASK-660: no placement sections any more — one grid holds every carousel.
  it("renders ONE grid with every carousel and no placement sections", async () => {
    mockReorder();
    await renderGrids();

    expect(screen.getAllByRole("grid")).toHaveLength(1);
    expect(railIds()).toEqual(ALL);
    expect(screen.queryByRole("heading", { level: 3 })).not.toBeInTheDocument();
  });

  it("has NO sort-order column any more — the row order IS the order", async () => {
    mockReorder();
    await renderGrids();

    expect(screen.queryByText("Порядок")).not.toBeInTheDocument();
  });

  it("links the title to the edit route, and keeps «Редагувати» in «⋯»", async () => {
    mockReorder();
    await renderGrids();

    expect(
      within(rowEl(R1)).getByRole("link", { name: "Хіти тижня" }),
    ).toHaveAttribute("href", `/carousels/${R1}/edit`);
    await openRowMenu("Хіти тижня");
    expect(
      await screen.findByRole("menuitem", { name: dict.common.edit }),
    ).toHaveAttribute("href", `/carousels/${R1}/edit`);
  });

  it("shows the empty state when there are no carousels", async () => {
    server.use(
      http.get("*/api/admin/carousels", () =>
        HttpResponse.json({
          data: [],
          meta: { total: 0, page: 1, limit: 0, totalPages: 0 },
        }),
      ),
    );

    renderTable();

    expect(await screen.findByText(dict.carousels.empty)).toBeInTheDocument();
  });
});

describe("AdminCarouselTable — row «⋯» (publish toggle, duplicate, delete)", () => {
  // TASK-2673 (forms.md Rule 8d): both directions send the row's version.
  it("publishes a draft from «⋯» with the row's updatedAt", async () => {
    mockReorder();
    const sent: unknown[] = [];
    server.use(
      http.patch(`*/api/admin/carousels/${R2}/publish`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({ data: row(R2) });
      }),
    );
    await renderGrids();

    await openRowMenu("Редакція обирає");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: dict.carousels.publish }),
    );

    await waitFor(() =>
      expect(sent).toEqual([{ expectedUpdatedAt: row(R2).updatedAt }]),
    );
  });

  it("unpublishes a published carousel from «⋯» with the row's updatedAt", async () => {
    mockReorder();
    const sent: unknown[] = [];
    server.use(
      http.patch(
        `*/api/admin/carousels/${R1}/unpublish`,
        async ({ request }) => {
          sent.push(await request.json());
          return HttpResponse.json({ data: row(R1) });
        },
      ),
    );
    await renderGrids();

    await openRowMenu("Хіти тижня");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: dict.carousels.unpublish }),
    );

    await waitFor(() =>
      expect(sent).toEqual([{ expectedUpdatedAt: row(R1).updatedAt }]),
    );
  });

  it("a stale unpublish says so and re-reads the list", async () => {
    mockReorder();
    const error = jest.spyOn(toast, "error").mockImplementation(() => "");
    server.use(
      http.patch(`*/api/admin/carousels/${R1}/unpublish`, () =>
        HttpResponse.json(
          { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
          { status: 409 },
        ),
      ),
    );
    await renderGrids();
    const before = listCalls;

    await openRowMenu("Хіти тижня");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: dict.carousels.unpublish }),
    );

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(dict.carousels.toastStatusStale),
    );
    await waitFor(() => expect(listCalls).toBeGreaterThan(before));
    expect(error).not.toHaveBeenCalledWith(dict.carousels.toastStatusFailed);
    error.mockRestore();
  });

  it("a second toggle before the refetch lands sends the version from the first response", async () => {
    const V2 = "2026-07-02T00:00:00.000Z";
    const error = jest.spyOn(toast, "error").mockImplementation(() => "");
    const success = jest.spyOn(toast, "success").mockImplementation(() => "");
    // The refetch after the first toggle never lands during the test: only the
    // cache write from the publish response can carry the new version.
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let gets = 0;
    const sent: unknown[] = [];
    server.use(
      http.get("*/api/admin/carousels", async () => {
        gets += 1;
        if (gets > 1) await gate;
        return HttpResponse.json(listResponse());
      }),
      http.patch(`*/api/admin/carousels/${R2}/publish`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({
          data: {
            ...row(R2),
            sortOrder: 2,
            status: "PUBLISHED",
            publishedAt: V2,
            updatedAt: V2,
          },
        });
      }),
      http.patch(
        `*/api/admin/carousels/${R2}/unpublish`,
        async ({ request }) => {
          sent.push(await request.json());
          return HttpResponse.json({ data: row(R2) });
        },
      ),
    );
    await renderGrids();

    await openRowMenu("Редакція обирає");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: dict.carousels.publish }),
    );
    await waitFor(() => expect(sent).toHaveLength(1));
    // The row now reads as published — from the cache write, not a refetch.
    await openRowMenu("Редакція обирає");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: dict.carousels.unpublish }),
    );
    await waitFor(() => expect(sent).toHaveLength(2));

    expect(sent).toEqual([
      { expectedUpdatedAt: row(R2).updatedAt },
      { expectedUpdatedAt: V2 },
    ]);
    await waitFor(() => expect(success).toHaveBeenCalledTimes(2));
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
    success.mockRestore();
    release();
  });

  it("«Дублювати» creates a DRAFT copy and gives a MANUAL copy the same list", async () => {
    mockReorder();
    const created: unknown[] = [];
    const itemWrites: { url: string; body: unknown }[] = [];
    server.use(
      http.post("*/api/admin/carousels", async ({ request }) => {
        created.push(await request.json());
        return HttpResponse.json({ data: { ...row(R2), id: "copy-1" } });
      }),
      http.get(`*/api/admin/carousels/${R2}/items`, () =>
        HttpResponse.json({
          data: [
            {
              id: "i1",
              productId: "p1",
              sortOrder: 0,
              product: {
                id: "p1",
                name: "Чохол",
                imageUrl: null,
                price: "10.00",
                isActive: true,
              },
            },
          ],
          meta: { version: "1".repeat(64) },
        }),
      ),
      // TASK-2537: the copy's (empty) list version, read before writing it.
      http.get("*/api/admin/carousels/copy-1/items", () =>
        HttpResponse.json({ data: [], meta: { version: "0".repeat(64) } }),
      ),
      http.put("*/api/admin/carousels/:id/items", async ({ request }) => {
        itemWrites.push({ url: request.url, body: await request.json() });
        return HttpResponse.json({
          data: [],
          meta: { version: "2".repeat(64) },
        });
      }),
    );
    await renderGrids();

    await openRowMenu("Редакція обирає");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: dict.carousels.duplicate }),
    );

    await waitFor(() => expect(itemWrites).toHaveLength(1));
    expect(created[0]).toEqual({
      title: dict.carousels.duplicateTitle("Редакція обирає"),
      source: "MANUAL",
      itemLimit: 12,
      status: "DRAFT",
    });
    expect(itemWrites[0].url).toContain("/api/admin/carousels/copy-1/items");
    expect(itemWrites[0].body).toEqual({
      items: [{ productId: "p1", sortOrder: 0 }],
      expectedVersion: "0".repeat(64),
    });
  });

  it("«Видалити…» asks in an AlertDialog; only «Видалити карусель» deletes", async () => {
    mockReorder();
    const deleted: string[] = [];
    server.use(
      http.delete("*/api/admin/carousels/:id", ({ params }) => {
        deleted.push(String(params.id));
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const confirmSpy = jest.spyOn(window, "confirm");
    await renderGrids();

    await openRowMenu("Популярне");
    await userEvent.click(
      await screen.findByRole("menuitem", {
        name: dict.carousels.deleteAction,
      }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText(dict.carousels.deleteTitle("Популярне")),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(dict.carousels.deleteDescription("Популярне")),
    ).toBeInTheDocument();
    await userEvent.click(
      within(dialog).getByRole("button", { name: dict.common.cancel }),
    );
    expect(deleted).toEqual([]);

    await openRowMenu("Хіти тижня");
    await userEvent.click(
      await screen.findByRole("menuitem", {
        name: dict.carousels.deleteAction,
      }),
    );
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: dict.carousels.deleteConfirmLabel,
      }),
    );

    await waitFor(() => expect(deleted).toEqual([R1]));
    // TASK-812: the browser prompt is gone.
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });
});

describe("AdminCarouselTable — without carousels:write (КР3)", () => {
  it("is view-only: no add, no «⋯», no grips — and says so", async () => {
    mockReorder();
    renderTable([]);

    await screen.findByText("Хіти тижня");
    expect(screen.getByText(dict.common.viewOnly)).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: dict.carousels.add }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: dict.common.registry.rowActionsAria("Хіти тижня"),
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: dict.reorderList.handleLabel("Хіти тижня"),
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Хіти тижня" }),
    ).not.toBeInTheDocument();
  });
});

describe("AdminCarouselTable — keyboard reorder", () => {
  it("Space ↑ Space sends ONE PATCH naming every id and no placement", async () => {
    mockReorder();
    await renderGrids();

    rowEl(R2).focus();
    fireEvent.keyDown(rowEl(R2), { key: " " });
    expect(polite()).toBe(
      dict.reorderList.announce.grabbed("Редакція обирає", 3, 3),
    );

    fireEvent.keyDown(rowEl(R2), { key: "ArrowUp" });
    expect(railIds()).toEqual([TAB, R2, R1]);
    expect(bodies).toHaveLength(0); // nothing committed yet

    fireEvent.keyDown(rowEl(R2), { key: " " });

    await waitFor(() => expect(bodies).toHaveLength(1));
    // One list: the payload names EVERY carousel, and carries no placement.
    expect(bodies[0]).toEqual({
      orderedIds: [TAB, R2, R1],
      expectedIds: ALL,
    });
  });

  it("resyncs the list from the PATCH RESPONSE alone — no refetch", async () => {
    mockReorder();
    await renderGrids();
    const before = listCalls;

    keyboardMoveUp(R2);

    await waitFor(() => expect(bodies).toHaveLength(1));
    await waitFor(() => expect(railIds()).toEqual([TAB, R2, R1]));
    expect(listCalls).toBe(before);
  });

  it("the Undo control sends the INVERSE order", async () => {
    mockReorder();
    await renderGrids();

    keyboardMoveUp(R2);
    await waitFor(() => expect(bodies).toHaveLength(1));

    const undo = screen.getByRole("button", { name: dict.reorderList.undo });
    await waitFor(() => expect(undo).toHaveAttribute("aria-disabled", "false"));
    fireEvent.click(undo);

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual({
      orderedIds: ALL,
      expectedIds: [TAB, R2, R1],
    });
  });
});

describe("AdminCarouselTable — server rejections", () => {
  it("409 REORDER_STALE → the «list changed» alert, a reload, and the server order back", async () => {
    mockReorder(() =>
      HttpResponse.json(
        { statusCode: 409, error: "REORDER_STALE", message: "stale" },
        { status: 409 },
      ),
    );
    await renderGrids();
    const before = listCalls;

    keyboardMoveUp(R2);

    await waitFor(() => expect(bodies).toHaveLength(1));
    await waitFor(() =>
      expect(assertive()).toBe(dict.reorderList.rejected.REORDER_STALE),
    );
    await waitFor(() => expect(listCalls).toBeGreaterThan(before));
    expect(railIds()).toEqual(ALL);
  });
});

/**
 * The two rules that keep the payload complete. TASK-357 had given this table server
 * paging and a URL search; both had to go, because a page (or a filtered view) is a
 * PARTIAL view and a reorder computed on one is a partial ordering.
 */
describe("AdminCarouselTable — the payload can never be partial", () => {
  it("a search that hides rows LOCKS reordering", async () => {
    mockReorder();
    await renderGrids();

    await userEvent.type(
      screen.getByRole("searchbox", { name: dict.reorderList.searchLabel }),
      "Редакція",
    );

    await waitFor(() => expect(railIds()).toEqual([R2]));
    expect(
      screen.getByText(dict.reorderList.searchLockedHint),
    ).toBeInTheDocument();
    expect(
      within(rowEl(R2)).getByRole("button", {
        name: dict.reorderList.handleLabel("Редакція обирає"),
      }),
    ).toHaveAttribute("aria-disabled", "true");

    rowEl(R2).focus();
    fireEvent.keyDown(rowEl(R2), { key: " " });
    expect(polite()).toBe(dict.reorderList.announce.searchLocked);
    expect(rowEl(R2)).toHaveAttribute("data-grabbed", "false");
    expect(bodies).toHaveLength(0);
  });

  it("never asks for a page or a limit, and offers no page controls", async () => {
    const urls: URL[] = [];
    server.use(
      http.get("*/api/admin/carousels", ({ request }) => {
        urls.push(new URL(request.url));
        return HttpResponse.json(listResponse());
      }),
    );

    renderTable();
    await waitFor(() => expect(railIds()).toHaveLength(3));
    expect(urls).toHaveLength(1);

    await userEvent.click(
      screen.getByRole("button", { name: dict.common.table.refreshAria }),
    );

    await waitFor(() => expect(urls).toHaveLength(2));
    for (const url of urls) {
      expect(url.searchParams.get("page")).toBeNull();
      expect(url.searchParams.get("limit")).toBeNull();
    }
    expect(
      screen.queryByRole("button", { name: dict.common.next }),
    ).not.toBeInTheDocument();
  });

  it("keeps the search local — it never becomes a query parameter", async () => {
    const urls: URL[] = [];
    server.use(
      http.get("*/api/admin/carousels", ({ request }) => {
        urls.push(new URL(request.url));
        return HttpResponse.json(listResponse());
      }),
    );

    renderTable();
    await waitFor(() => expect(railIds()).toHaveLength(3));

    await userEvent.type(
      screen.getByRole("searchbox", { name: dict.reorderList.searchLabel }),
      "Редакція",
    );
    await waitFor(() => expect(railIds()).toEqual([R2]));

    expect(urls).toHaveLength(1);
    expect(urls[0].searchParams.get("search")).toBeNull();
  });

  it("distinguishes an empty search result from an empty table", async () => {
    mockReorder();
    await renderGrids();

    await userEvent.type(
      screen.getByRole("searchbox", { name: dict.reorderList.searchLabel }),
      "невідоме",
    );

    expect(
      await screen.findByText(dict.reorderList.emptyMatch("невідоме")),
    ).toBeInTheDocument();
    expect(screen.queryByText(dict.carousels.empty)).not.toBeInTheDocument();
  });
});

/* ───────────────── «На головній» (TASK-664, ДН-4.11–4.14) ───────────────── */

/**
 * The homepage as the list sees it: «Популярне» (TAB) is a tab of the TABS block,
 * «Хіти тижня» (R1, published) stands nowhere — the trap — and «Редакція обирає»
 * (R2) is a draft that stands nowhere, which is not a trap.
 */
function homeBlocksResponse() {
  const summary = (id: string) => ({
    id,
    title: TITLES[id],
    source: "BESTSELLING",
    status: "PUBLISHED",
  });
  const base = {
    title: null,
    status: "PUBLISHED",
    carousel: null,
    tabs: [],
    isSystem: true,
    isOrphaned: false,
    isEmpty: false,
    publishedAt: null,
    scheduledAt: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
  return {
    data: [
      { ...base, id: "hero", type: "HERO", sortOrder: 0 },
      {
        ...base,
        id: "popular",
        type: "TABS",
        title: "Популярне",
        sortOrder: 1,
        isSystem: false,
        tabs: [{ sortOrder: 0, carousel: summary(TAB) }],
      },
    ],
  };
}

function mockHome() {
  const homeRequests: string[] = [];
  server.use(
    http.get("*/api/admin/carousels", () => HttpResponse.json(listResponse())),
    http.get("*/api/admin/home-blocks", ({ request }) => {
      homeRequests.push(new URL(request.url).pathname);
      return HttpResponse.json(homeBlocksResponse());
    }),
  );
  return homeRequests;
}

const h = dict.homeBlocks;

describe("AdminCarouselTable — «На головній» (TASK-664)", () => {
  it("names the column and links a placed carousel to /home with its position", async () => {
    mockHome();
    renderTable([...WRITER, "home:read"]);
    await waitFor(() => expect(railIds()).toHaveLength(3));

    expect(
      screen.getByRole("columnheader", { name: dict.carousels.colHome }),
    ).toBeInTheDocument();
    // ДН-4.11: the info row above the list explains the column.
    expect(screen.getByText(dict.carousels.homeIntro)).toBeInTheDocument();
    const link = await within(rowEl(TAB)).findByRole("link", {
      name: dict.carousels.homeLinkAria(h.asTab("Популярне")),
    });
    expect(link).toHaveAttribute("href", "/home");
    expect(
      within(rowEl(TAB)).getByText(h.tabPosition(1, 1, 2)),
    ).toBeInTheDocument();
    // The phone card says the same in one line.
    expect(
      within(rowEl(TAB)).getByText(
        dict.carousels.homeMobile(h.asTab("Популярне")),
      ),
    ).toBeInTheDocument();
  });

  it("highlights a PUBLISHED carousel that stands nowhere — a draft is not the trap", async () => {
    mockHome();
    renderTable([...WRITER, "home:read"]);
    await waitFor(() => expect(railIds()).toHaveLength(3));

    await waitFor(() =>
      expect(rowEl(R1)).toHaveAttribute("data-home-trap", "true"),
    );
    expect(
      within(rowEl(R1)).getByText(dict.carousels.homeTrap),
    ).toBeInTheDocument();

    expect(rowEl(R2)).not.toHaveAttribute("data-home-trap");
    expect(
      within(rowEl(R2)).queryByText(dict.carousels.homeTrap),
    ).not.toBeInTheDocument();
    expect(rowEl(TAB)).not.toHaveAttribute("data-home-trap");

    // Read-only on the homepage: «ні», no button.
    expect(
      within(rowEl(R1)).getByText(dict.carousels.homeNone),
    ).toBeInTheDocument();
    expect(
      within(rowEl(R1)).queryByRole("button", {
        name: new RegExp(dict.carousels.addToHome),
      }),
    ).not.toBeInTheDocument();
  });

  it("offers «Додати на головну» with home:write, opening the dialog for that carousel", async () => {
    mockHome();
    renderTable([...WRITER, "home:write"]);
    await waitFor(() => expect(railIds()).toHaveLength(3));

    const [add] = await within(rowEl(R1)).findAllByRole("button", {
      name: `${dict.carousels.addToHome} — ${TITLES[R1]}`,
    });
    expect(
      within(rowEl(TAB)).queryByRole("button", {
        name: new RegExp(dict.carousels.addToHome),
      }),
    ).not.toBeInTheDocument();

    await userEvent.click(add);

    expect(
      await screen.findByRole("dialog", {
        name: dict.carouselToHome.title(TITLES[R1]),
      }),
    ).toBeInTheDocument();
  });

  // TASK-2546 (AD-CNT-75): the dialog opens by state, with no trigger, so Radix
  // has nothing to return focus to — the opener is handed in explicitly.
  it("returns focus to «Додати на головну» after Esc", async () => {
    mockHome();
    renderTable([...WRITER, "home:write"]);
    await waitFor(() => expect(railIds()).toHaveLength(3));

    const [add] = await within(rowEl(R1)).findAllByRole("button", {
      name: `${dict.carousels.addToHome} — ${TITLES[R1]}`,
    });
    await userEvent.click(add);
    await screen.findByRole("dialog", {
      name: dict.carouselToHome.title(TITLES[R1]),
    });

    await userEvent.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(add).toHaveFocus();
  });

  it("returns focus to «Додати на головну» after «Скасувати»", async () => {
    mockHome();
    renderTable([...WRITER, "home:write"]);
    await waitFor(() => expect(railIds()).toHaveLength(3));

    const [add] = await within(rowEl(R1)).findAllByRole("button", {
      name: `${dict.carousels.addToHome} — ${TITLES[R1]}`,
    });
    await userEvent.click(add);
    const dialog = await screen.findByRole("dialog", {
      name: dict.carouselToHome.title(TITLES[R1]),
    });

    await userEvent.click(
      within(dialog).getByRole("button", { name: dict.carouselToHome.cancel }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(add).toHaveFocus();
  });

  it("returns focus to «Додати на головну» after the close cross", async () => {
    mockHome();
    renderTable([...WRITER, "home:write"]);
    await waitFor(() => expect(railIds()).toHaveLength(3));

    const [add] = await within(rowEl(R1)).findAllByRole("button", {
      name: `${dict.carousels.addToHome} — ${TITLES[R1]}`,
    });
    await userEvent.click(add);
    const dialog = await screen.findByRole("dialog", {
      name: dict.carouselToHome.title(TITLES[R1]),
    });

    await userEvent.click(
      within(dialog).getByRole("button", { name: dict.common.close }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(add).toHaveFocus();
  });

  it("returns focus to «Додати на головну» after a press outside the dialog", async () => {
    mockHome();
    renderTable([...WRITER, "home:write"]);
    await waitFor(() => expect(railIds()).toHaveLength(3));

    const [add] = await within(rowEl(R1)).findAllByRole("button", {
      name: `${dict.carousels.addToHome} — ${TITLES[R1]}`,
    });
    await userEvent.click(add);
    await screen.findByRole("dialog", {
      name: dict.carouselToHome.title(TITLES[R1]),
    });

    // The modal sets `pointer-events: none` on the page, so userEvent cannot
    // click it; Radix listens for the pointerdown itself.
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).not.toBeNull();
    await waitFor(() => {
      fireEvent.pointerDown(overlay as Element);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(add).toHaveFocus();
  });

  it("after a successful add puts focus on the carousel's row, not the page", async () => {
    let placed = false;
    server.use(
      http.get("*/api/admin/carousels", () =>
        HttpResponse.json(listResponse()),
      ),
      http.get("*/api/admin/home-blocks", () => {
        const response = homeBlocksResponse();
        if (!placed) return HttpResponse.json(response);
        const [hero] = response.data;
        return HttpResponse.json({
          data: [
            ...response.data,
            {
              ...hero,
              id: "new-block",
              type: "CAROUSEL",
              sortOrder: 2,
              isSystem: false,
              carousel: {
                id: R1,
                title: TITLES[R1],
                source: "BESTSELLING",
                status: "PUBLISHED",
              },
            },
          ],
        });
      }),
      http.post("*/api/admin/home-blocks", () => {
        placed = true;
        return HttpResponse.json({ data: { id: "new-block" } });
      }),
    );
    renderTable([...WRITER, "home:write"]);
    await waitFor(() => expect(railIds()).toHaveLength(3));

    const [add] = await within(rowEl(R1)).findAllByRole("button", {
      name: `${dict.carousels.addToHome} — ${TITLES[R1]}`,
    });
    await userEvent.click(add);
    const dialog = await screen.findByRole("dialog", {
      name: dict.carouselToHome.title(TITLES[R1]),
    });
    const submit = within(dialog).getByRole("button", {
      name: dict.carouselToHome.submit,
    });
    await waitFor(() => expect(submit).toBeEnabled());

    await userEvent.click(submit);

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    // The refetch places R1, so its «Додати на головну» goes away…
    await waitFor(() =>
      expect(
        within(rowEl(R1)).queryByRole("button", {
          name: new RegExp(dict.carousels.addToHome),
        }),
      ).not.toBeInTheDocument(),
    );
    // …and focus stays on the row instead of falling to <body>.
    expect(rowEl(R1)).toHaveFocus();
  });

  it("without a home key draws no column and asks nothing", async () => {
    const homeRequests = mockHome();
    renderTable();
    await waitFor(() => expect(railIds()).toHaveLength(3));

    expect(
      screen.queryByRole("columnheader", { name: dict.carousels.colHome }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(dict.carousels.homeIntro),
    ).not.toBeInTheDocument();
    expect(rowEl(R1)).not.toHaveAttribute("data-home-trap");
    expect(homeRequests).toEqual([]);
  });

  it("never paints a failed blocks list as «ні» or a trap", async () => {
    mockHome();
    server.use(
      http.get(
        "*/api/admin/home-blocks",
        () => new HttpResponse(null, { status: 500 }),
      ),
    );
    renderTable([...WRITER, "home:write"]);
    await waitFor(() => expect(railIds()).toHaveLength(3));

    await waitFor(() =>
      expect(within(rowEl(R1)).getByText("—")).toBeInTheDocument(),
    );
    expect(rowEl(R1)).not.toHaveAttribute("data-home-trap");
    expect(
      within(rowEl(R1)).queryByText(dict.carousels.homeNone),
    ).not.toBeInTheDocument();
  });
});
