/**
 * «Головна» — the homepage blocks screen (plan 186, TASK-662).
 *
 * Moves are driven by keyboard and by the «Вище»/«Нижче» buttons: jsdom has no
 * layout, so dnd-kit's collision detection cannot run (the pointer path shares one
 * `applyMove()` reducer with the keyboard, pinned in `shared/lib/sortable-tree`).
 */

import { QueryClient } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import {
  act,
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
import type { HomeBlockEntity } from "@/entities/home-block";
import { getAdminHomeBlockControllerFindAllQueryKey } from "@/shared/api";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { HomeBlockList } from "./home-block-list";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => "/home",
  useSearchParams: () => new URLSearchParams(),
}));

jest.mock("@/shared/ui/toast", () => ({
  UNDO_TOAST_DURATION_MS: 10_000,
  toast: {
    success: jest.fn(),
    error: jest.fn(),
    undo: jest.fn(),
    dismiss: jest.fn(),
  },
}));

const d = dict.homeScreen;
const t = dict.homeBlockDialog;

/* ─────────────────────────────── fixtures ──────────────────────────────── */

const HERO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TABS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RAIL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ORPHAN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const RECENT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const carousel = (id: string, title: string) => ({
  id,
  title,
  source: "MANUAL" as const,
  status: "PUBLISHED" as const,
});

function block(
  id: string,
  sortOrder: number,
  overrides: Partial<HomeBlockEntity> = {},
): HomeBlockEntity {
  return {
    id,
    type: "HERO",
    title: null,
    sortOrder,
    status: "PUBLISHED",
    publishedAt: "2026-10-01T00:00:00.000Z",
    scheduledAt: null,
    carousel: null,
    tabs: [],
    isSystem: true,
    isOrphaned: false,
    isEmpty: false,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

function blocks(): HomeBlockEntity[] {
  return [
    block(HERO, 0),
    block(TABS, 1, {
      type: "TABS",
      title: "Популярне",
      isSystem: false,
      tabs: [
        { sortOrder: 0, carousel: carousel("c-hits", "Хіти продажів") },
        { sortOrder: 1, carousel: carousel("c-new", "Новинки") },
      ],
    }),
    block(RAIL, 2, {
      type: "CAROUSEL",
      isSystem: false,
      carousel: carousel("c-picks", "Редакція обирає"),
    }),
    block(ORPHAN, 3, {
      type: "CAROUSEL",
      isSystem: false,
      isOrphaned: true,
      isEmpty: true,
    }),
    block(RECENT, 4, { type: "RECENTLY_VIEWED", status: "DRAFT" }),
  ];
}

const ALL = [HERO, TABS, RAIL, ORPHAN, RECENT];

const CAROUSELS = [
  { ...carousel("c-picks", "Редакція обирає"), source: "MANUAL" },
  { ...carousel("c-sale", "Знижки до −40%"), source: "ON_SALE" },
  { ...carousel("c-hits", "Хіти продажів"), source: "BESTSELLING" },
].map((c, i) => ({
  ...c,
  categoryId: null,
  itemLimit: 12,
  sortOrder: i,
  publishedAt: null,
  scheduledAt: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
}));

let patches: unknown[] = [];
let created: unknown[] = [];
let deleted: string[] = [];
let toggled: string[] = [];

function mockApi() {
  server.use(
    http.get("*/api/admin/home-blocks", () =>
      HttpResponse.json({ data: blocks() }),
    ),
    http.patch("*/api/admin/home-blocks/reorder", async ({ request }) => {
      patches.push(await request.json());
      return HttpResponse.json({ data: blocks() });
    }),
    http.patch("*/api/admin/home-blocks/:id/:action", ({ params }) => {
      toggled.push(`${String(params.action)}:${String(params.id)}`);
      const found = blocks().find((b) => b.id === params.id)!;
      return HttpResponse.json({
        data: {
          ...found,
          status: params.action === "publish" ? "PUBLISHED" : "DRAFT",
        },
      });
    }),
    http.delete("*/api/admin/home-blocks/:id", ({ params }) => {
      deleted.push(String(params.id));
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("*/api/admin/home-blocks", async ({ request }) => {
      created.push(await request.json());
      return HttpResponse.json({ data: blocks()[2] }, { status: 201 });
    }),
    http.get("*/api/admin/carousels", () =>
      HttpResponse.json({
        data: CAROUSELS,
        meta: { total: 3, page: 1, limit: 3, totalPages: 1 },
      }),
    ),
  );
}

beforeEach(() => {
  resetReorderLock();
  patches = [];
  created = [];
  deleted = [];
  toggled = [];
  jest.clearAllMocks();
  mockApi();
});

const WRITER = ["home:write", "home:read", "carousels:read"];

async function renderScreen(permissions: string[] = WRITER) {
  const result = renderWithProviders(<HomeBlockList />, {
    auth: { permissions },
  });
  await screen.findByRole("grid", { name: d.gridLabel });
  await waitFor(() => expect(rowIds()).toHaveLength(ALL.length));
  return result;
}

const rowEl = (id: string) => {
  const el = document.getElementById(`home-block-row-${id}`);
  if (!el) throw new Error(`row ${id} is not rendered`);
  return el as HTMLTableRowElement;
};

const rowIds = () =>
  Array.from(
    screen
      .getByRole("grid", { name: d.gridLabel })
      .querySelectorAll<HTMLTableRowElement>("tr[id^='home-block-row-']"),
  ).map((r) => r.id.replace("home-block-row-", ""));

async function openRowMenu(name: string) {
  await userEvent.click(
    await screen.findByRole("button", { name: d.rowActionsAria(name) }),
  );
}

/* ──────────────────────────────── the suite ────────────────────────────── */

describe("HomeBlockList — the list", () => {
  it("draws every block in page order, hidden ones included, with kind and source", async () => {
    await renderScreen();

    expect(rowIds()).toEqual(ALL);
    const hero = rowEl(HERO);
    expect(within(hero).getByText(`· ${d.kind.system}`)).toBeInTheDocument();
    expect(within(hero).getByText(d.summary.hero)).toBeInTheDocument();
    // The tabs as chips, in tab order.
    const tabs = within(rowEl(TABS)).getAllByRole("listitem");
    expect(tabs.map((li) => li.textContent)).toEqual([
      "Хіти продажів",
      "Новинки",
    ]);
    expect(within(rowEl(RECENT)).getByText(d.hidden)).toBeInTheDocument();
  });

  it("highlights a block the site cannot draw, with why and what to do", async () => {
    await renderScreen();

    expect(rowEl(ORPHAN)).toHaveAttribute("data-home-problem", "true");
    expect(within(rowEl(ORPHAN)).getByText(d.warnOrphaned)).toBeInTheDocument();
    expect(rowEl(RAIL)).not.toHaveAttribute("data-home-problem");
  });

  it("has no search or filter over the draggable list", async () => {
    await renderScreen();

    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });
});

describe("HomeBlockList — reorder", () => {
  it("a keyboard move PATCHes the FULL order and offers «Скасувати»", async () => {
    await renderScreen();

    const row = rowEl(RECENT);
    act(() => row.focus());
    fireEvent.keyDown(row, { key: " " });
    fireEvent.keyDown(row, { key: "Home" });
    fireEvent.keyDown(row, { key: " " });

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({
      orderedIds: [RECENT, HERO, TABS, RAIL, ORPHAN],
      expectedIds: ALL,
    });
    await waitFor(() => expect(toast.undo).toHaveBeenCalled());
  });

  it("«Нижче» moves one place with the same full payload; the edges are disabled", async () => {
    await renderScreen();

    expect(
      screen.getByRole("button", { name: d.moveUp(dict.homeBlocks.hero) }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", {
        name: d.moveDown(dict.homeBlocks.recentlyViewed),
      }),
    ).toBeDisabled();

    await userEvent.click(
      screen.getByRole("button", { name: d.moveDown(dict.homeBlocks.hero) }),
    );

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({
      orderedIds: [TABS, HERO, RAIL, ORPHAN, RECENT],
      expectedIds: ALL,
    });
  });

  it("locks the show/hide switches while the reorder is saving", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.patch("*/api/admin/home-blocks/reorder", async ({ request }) => {
        patches.push(await request.json());
        await held;
        return HttpResponse.json({ data: blocks() });
      }),
    );
    await renderScreen();

    await userEvent.click(
      screen.getByRole("button", { name: d.moveDown(dict.homeBlocks.hero) }),
    );
    await waitFor(() => expect(patches).toHaveLength(1));

    // The reorder response would overwrite a toggle that landed meanwhile.
    for (const toggle of screen.getAllByRole("switch")) {
      expect(toggle).toBeDisabled();
    }
    release();
    await waitFor(() =>
      screen
        .getAllByRole("switch")
        .forEach((toggle) => expect(toggle).toBeEnabled()),
    );
  });
});

describe("HomeBlockList — another tab changed the page (TASK-2547)", () => {
  /**
   * The app's own QueryClient keeps a list fresh for five minutes
   * (`app/providers.tsx`) and the screen was loaded a moment ago: a re-read
   * that honours that `staleTime` never reaches the server.
   */
  function productionClient() {
    const client = new QueryClient({
      defaultOptions: {
        queries: { staleTime: 5 * 60 * 1000, retry: false },
        mutations: { retry: false },
      },
    });
    client.setQueryData(getAdminHomeBlockControllerFindAllQueryKey(), {
      data: blocks(),
    });
    return client;
  }

  /** The page as the colleague left it; every PATCH is refused as stale. */
  function serveColleague(page: HomeBlockEntity[]) {
    let gets = 0;
    server.use(
      http.get("*/api/admin/home-blocks", () => {
        gets += 1;
        return HttpResponse.json({ data: page });
      }),
      http.patch("*/api/admin/home-blocks/reorder", async ({ request }) => {
        patches.push(await request.json());
        return HttpResponse.json(
          { statusCode: 409, error: "REORDER_STALE", message: "stale" },
          { status: 409 },
        );
      }),
    );
    return { gets: () => gets };
  }

  async function renderLoaded() {
    renderWithProviders(<HomeBlockList />, {
      auth: { permissions: WRITER },
      queryClient: productionClient(),
    });
    await screen.findByRole("grid", { name: d.gridLabel });
    expect(rowIds()).toEqual(ALL);
  }

  const RAIL_NAME = "Редакція обирає";

  it("sends the order it loaded; a 409 really re-reads and shows the server's order", async () => {
    const page = blocks();
    // The colleague moved «Редакція обирає» to the top.
    const theirs = [page[2], page[0], page[1], page[3], page[4]].map(
      (b, i) => ({
        ...b,
        sortOrder: i,
      }),
    );
    const api = serveColleague(theirs);
    await renderLoaded();

    await userEvent.click(
      screen.getByRole("button", { name: d.moveDown(dict.homeBlocks.hero) }),
    );

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({
      orderedIds: [TABS, HERO, RAIL, ORPHAN, RECENT],
      expectedIds: ALL,
    });
    await waitFor(() => expect(api.gets()).toBeGreaterThan(0));
    await waitFor(() =>
      expect(rowIds()).toEqual([RAIL, HERO, TABS, ORPHAN, RECENT]),
    );
    expect(toast.error).toHaveBeenCalledWith(
      dict.reorderList.rejected.REORDER_STALE,
    );
  });

  it("a block removed in the other tab: the neutral alert, never the dragged block's name", async () => {
    // The colleague removed the orphaned carousel block; this tab drags «Редакція обирає».
    const api = serveColleague(blocks().filter((b) => b.id !== ORPHAN));
    await renderLoaded();

    await userEvent.click(
      screen.getByRole("button", { name: d.moveUp(RAIL_NAME) }),
    );

    await waitFor(() => expect(patches).toHaveLength(1));
    await waitFor(() => expect(api.gets()).toBeGreaterThan(0));
    await waitFor(() => expect(rowIds()).toEqual([HERO, TABS, RAIL, RECENT]));
    const errors = (toast.error as jest.Mock).mock.calls.map(([m]) => m);
    expect(errors).toEqual([dict.reorderList.rejected.REORDER_STALE]);
    expect(errors.join(" ")).not.toContain(RAIL_NAME);
  });
});

describe("HomeBlockList — «Показується»", () => {
  it("hiding unpublishes and offers it back; showing publishes", async () => {
    await renderScreen();

    await userEvent.click(
      screen.getByRole("switch", { name: d.toggleAria(dict.homeBlocks.hero) }),
    );
    await waitFor(() => expect(toggled).toEqual([`unpublish:${HERO}`]));
    await waitFor(() =>
      expect(toast.undo).toHaveBeenCalledWith(
        d.toastHidden(dict.homeBlocks.hero),
        expect.objectContaining({ onUndo: expect.any(Function) }),
      ),
    );

    await userEvent.click(
      screen.getByRole("switch", {
        name: d.toggleAria(dict.homeBlocks.recentlyViewed),
      }),
    );
    await waitFor(() =>
      expect(toggled).toEqual([`unpublish:${HERO}`, `publish:${RECENT}`]),
    );
  });

  /* TASK-2673 (forms.md Rule 8d): every toggle sends the row's version. */

  const HIDDEN_AT = "2026-10-05T00:00:00.000Z";

  /** A server that answers a hide with a NEW version and enforces it. */
  function versionedToggles() {
    const sent: Array<{ action: string; body: unknown }> = [];
    server.use(
      http.patch(
        "*/api/admin/home-blocks/:id/:action",
        async ({ params, request }) => {
          const action = String(params.action);
          const body = (await request.json()) as { expectedUpdatedAt?: string };
          sent.push({ action, body });
          const found = blocks().find((b) => b.id === params.id)!;
          if (action === "unpublish") {
            return HttpResponse.json({
              data: { ...found, status: "DRAFT", updatedAt: HIDDEN_AT },
            });
          }
          // The undo after a hide must carry the hide's version.
          const current =
            found.status === "DRAFT" ? found.updatedAt : HIDDEN_AT;
          if (body.expectedUpdatedAt !== current) {
            return HttpResponse.json(
              { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
              { status: 409 },
            );
          }
          return HttpResponse.json({
            data: { ...found, status: "PUBLISHED" },
          });
        },
      ),
    );
    return sent;
  }

  it("hide and show send the row's updatedAt", async () => {
    const sent = versionedToggles();
    await renderScreen();

    await userEvent.click(
      screen.getByRole("switch", { name: d.toggleAria(dict.homeBlocks.hero) }),
    );
    await waitFor(() => expect(sent).toHaveLength(1));
    await userEvent.click(
      screen.getByRole("switch", {
        name: d.toggleAria(dict.homeBlocks.recentlyViewed),
      }),
    );
    await waitFor(() => expect(sent).toHaveLength(2));

    expect(sent).toEqual([
      {
        action: "unpublish",
        body: { expectedUpdatedAt: "2026-10-01T00:00:00.000Z" },
      },
      {
        action: "publish",
        body: { expectedUpdatedAt: "2026-10-01T00:00:00.000Z" },
      },
    ]);
  });

  it("«Скасувати» after a hide sends the version the hide answered with — no false 409", async () => {
    const sent = versionedToggles();
    await renderScreen();

    await userEvent.click(
      screen.getByRole("switch", { name: d.toggleAria(dict.homeBlocks.hero) }),
    );
    await waitFor(() => expect(toast.undo).toHaveBeenCalled());
    const [, options] = (toast.undo as jest.Mock).mock.calls[0] as [
      string,
      { onUndo: () => void },
    ];
    act(() => options.onUndo());

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({
      action: "publish",
      body: { expectedUpdatedAt: HIDDEN_AT },
    });
    await waitFor(() =>
      expect(
        screen.getByRole("switch", {
          name: d.toggleAria(dict.homeBlocks.hero),
        }),
      ).toBeChecked(),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("«Скасувати» after a re-read sends the hide's version, not a colleague's later one", async () => {
    const COLLEAGUE_AT = "2026-10-06T00:00:00.000Z";
    const sent = versionedToggles();
    const { queryClient } = await renderScreen();

    await userEvent.click(
      screen.getByRole("switch", { name: d.toggleAria(dict.homeBlocks.hero) }),
    );
    await waitFor(() => expect(toast.undo).toHaveBeenCalled());

    // A colleague edits the hidden block; this tab re-reads the list before
    // the operator clicks «Скасувати».
    server.use(
      http.get("*/api/admin/home-blocks", () =>
        HttpResponse.json({
          data: blocks().map((b) =>
            b.id === HERO
              ? { ...b, status: "DRAFT", updatedAt: COLLEAGUE_AT }
              : b,
          ),
        }),
      ),
    );
    await act(() =>
      queryClient.invalidateQueries({
        queryKey: getAdminHomeBlockControllerFindAllQueryKey(),
      }),
    );

    const [, options] = (toast.undo as jest.Mock).mock.calls[0] as [
      string,
      { onUndo: () => void },
    ];
    act(() => options.onUndo());

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({
      action: "publish",
      body: { expectedUpdatedAt: HIDDEN_AT },
    });
  });

  it("a stale toggle says so and re-reads the list", async () => {
    let lists = 0;
    server.use(
      http.get("*/api/admin/home-blocks", () => {
        lists += 1;
        return HttpResponse.json({ data: blocks() });
      }),
      http.patch("*/api/admin/home-blocks/:id/:action", () =>
        HttpResponse.json(
          { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
          { status: 409 },
        ),
      ),
    );
    await renderScreen();
    const before = lists;

    await userEvent.click(
      screen.getByRole("switch", { name: d.toggleAria(dict.homeBlocks.hero) }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(d.toastStatusStale),
    );
    await waitFor(() => expect(lists).toBeGreaterThan(before));
    expect(toast.error).not.toHaveBeenCalledWith(d.toastStatusFailed);
  });
});

describe("HomeBlockList — removing", () => {
  it("a system block has no «Прибрати» at all", async () => {
    await renderScreen();

    await openRowMenu(dict.homeBlocks.hero);
    expect(
      await screen.findByRole("menuitem", { name: d.schedule }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: d.remove }),
    ).not.toBeInTheDocument();
  });

  it("a carousel block is removed after the confirm, which says the carousel stays", async () => {
    await renderScreen();

    await openRowMenu("Редакція обирає");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: d.remove }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText(d.removeCarousel("Редакція обирає")),
    ).toBeInTheDocument();
    await userEvent.click(
      within(dialog).getByRole("button", { name: d.removeConfirm }),
    );

    await waitFor(() => expect(deleted).toEqual([RAIL]));
  });
});

describe("HomeBlockList — «Додати блок»", () => {
  it("adds a CAROUSEL block live at once, after the last carousel block", async () => {
    await renderScreen();

    await userEvent.click(screen.getByRole("button", { name: d.add }));
    const dialog = await screen.findByRole("dialog", { name: t.addTitle });
    await userEvent.click(
      await within(dialog).findByRole("radio", { name: "Знижки до −40%" }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.submitAdd }),
    );

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toEqual({
      type: "CAROUSEL",
      carouselId: "c-sale",
      status: "PUBLISHED",
      // After the orphaned CAROUSEL block (index 3).
      position: 4,
    });
  });

  it("warns — and still allows — the same carousel a second time", async () => {
    await renderScreen();

    await userEvent.click(screen.getByRole("button", { name: d.add }));
    const dialog = await screen.findByRole("dialog", { name: t.addTitle });
    await userEvent.click(
      await within(dialog).findByRole("radio", { name: "Хіти продажів" }),
    );
    expect(
      within(dialog).getByText(
        t.duplicateWarning("Хіти продажів", dict.homeBlocks.asTab("Популярне")),
      ),
    ).toBeInTheDocument();
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.submitAdd }),
    );
    await waitFor(() => expect(created).toHaveLength(1));
  });

  it("adds a TABS block as a draft: title + ordered tabs", async () => {
    await renderScreen();

    await userEvent.click(screen.getByRole("button", { name: d.add }));
    const dialog = await screen.findByRole("dialog", { name: t.addTitle });
    await userEvent.click(
      within(dialog).getByRole("radio", { name: t.typeTabs }),
    );
    await userEvent.type(
      within(dialog).getByLabelText(t.titleLabel, { exact: false }),
      "Чорна пʼятниця",
    );
    const pick = await within(dialog).findByLabelText(t.newTabLabel);
    await userEvent.selectOptions(pick, "c-sale");
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.addTab }),
    );
    await userEvent.selectOptions(
      within(dialog).getByLabelText(t.newTabLabel),
      "c-picks",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.addTab }),
    );
    // Reorder the tabs inside the dialog.
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.tabUp("Редакція обирає") }),
    );
    await userEvent.click(
      within(dialog).getByRole("radio", { name: t.showDraft }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.submitAdd }),
    );

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]).toEqual({
      type: "TABS",
      title: "Чорна пʼятниця",
      tabs: ["c-picks", "c-sale"],
      status: "DRAFT",
      position: 4,
    });
  });

  it("refuses to send a CAROUSEL block without a carousel", async () => {
    await renderScreen();

    await userEvent.click(screen.getByRole("button", { name: d.add }));
    const dialog = await screen.findByRole("dialog", { name: t.addTitle });
    await within(dialog).findByRole("radio", { name: "Знижки до −40%" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.submitAdd }),
    );

    expect(
      await within(dialog).findByText(t.errors.carouselRequired),
    ).toBeInTheDocument();
    expect(created).toEqual([]);
  });
});

describe("HomeBlockList — a colleague saved the block first (TASK-1906, TASK-2537, TASK-2538)", () => {
  const c = dict.canon;
  const FRESH_AT = "2026-10-02T12:00:00.000Z";

  /**
   * The server's blocks, moved by every accepted PUT; a PUT whose token is not
   * the block's current `updatedAt` is a 409 `STALE_WRITE`.
   */
  function enforcingServer() {
    let served = blocks();
    let tick = 0;
    const puts: { id: string; body: Record<string, unknown> }[] = [];
    server.use(
      http.get("*/api/admin/home-blocks", () =>
        HttpResponse.json({ data: served }),
      ),
      http.get("*/api/admin/home-blocks/:id", ({ params }) =>
        HttpResponse.json({ data: served.find((b) => b.id === params.id) }),
      ),
      http.put("*/api/admin/home-blocks/:id", async ({ params, request }) => {
        const id = String(params.id);
        const body = (await request.json()) as Record<string, unknown>;
        puts.push({ id, body });
        const current = served.find((b) => b.id === id)!;
        if (body.expectedUpdatedAt !== current.updatedAt) {
          return HttpResponse.json(
            { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
            { status: 409 },
          );
        }
        tick += 1;
        const next: HomeBlockEntity = {
          ...current,
          ...(typeof body.title === "string" ? { title: body.title } : {}),
          ...(Array.isArray(body.tabs)
            ? {
                tabs: (body.tabs as string[]).map((tab, sortOrder) => ({
                  sortOrder,
                  carousel: carousel(tab, tab),
                })),
              }
            : {}),
          ...(body.status === "SCHEDULED"
            ? {
                status: "SCHEDULED" as const,
                scheduledAt: String(body.scheduledAt),
              }
            : {}),
          updatedAt: `2026-10-03T00:00:0${tick}.000Z`,
        };
        served = served.map((b) => (b.id === id ? next : b));
        return HttpResponse.json({ data: next });
      }),
    );
    return {
      puts,
      // The colleague renamed the TABS block in another tab.
      colleague: () => {
        served = served.map((b) =>
          b.id === TABS
            ? { ...b, title: "Хіти тижня", updatedAt: FRESH_AT }
            : b,
        );
      },
    };
  }

  async function renderGuarded() {
    renderWithProviders(
      <UnsavedChangesProvider>
        <HomeBlockList />
      </UnsavedChangesProvider>,
      { auth: { permissions: WRITER } },
    );
    await screen.findByRole("grid", { name: d.gridLabel });
    await waitFor(() => expect(rowIds()).toHaveLength(ALL.length));
  }

  async function openTabsEditor() {
    await openRowMenu("Популярне");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: d.editTabs }),
    );
    return screen.findByRole("dialog");
  }

  /** Drop «Хіти продажів» from the tabs and press «Зберегти». */
  async function dropTabAndSave(dialog: HTMLElement) {
    await userEvent.click(
      await within(dialog).findByRole("button", {
        name: t.tabRemove("Хіти продажів"),
      }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.submitSave }),
    );
  }

  it("a stale tabs save shows the panel and keeps the edit", async () => {
    const { puts, colleague } = enforcingServer();
    await renderGuarded();
    const dialog = await openTabsEditor();
    colleague();
    await dropTabAndSave(dialog);

    expect(
      await within(dialog).findByText(c.staleWriteTitle),
    ).toBeInTheDocument();
    expect(puts[0].body).toMatchObject({
      expectedUpdatedAt: "2026-10-01T00:00:00.000Z",
    });
    expect(
      within(dialog).queryByRole("button", {
        name: t.tabRemove("Хіти продажів"),
      }),
    ).not.toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: t.submitSave }),
    ).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("«Перечитати» shows the colleague's block", async () => {
    const { colleague } = enforcingServer();
    await renderGuarded();
    const dialog = await openTabsEditor();
    colleague();
    await dropTabAndSave(dialog);
    await userEvent.click(
      await within(dialog).findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() =>
      expect(
        within(dialog).getByLabelText(t.titleLabel, { exact: false }),
      ).toHaveValue("Хіти тижня"),
    );
    expect(
      within(dialog).getByRole("button", {
        name: t.tabRemove("Хіти продажів"),
      }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByText(c.staleWriteTitle),
    ).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the tabs over the fresh version, with the colleague's untouched title", async () => {
    const { puts, colleague } = enforcingServer();
    await renderGuarded();
    const dialog = await openTabsEditor();
    colleague();
    await dropTabAndSave(dialog);
    await userEvent.click(
      await within(dialog).findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(
        within(dialog).getByLabelText(t.titleLabel, { exact: false }),
      ).toHaveValue("Хіти тижня"),
    );

    await userEvent.click(
      within(dialog).getByRole("button", { name: t.submitSave }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(puts[1]).toEqual({
      id: TABS,
      body: {
        title: "Хіти тижня",
        tabs: ["c-new"],
        expectedUpdatedAt: FRESH_AT,
      },
    });
  });

  // The regression: the second write is opened from the list, which must
  // already carry the version the first one produced.
  it("a tabs save, then «Запланувати показ…» of the same block — both go through", async () => {
    const { puts } = enforcingServer();
    await renderGuarded();
    const dialog = await openTabsEditor();
    await dropTabAndSave(dialog);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    await openRowMenu("Популярне");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: d.schedule }),
    );
    const schedule = await screen.findByRole("dialog");
    fireEvent.change(
      within(schedule).getByLabelText(t.scheduledAtLabel, { exact: false }),
      { target: { value: "2099-01-01T10:00" } },
    );
    await userEvent.click(
      within(schedule).getByRole("button", { name: t.scheduleSubmit }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(puts).toHaveLength(2);
    expect(puts[1].body).toMatchObject({
      status: "SCHEDULED",
      expectedUpdatedAt: "2026-10-03T00:00:01.000Z",
    });
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("closing with an unsaved edit asks first; a clean dialog closes at once", async () => {
    enforcingServer();
    await renderGuarded();

    let dialog = await openTabsEditor();
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.cancel }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    dialog = await openTabsEditor();
    await userEvent.click(
      await within(dialog).findByRole("button", {
        name: t.tabRemove("Хіти продажів"),
      }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: t.cancel }),
    );
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: c.unsavedLeaveConfirm }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });
});

describe("HomeBlockList — read-only (home:read only)", () => {
  it("shows the same list without a single control that changes it", async () => {
    await renderScreen(["home:read"]);

    expect(
      screen.getByText(dict.readOnlyView.notices.home),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: d.add }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: dict.reorderList.handleLabel(dict.homeBlocks.hero),
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: d.rowActionsAria(dict.homeBlocks.hero),
      }),
    ).not.toBeInTheDocument();
    // The state in words instead of the switch.
    expect(within(rowEl(HERO)).getByText(d.shown)).toBeInTheDocument();

    // And a keyboard «move» does nothing.
    const row = rowEl(RECENT);
    act(() => row.focus());
    fireEvent.keyDown(row, { key: " " });
    fireEvent.keyDown(row, { key: "ArrowUp" });
    fireEvent.keyDown(row, { key: " " });
    expect(patches).toEqual([]);
  });
});
