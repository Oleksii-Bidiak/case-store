/**
 * `AdminCategoryTree` — the treegrid RTL suite (plan 158 §5 TASK-291-J, §9 list E).
 *
 * ALL move interactions are KEYBOARD-ONLY — there is not a single pointer drag in
 * here, by design: jsdom has no layout (`getBoundingClientRect()` returns zeros),
 * so dnd-kit's collision detection cannot run (§1/§3.2). Pointer correctness rests
 * on the pointer path sharing ONE `applyMove()` reducer with the keyboard path,
 * pinned by the projection fixture table in `shared/lib/sortable-tree`.
 *
 * The two exceptions to "keyboard only" are deliberate and are NOT move
 * interactions: `fireEvent.click` on a twisty (an expand/collapse control — the
 * only way to collapse an ancestor WITHOUT first focusing it, which is exactly
 * what the §7.5 "collapse with focus inside" rule is about) and on a menu item.
 */

import { focusManager } from "@tanstack/react-query";
import { http, HttpResponse, delay } from "msw";
import {
  act,
  fireEvent,
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
  type RenderWithProvidersOptions,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { resetReorderLock } from "@/shared/lib/reorder-lock";
import {
  RETURN_REFETCH_AFTER_MS,
  useRefetchOnReturn,
} from "@/shared/lib/use-refetch-on-return";
import { countLabel } from "@/shared/lib/plural";
import { getCategoryControllerGetAdminTreeQueryKey } from "@/entities/category";
import { toast } from "@/shared/ui/toast";
import { WithAuth } from "@/entities/session/model/auth-context.fixture";
import { AdminCategoryTree } from "./admin-category-tree";
import {
  EXPANDED_STORAGE_KEY,
  pointerAnnouncements,
} from "./admin-category-tree";

// Wave 198 (TASK-963): a move ends in a «Скасувати» toast. sonner renders
// nothing without a <Toaster>, so the wrapper is replaced with spies and the
// toast's own action is invoked by hand.
jest.mock("@/shared/ui/toast", () => ({
  UNDO_TOAST_DURATION_MS: 10_000,
  toast: {
    success: jest.fn(),
    error: jest.fn(),
    undo: jest.fn(() => "undo-toast"),
    dismiss: jest.fn(),
  },
}));
const undoToast = toast.undo as jest.Mock;

// TASK-2690: the one seam into a pointer drag. The REAL `DndContext` still
// renders; a test only hands the primitive the start / end / cancel events
// dnd-kit would emit, to check what the grid does WHILE a drag is held. No
// drop is ever projected through it (see the header).
type DndHandler = (event: unknown) => void;
const mockDndProps: {
  current: {
    onDragStart?: DndHandler;
    onDragEnd?: DndHandler;
    onDragCancel?: DndHandler;
  } | null;
} = { current: null };
jest.mock("@dnd-kit/core", () => {
  const actual = jest.requireActual("@dnd-kit/core");
  const { createElement } = jest.requireActual("react");
  return {
    ...actual,
    DndContext: (props: Record<string, unknown>) => {
      mockDndProps.current = props;
      return createElement(actual.DndContext, props);
    },
  };
});

/* ─────────────────────────────── fixtures ──────────────────────────────── */

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // Аксесуари (root, 2 children)
const A1 = "a1aaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; //   Чохли (has 1 child)
const A1A = "a1a1aaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; //     Силіконові
const A2 = "a2aaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; //   Скло
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // Кабелі (root)
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // Зарядки (root)

const NAMES: Record<string, string> = {
  [A]: "Аксесуари",
  [A1]: "Чохли",
  [A1A]: "Силіконові",
  [A2]: "Скло",
  [B]: "Кабелі",
  [C]: "Зарядки",
};

interface Node {
  id: string;
  parentId: string | null;
  depth: number;
  children: Node[];
  /** Server-side status; defaults to active (TASK-408 badge cases override it). */
  isActive?: boolean;
  /** ACTIVE products filed DIRECTLY here; defaults to 0. */
  productCount?: number;
  /** ACTIVE products here AND below; defaults to `productCount`. */
  subtreeProductCount?: number;
  /** `Category.icon` (TASK-1956); defaults to null. */
  icon?: string | null;
}

function node(
  id: string,
  parentId: string | null,
  depth: number,
  children: Node[] = [],
  counts: Pick<
    Node,
    "isActive" | "productCount" | "subtreeProductCount" | "icon"
  > = {},
): Node {
  return { id, parentId, depth, children, ...counts };
}

/** Default shape: A(A1(A1A), A2), B, C. */
const DEFAULT_ROOTS = (): Node[] => [
  node(A, null, 1, [node(A1, A, 2, [node(A1A, A1, 3)]), node(A2, A, 2)]),
  node(B, null, 1),
  node(C, null, 1),
];

/** The nested `AdminCategoryTreeNodeEntity[]` the admin tree endpoint returns. */
function treeResponse(roots: Node[] = DEFAULT_ROOTS()) {
  const toEntity = (n: Node, sortOrder: number): unknown => ({
    id: n.id,
    name: NAMES[n.id],
    slug: n.id.slice(0, 4),
    description: null,
    image: null,
    isActive: n.isActive ?? true,
    sortOrder,
    metaTitle: null,
    metaDescription: null,
    updatedAt: "2026-07-01T00:00:00.000Z",
    parentId: n.parentId,
    productCount: n.productCount ?? 0,
    subtreeProductCount: n.subtreeProductCount ?? n.productCount ?? 0,
    depth: n.depth,
    icon: n.icon ?? null,
    children: n.children.map((child, i) => toEntity(child, i)),
  });

  return { data: roots.map((root, i) => toEntity(root, i)) };
}

/* ────────────────────────────── environment ────────────────────────────── */

const mockPush = jest.fn();
// TASK-423: the search box writes through the shared `useUrlParams`, which
// REPLACES rather than pushes — a filter keystroke is view state, not a
// navigation the Back button should have to undo.
const mockReplace = jest.fn();
let mockSearchParams = new URLSearchParams("");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  usePathname: () => "/categories",
  useSearchParams: () => mockSearchParams,
}));

/** Every PATCH body the widget sent, in order. */
let bodies: unknown[] = [];
/** How many times the tree was read through `mockReorder`'s handler. */
let treeReads = 0;

function mockReorder(
  respond: () => Response | Promise<Response> = () =>
    HttpResponse.json(treeResponse()),
) {
  treeReads = 0;
  server.use(
    http.get("*/api/categories/admin/tree", () => {
      treeReads += 1;
      return HttpResponse.json(treeResponse());
    }),
    http.patch("*/api/admin/categories/reorder", async ({ request }) => {
      bodies.push(await request.json());
      return respond();
    }),
  );
}

beforeEach(() => {
  resetReorderLock();
  undoToast.mockClear();
  bodies = [];
  mockPush.mockClear();
  mockReplace.mockClear();
  mockSearchParams = new URLSearchParams("");
  window.localStorage.clear();
});

/* ─────────────────────────────── DOM helpers ───────────────────────────── */

const rowEl = (id: string): HTMLTableRowElement => {
  const el = document.getElementById(`cat-row-${id}`);
  if (!el) throw new Error(`row ${NAMES[id] ?? id} is not rendered`);
  return el as HTMLTableRowElement;
};

const dataRows = (): HTMLTableRowElement[] =>
  Array.from(document.querySelectorAll<HTMLTableRowElement>("tr[aria-level]"));

const visibleIds = (): string[] =>
  dataRows().map((r) => (r.id ?? "").replace("cat-row-", ""));

const polite = () => screen.getByTestId("tree-live-polite").textContent ?? "";
const assertive = () =>
  screen.getByTestId("tree-live-assertive").textContent ?? "";

/** The tree's editor (TASK-1781): every move and toggle needs this key. */
const WRITER = { permissions: ["categories:write"] };

async function renderTree(auth?: RenderWithProvidersOptions["auth"]) {
  const result = renderWithProviders(<AdminCategoryTree />, {
    auth: auth ?? WRITER,
  });
  await screen.findByRole("treegrid");
  await waitFor(() => expect(dataRows().length).toBeGreaterThan(0));
  return result;
}

/**
 * The §7.1 / §10 ARIA invariants, re-derived from the DOM alone and asserted
 * after EVERY case (including after a search and after a collapse):
 *
 * - `aria-level` / `aria-posinset` / `aria-setsize` agree with the row order;
 * - a row WITHOUT `aria-expanded` (a leaf) never has visible children, and a row
 *   with `aria-expanded="true"` always does;
 * - EXACTLY ONE row owns `tabIndex === 0` (the roving-tabindex invariant);
 * - no deprecated `aria-grabbed`/`aria-dropeffect`, no row `aria-roledescription`.
 */
function assertAriaInvariants() {
  const rows = dataRows();
  const levels = rows.map((r) => Number(r.getAttribute("aria-level")));

  // Parent of row i = the last preceding row with a SHALLOWER level.
  const parentIndex = rows.map((_, i) => {
    for (let j = i - 1; j >= 0; j -= 1) {
      if (levels[j] < levels[i]) return j;
    }
    return -1;
  });

  rows.forEach((row, i) => {
    const siblings = rows
      .map((_, j) => j)
      .filter(
        (j) => levels[j] === levels[i] && parentIndex[j] === parentIndex[i],
      );
    expect(row.getAttribute("aria-posinset")).toBe(
      String(siblings.indexOf(i) + 1),
    );
    expect(row.getAttribute("aria-setsize")).toBe(String(siblings.length));

    const hasVisibleChild = levels[i + 1] === levels[i] + 1;
    const expandedAttr = row.getAttribute("aria-expanded");
    if (expandedAttr === "true") expect(hasVisibleChild).toBe(true);
    else expect(hasVisibleChild).toBe(false);

    expect(row).not.toHaveAttribute("aria-grabbed");
    expect(row).not.toHaveAttribute("aria-dropeffect");
    expect(row).not.toHaveAttribute("aria-roledescription");
  });

  expect(rows.filter((r) => r.tabIndex === 0)).toHaveLength(1);
}

/* ──────────────────────────────── the suite ────────────────────────────── */

describe("AdminCategoryTree — ARIA model (§7.1)", () => {
  it("renders a treegrid whose rows carry authored level/posinset/setsize, with aria-expanded on PARENT rows only", async () => {
    mockReorder();
    await renderTree();

    // Default expanded state: roots expanded, level 2 collapsed (§3.11).
    expect(visibleIds()).toEqual([A, A1, A2, B, C]);

    expect(rowEl(A)).toHaveAttribute("aria-level", "1");
    expect(rowEl(A)).toHaveAttribute("aria-posinset", "1");
    expect(rowEl(A)).toHaveAttribute("aria-setsize", "3");
    expect(rowEl(A)).toHaveAttribute("aria-expanded", "true");

    // A1 HAS a child (collapsed) → aria-expanded="false".
    expect(rowEl(A1)).toHaveAttribute("aria-expanded", "false");
    // A2 / B / C are leaves → NO aria-expanded at all.
    expect(rowEl(A2)).not.toHaveAttribute("aria-expanded");
    expect(rowEl(B)).not.toHaveAttribute("aria-expanded");

    const grid = screen.getByRole("treegrid");
    expect(grid).toHaveAttribute("aria-busy", "false");
    expect(grid).toHaveAttribute(
      "aria-describedby",
      "cat-tree-instructions-long",
    );
    expect(rowEl(A)).toHaveAttribute(
      "aria-describedby",
      "cat-tree-instructions-short",
    );
    expect(
      document.getElementById("cat-tree-instructions-long")?.textContent,
    ).toBe(dict.reorderTree.instructionsLong);
    expect(
      document.getElementById("cat-tree-instructions-short")?.textContent,
    ).toBe(dict.reorderTree.instructionsShort);

    assertAriaInvariants();
  });

  it("renders EXACTLY two live regions, both EMPTY on mount", async () => {
    mockReorder();
    await renderTree();

    expect(document.querySelectorAll("[aria-live]")).toHaveLength(2);
    expect(polite()).toBe("");
    expect(assertive()).toBe("");
    assertAriaInvariants();
  });
});

describe("AdminCategoryTree — keyboard moves (§7.2)", () => {
  it("keyboard REORDER sends the exact request body and announces exactly one message per action", async () => {
    mockReorder();
    await renderTree();

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), { key: " " });
    expect(polite()).toBe(
      dict.reorderTree.announce.grabbedRoot("Кабелі", 2, 3),
    );
    expect(assertive()).toBe("");
    expect(rowEl(B)).toHaveAttribute("data-grabbed", "true");

    fireEvent.keyDown(rowEl(B), { key: "ArrowUp" });
    expect(polite()).toBe(dict.reorderTree.announce.movedRoot("Кабелі", 1, 3));
    expect(visibleIds()).toEqual([B, A, A1, A2, C]);
    expect(bodies).toHaveLength(0); // nothing committed yet

    fireEvent.keyDown(rowEl(B), { key: "Enter" });

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      groups: [{ parentId: null, orderedIds: [B, A, C] }],
    });
    await waitFor(() => expect(polite()).toContain(dict.categories.tree.undo));
    assertAriaInvariants();
  });

  it("keyboard REPARENT sends BOTH buckets and recomputes level/posinset/setsize on both lists", async () => {
    mockReorder();
    await renderTree();

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), { key: " " });
    fireEvent.keyDown(rowEl(B), { key: "ArrowRight" }); // indent under Аксесуари

    // Кабелі: root (level 1, 2 of 3) → child of Аксесуари (level 2, 3 of 3).
    expect(rowEl(B)).toHaveAttribute("aria-level", "2");
    expect(rowEl(B)).toHaveAttribute("aria-posinset", "3");
    expect(rowEl(B)).toHaveAttribute("aria-setsize", "3");
    // The SOURCE list is recomputed too — Зарядки is now 2 of 2 at the root.
    expect(rowEl(C)).toHaveAttribute("aria-level", "1");
    expect(rowEl(C)).toHaveAttribute("aria-posinset", "2");
    expect(rowEl(C)).toHaveAttribute("aria-setsize", "2");
    expect(polite()).toBe(
      dict.reorderTree.announce.indented("Кабелі", "Аксесуари", 3, 3, 2),
    );
    assertAriaInvariants();

    fireEvent.keyDown(rowEl(B), { key: " " }); // commit

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      groups: [
        { parentId: null, orderedIds: [A, C] },
        { parentId: A, orderedIds: [A1, A2, B] },
      ],
    });
    assertAriaInvariants();
  });

  it("MENU ⇄ KEYBOARD PARITY: «Перемістити вгору» produces the byte-identical body that Alt+Shift+ArrowUp does", async () => {
    mockReorder();
    const first = await renderTree();

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), {
      key: "ArrowUp",
      altKey: true,
      shiftKey: true,
    });
    await waitFor(() => expect(bodies).toHaveLength(1));
    const fromKeyboard = bodies[0];

    first.unmount();
    bodies = [];
    resetReorderLock();

    await renderTree();
    // Keyboard-only, end to end: Shift+F10 opens the row's "Дії" menu (§7.2) and
    // Radix moves focus to the first item; Enter activates it.
    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), { key: "F10", shiftKey: true });
    const item = await screen.findByRole("menuitem", {
      name: dict.categories.tree.moveUp,
    });
    fireEvent.keyDown(item, { key: "Enter" });

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual(fromKeyboard);
    expect(fromKeyboard).toEqual({
      groups: [{ parentId: null, orderedIds: [B, A, C] }],
    });
  });

  it("Alt+Shift+←/→ are handled; bare Alt+←/→ are NOT bound (browser Back/Forward)", async () => {
    mockReorder();
    await renderTree();

    // Bare Alt+arrow: not preventDefault-ed, no move, no request.
    rowEl(A2).focus();
    expect(
      fireEvent.keyDown(rowEl(A2), { key: "ArrowLeft", altKey: true }),
    ).toBe(true);
    expect(
      fireEvent.keyDown(rowEl(A2), { key: "ArrowRight", altKey: true }),
    ).toBe(true);
    expect(visibleIds()).toEqual([A, A1, A2, B, C]);
    expect(bodies).toHaveLength(0);

    // Alt+Shift+ArrowRight: indent Скло under Чохли — handled, committed.
    expect(
      fireEvent.keyDown(rowEl(A2), {
        key: "ArrowRight",
        altKey: true,
        shiftKey: true,
      }),
    ).toBe(false);

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      groups: [
        { parentId: A, orderedIds: [A1] },
        { parentId: A1, orderedIds: [A1A, A2] },
      ],
    });
    assertAriaInvariants();
  });

  it("Escape CANCELS: order restored, focus back on the row, ZERO network calls", async () => {
    mockReorder();
    await renderTree();

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), { key: " " });
    fireEvent.keyDown(rowEl(B), { key: "ArrowUp" });
    expect(visibleIds()).toEqual([B, A, A1, A2, C]);

    fireEvent.keyDown(rowEl(B), { key: "Escape" });

    expect(visibleIds()).toEqual([A, A1, A2, B, C]);
    expect(rowEl(B)).toHaveAttribute("data-grabbed", "false");
    expect(rowEl(B)).toHaveFocus();
    expect(polite()).toBe(
      dict.reorderTree.announce.cancelled("Кабелі", 2, 3, dict.categories.root),
    );
    expect(bodies).toHaveLength(0);
    assertAriaInvariants();
  });

  it("focus FOLLOWS THE NODE after every move-mode step", async () => {
    mockReorder();
    await renderTree();

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), { key: " " });

    fireEvent.keyDown(rowEl(B), { key: "ArrowUp" });
    expect(rowEl(B)).toHaveFocus();
    expect(visibleIds()[0]).toBe(B);

    fireEvent.keyDown(rowEl(B), { key: "ArrowDown" });
    expect(rowEl(B)).toHaveFocus();

    fireEvent.keyDown(rowEl(B), { key: "End" });
    expect(rowEl(B)).toHaveFocus();
    expect(visibleIds()[visibleIds().length - 1]).toBe(B);
    assertAriaInvariants();
  });

  it("Tab is swallowed mid-move and announced", async () => {
    mockReorder();
    await renderTree();

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), { key: " " });
    expect(fireEvent.keyDown(rowEl(B), { key: "Tab" })).toBe(false);
    expect(polite()).toBe(dict.reorderTree.announce.tabBlocked);
    expect(rowEl(B)).toHaveAttribute("data-grabbed", "true");
    assertAriaInvariants();
  });

  it("boundary refusals are announced, never silent", async () => {
    mockReorder();
    await renderTree();

    rowEl(A).focus();
    fireEvent.keyDown(rowEl(A), { key: " " });
    fireEvent.keyDown(rowEl(A), { key: "ArrowUp" });
    expect(polite()).toBe(dict.reorderTree.announce.atTop);
    fireEvent.keyDown(rowEl(A), { key: "ArrowRight" });
    expect(polite()).toBe(dict.reorderTree.announce.cannotIndentNoSibling);
    fireEvent.keyDown(rowEl(A), { key: "ArrowLeft" });
    expect(polite()).toBe(dict.reorderTree.announce.cannotOutdentRoot);
    expect(bodies).toHaveLength(0);
    assertAriaInvariants();
  });
});

describe("AdminCategoryTree — illegal targets (§7.2)", () => {
  it("the grabbed node's own subtree is aria-disabled and is never a landing slot for ArrowDown", async () => {
    mockReorder();
    await renderTree();

    rowEl(A).focus();
    fireEvent.keyDown(rowEl(A), { key: " " });

    // subtree(Аксесуари) — its own descendants can never receive it.
    expect(rowEl(A1)).toHaveAttribute("aria-disabled", "true");
    expect(rowEl(A2)).toHaveAttribute("aria-disabled", "true");
    expect(rowEl(B)).not.toHaveAttribute("aria-disabled");

    // ArrowDown walks SIBLINGS only — the node lands after Кабелі, never inside
    // its own (aria-disabled) subtree, and never changes level.
    fireEvent.keyDown(rowEl(A), { key: "ArrowDown" });
    expect(visibleIds()).toEqual([B, A, A1, A2, C]);
    expect(rowEl(A)).toHaveAttribute("aria-level", "1");
    expect(rowEl(A)).toHaveAttribute("aria-posinset", "2");
    expect(rowEl(A1)).toHaveAttribute("aria-level", "2");
    assertAriaInvariants();
  });
});

describe("AdminCategoryTree — expand / collapse (§7.5, §3.11)", () => {
  it("collapsing an ancestor of the focused row focuses the ANCESTOR, not document.body", async () => {
    mockReorder();
    await renderTree();

    // Expand Чохли so Силіконові is visible, then put the roving focus on it.
    rowEl(A1).focus();
    fireEvent.keyDown(rowEl(A1), { key: "ArrowRight" }); // expand
    await waitFor(() => expect(visibleIds()).toContain(A1A));
    fireEvent.keyDown(rowEl(A1), { key: "ArrowRight" }); // focus first child
    expect(rowEl(A1A)).toHaveFocus();
    assertAriaInvariants();

    // Collapse the GRANDPARENT via its twisty, WITHOUT focusing it first — this
    // is the only way to reach §7.5's "collapse an ancestor of the focused row".
    fireEvent.click(
      within(rowEl(A)).getByRole("button", {
        name: dict.categories.tree.collapseRow("Аксесуари"),
      }),
    );

    expect(document.activeElement).not.toBe(document.body);
    expect(rowEl(A)).toHaveFocus();
    expect(visibleIds()).toEqual([A, B, C]);
    assertAriaInvariants();
  });

  it("persists the expanded set to localStorage", async () => {
    mockReorder();
    await renderTree();

    rowEl(A1).focus();
    fireEvent.keyDown(rowEl(A1), { key: "ArrowRight" });

    await waitFor(() => {
      const stored = JSON.parse(
        window.localStorage.getItem(EXPANDED_STORAGE_KEY) ?? "[]",
      ) as string[];
      expect(stored).toContain(A1);
    });
    assertAriaInvariants();
  });
});

describe("AdminCategoryTree — search filter (§3.11)", () => {
  /**
   * TASK-423 — this was the panel's last search-on-Enter form. It is the shared
   * search-as-you-type box now, and the two things that make this screen
   * different are unchanged: the matching is still LOCAL (the tree arrives in
   * one response, and a server-side search would cut the ancestor chain a match
   * has to be shown inside) and an active term still locks reordering.
   */
  it("types the term into the URL — no submit button left on the screen", async () => {
    mockReorder();
    await renderTree();

    await userEvent.type(
      screen.getByLabelText(dict.categories.searchAria),
      "Скло",
    );

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith(
        expect.stringContaining("search="),
      ),
    );
    expect(
      // The old submit button's label; the debounce replaced it (TASK-816 dropped the key).
      screen.queryByRole("button", { name: "Пошук" }),
    ).not.toBeInTheDocument();
  });

  it("shows matches with their ancestors, LOCKS every move affordance and announces the lock", async () => {
    mockSearchParams = new URLSearchParams("search=Силіконові");
    mockReorder();
    await renderTree();

    // Match + auto-expanded ancestor chain only.
    expect(visibleIds()).toEqual([A, A1, A1A]);
    await waitFor(() =>
      expect(polite()).toBe(dict.reorderTree.announce.searchLocked),
    );

    // The drag handle is aria-disabled — DnD is off while the visible order is
    // not the real sibling order.
    const handle = within(rowEl(A1A)).getByRole("button", {
      name: dict.reorderTree.handleLabel("Силіконові"),
    });
    expect(handle).toHaveAttribute("aria-disabled", "true");

    // …and so is every keyboard move.
    rowEl(A1A).focus();
    fireEvent.keyDown(rowEl(A1A), {
      key: "ArrowUp",
      altKey: true,
      shiftKey: true,
    });
    fireEvent.keyDown(rowEl(A1A), { key: " " });
    expect(polite()).toBe(dict.reorderTree.announce.searchLocked);
    expect(rowEl(A1A)).toHaveAttribute("data-grabbed", "false");
    expect(bodies).toHaveLength(0);
    assertAriaInvariants();
  });
});

describe("AdminCategoryTree — server rejections (§7.3, §7.5)", () => {
  async function moveAndFail(status: number, error: string) {
    mockReorder(() =>
      HttpResponse.json(
        { statusCode: status, error, message: "x" },
        { status },
      ),
    );
    await renderTree();
    const readsBeforeMove = treeReads;

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), {
      key: "ArrowUp",
      altKey: true,
      shiftKey: true,
    });
    await waitFor(() => expect(bodies).toHaveLength(1));
    return { readsBeforeMove };
  }

  it("400 CATEGORY_CYCLE → assertive alert, FULL rollback, focus back on the moved row", async () => {
    const { readsBeforeMove } = await moveAndFail(400, "CATEGORY_CYCLE");

    await waitFor(() =>
      expect(assertive()).toBe(
        dict.reorderTree.rejected.CATEGORY_CYCLE(
          "Кабелі",
          dict.categories.root,
        ),
      ),
    );
    // Rollback: the optimistic override is dropped, the server order is back.
    await waitFor(() => expect(visibleIds()).toEqual([A, A1, A2, B, C]));
    expect(rowEl(B)).toHaveFocus();
    // A refusal of the move itself is not a reason to re-read the tree.
    expect(treeReads).toBe(readsBeforeMove);
    assertAriaInvariants();
  });

  it("CATEGORY_NOT_FOUND → the mapped string, naming no row, and the tree is re-read (TASK-2607)", async () => {
    const { readsBeforeMove } = await moveAndFail(404, "CATEGORY_NOT_FOUND");

    await waitFor(() =>
      expect(assertive()).toBe(dict.reorderTree.rejected.CATEGORY_NOT_FOUND),
    );
    await waitFor(() => expect(treeReads).toBeGreaterThan(readsBeforeMove));
    assertAriaInvariants();
  });

  it("an UNKNOWN error code → the rejectedUnknown fallback (never empty, never English)", async () => {
    await moveAndFail(400, "SOMETHING_THE_CLIENT_HAS_NEVER_HEARD_OF");

    await waitFor(() =>
      expect(assertive()).toBe(dict.reorderTree.rejectedUnknown("Кабелі")),
    );
    expect(assertive()).not.toBe("");
    assertAriaInvariants();
  });

  it("409 CATEGORY_TREE_STALE → assertive conflict, refetch, re-focus, then the new position politely", async () => {
    await moveAndFail(409, "CATEGORY_TREE_STALE");

    await waitFor(() =>
      expect(assertive()).toBe(dict.reorderTree.rejected.CATEGORY_TREE_STALE),
    );
    // Refetched → re-focused → the operator's node reads out its NEW position.
    await waitFor(() => expect(rowEl(B)).toHaveFocus());
    await waitFor(() =>
      expect(polite()).toBe(
        dict.reorderTree.announce.positionAfterConflict(
          "Кабелі",
          2,
          3,
          1,
          null,
        ),
      ),
    );
    assertAriaInvariants();
  });
});

describe("AdminCategoryTree — single in-flight PATCH (§3.11)", () => {
  it("a second move while a PATCH is pending fires NO second call, announces busy, and the grid is aria-busy", async () => {
    mockReorder(async () => {
      await delay(200);
      return HttpResponse.json(treeResponse());
    });
    await renderTree();

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), {
      key: "ArrowUp",
      altKey: true,
      shiftKey: true,
    });

    await waitFor(() =>
      expect(screen.getByRole("treegrid")).toHaveAttribute("aria-busy", "true"),
    );
    await waitFor(() =>
      expect(polite()).toBe(dict.reorderTree.announce.saving),
    );

    // A DIFFERENT, individually-legal move while the first is still saving.
    rowEl(C).focus();
    fireEvent.keyDown(rowEl(C), {
      key: "ArrowUp",
      altKey: true,
      shiftKey: true,
    });
    expect(polite()).toBe(dict.reorderTree.announce.busyRefused);

    await waitFor(() =>
      expect(screen.getByRole("treegrid")).toHaveAttribute(
        "aria-busy",
        "false",
      ),
    );
    expect(bodies).toHaveLength(1);
    assertAriaInvariants();
  });
});

describe("AdminCategoryTree — pointer-drag announcements (§7.3)", () => {
  // jsdom has no layout, so a REAL dnd-kit drag cannot run here (§3.2). What
  // CAN be pinned is the announcement callbacks the widget hands to the
  // primitive: they must resolve the row's REAL position, never placeholders.
  const items = [
    { id: A, parentId: null, label: "Аксесуари" },
    { id: A1, parentId: A, label: "Чохли" },
    { id: A1A, parentId: A1, label: "Силіконові" },
    { id: A2, parentId: A, label: "Скло" },
    { id: B, parentId: null, label: "Кабелі" },
    { id: C, parentId: null, label: "Зарядки" },
  ];

  it("droppedNoop names the row's REAL position, size and parent — not 1 of 1 at the root", () => {
    const announce = pointerAnnouncements(items);

    expect(announce.droppedNoop?.(items[3])).toBe(
      dict.reorderTree.announce.committedNoop("Скло", 2, 2, "Аксесуари"),
    );
    expect(announce.droppedNoop?.(items[4])).toBe(
      dict.reorderTree.announce.committedNoop(
        "Кабелі",
        2,
        3,
        dict.categories.root,
      ),
    );
  });

  it("a pointer pick-up and a pointer cancel are announced (never silent)", () => {
    const announce = pointerAnnouncements(items);

    expect(announce.grabbed?.(items[1])).toBe(
      dict.reorderTree.announce.grabbed("Чохли", 1, 2, 2, "Аксесуари"),
    );
    expect(announce.grabbed?.(items[4])).toBe(
      dict.reorderTree.announce.grabbedRoot("Кабелі", 2, 3),
    );
    expect(announce.cancelled?.(items[3])).toBe(
      dict.reorderTree.announce.cancelled("Скло", 2, 2, "Аксесуари"),
    );
  });
});

describe("AdminCategoryTree — row-internal Tab cycle (§7.1, §7.2)", () => {
  it("Tab from the focused row walks ITS controls in DOM order, then leaves the grid", async () => {
    mockReorder();
    await renderTree();

    rowEl(A).focus();
    const row = within(rowEl(A));

    // The selection checkbox is the row's first control in DOM order (TASK-293).
    await userEvent.tab();
    expect(
      row.getByRole("checkbox", {
        name: dict.categories.tree.bulk.selectRow("Аксесуари"),
      }),
    ).toHaveFocus();

    // Wave 198 (КТ1): the grip leads the name cell, the twisty follows it.
    await userEvent.tab();
    expect(
      row.getByRole("button", {
        name: dict.reorderTree.handleLabel("Аксесуари"),
      }),
    ).toHaveFocus();

    await userEvent.tab();
    expect(
      row.getByRole("button", {
        name: dict.categories.tree.collapseRow("Аксесуари"),
      }),
    ).toHaveFocus();

    await userEvent.tab();
    expect(
      row.getByRole("button", { name: dict.statusToggle.categoryDeactivate }),
    ).toHaveFocus();

    await userEvent.tab();
    expect(
      row.getByRole("button", {
        name: dict.categories.tree.actionsLabel("Аксесуари"),
      }),
    ).toHaveFocus();

    // From the last control, Tab LEAVES the grid — it never walks into the
    // controls of the other rows.
    await userEvent.tab();
    const grid = screen.getByRole("treegrid");
    expect(grid.contains(document.activeElement)).toBe(false);
    assertAriaInvariants();
  });

  it("only the roving-tabindex OWNER row's controls are tabbable", async () => {
    mockReorder();
    await renderTree();

    rowEl(A).focus();

    const otherGrip = within(rowEl(B)).getByRole("button", {
      name: dict.reorderTree.handleLabel("Кабелі"),
    });
    const otherMenu = within(rowEl(B)).getByRole("button", {
      name: dict.categories.tree.actionsLabel("Кабелі"),
    });
    expect(otherGrip.tabIndex).toBe(-1);
    expect(otherMenu.tabIndex).toBe(-1);
    assertAriaInvariants();
  });
});

/**
 * TASK-423 — «Зробити кореневою» is the journey «Підняти на рівень вище» could
 * only make one step at a time, with nothing on screen saying a second step was
 * possible. It composes that same step rather than building its own
 * `{ targetParentId: null }` move, so it inherits the cycle guard, the depth
 * check and the advisory lock instead of going around them.
 */
describe("AdminCategoryTree — «Зробити кореневою» (TASK-423)", () => {
  it("lifts a level-3 category to the root in ONE action, emptying the bucket it left", async () => {
    mockReorder();
    await renderTree();

    rowEl(A1).focus();
    fireEvent.keyDown(rowEl(A1), { key: "ArrowRight" }); // expand Чохли
    await waitFor(() => expect(visibleIds()).toContain(A1A));

    rowEl(A1A).focus();
    fireEvent.keyDown(rowEl(A1A), { key: "F10", shiftKey: true });
    fireEvent.keyDown(
      await screen.findByRole("menuitem", {
        name: dict.categories.tree.makeRoot,
      }),
      { key: "Enter" },
    );

    await waitFor(() => expect(bodies).toHaveLength(1));
    const { groups } = bodies[0] as {
      groups: { parentId: string | null; orderedIds: string[] }[];
    };

    // Two outdents' worth of tree in one PATCH: Силіконові lands at the root
    // directly after the top-level ancestor it came out of…
    expect(groups.find((g) => g.parentId === null)?.orderedIds).toEqual([
      A,
      A1A,
      B,
      C,
    ]);
    // …and Чохли is left with no children at all — an empty `orderedIds` is the
    // contract's way of saying "this parent lost its last child".
    expect(groups.find((g) => g.parentId === A1)?.orderedIds).toEqual([]);
  });

  it("is hidden — not disabled — on a row that is already at the root", async () => {
    mockReorder();
    await renderTree();

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), { key: "F10", shiftKey: true });
    // The menu is open: its first item is there…
    await screen.findByRole("menuitem", { name: dict.categories.tree.moveUp });
    // …and neither level-changing item is, exactly like «Підняти на рівень вище».
    expect(
      screen.queryByRole("menuitem", { name: dict.categories.tree.makeRoot }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: dict.categories.tree.outdent }),
    ).not.toBeInTheDocument();
  });
});

describe("AdminCategoryTree — coarse-pointer targets (§7.7)", () => {
  it("the row's «Дії» trigger is ≥44×44 CSS px below `md` (pointer DnD is off there)", async () => {
    mockReorder();
    await renderTree();

    const trigger = within(rowEl(B)).getByRole("button", {
      name: dict.categories.tree.actionsLabel("Кабелі"),
    });
    expect(trigger).toHaveClass("min-h-11", "min-w-11");
    // …and compact again from `md` up, exactly like the grip handle.
    expect(trigger).toHaveClass("md:min-h-0", "md:min-w-0");
  });
});

describe("AdminCategoryTree — focus never falls to document.body (§7.5)", () => {
  it("a search filter that hides the focused row moves focus to the new tabindex owner", async () => {
    mockReorder();
    const view = await renderTree();

    // Focus a row that the upcoming search will NOT match (and whose ancestors
    // it will not match either).
    rowEl(A1).focus();
    fireEvent.keyDown(rowEl(A1), { key: "ArrowRight" }); // expand Чохли
    await waitFor(() => expect(visibleIds()).toContain(A1A));
    fireEvent.keyDown(rowEl(A1), { key: "ArrowRight" }); // focus Силіконові
    expect(rowEl(A1A)).toHaveFocus();

    // The `?search=` param lands (deep link / Back-Forward) — Силіконові
    // unmounts under the focused element.
    mockSearchParams = new URLSearchParams("search=Кабелі");
    view.rerender(<AdminCategoryTree />);

    expect(visibleIds()).toEqual([B]);
    expect(document.activeElement).not.toBe(document.body);
    expect(rowEl(B)).toHaveFocus();
    assertAriaInvariants();
  });
});

describe("AdminCategoryTree — server tree replaced under a held grab (§7.5)", () => {
  it("cancels the uncommitted move instead of committing a diff against a tree that no longer exists", async () => {
    mockReorder();
    const view = await renderTree();

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), { key: " " });
    fireEvent.keyDown(rowEl(B), { key: "ArrowUp" });
    expect(visibleIds()).toEqual([B, A, A1, A2, C]);
    expect(rowEl(B)).toHaveAttribute("data-grabbed", "true");

    // Another admin's write (or this operator's own status toggle) lands: the
    // admin-tree query is replaced while the row is still held.
    act(() => {
      view.queryClient.setQueryData(
        getCategoryControllerGetAdminTreeQueryKey(),
        treeResponse([
          node(A, null, 1, [
            node(A1, A, 2, [node(A1A, A1, 3)]),
            node(A2, A, 2),
          ]),
          node(C, null, 1),
          node(B, null, 1),
        ]),
      );
    });

    await waitFor(() =>
      expect(polite()).toBe(dict.reorderTree.announce.treeChangedDuringMove),
    );
    expect(rowEl(B)).toHaveAttribute("data-grabbed", "false");
    // The fresh SERVER order renders — not the stale preview.
    expect(visibleIds()).toEqual([A, A1, A2, C, B]);
    expect(bodies).toHaveLength(0);
    assertAriaInvariants();
  });
});

describe("AdminCategoryTree — undo rejection names the undo's TARGET (§7.3)", () => {
  it("a CATEGORY_CYCLE on undo names the parent the undo was restoring to, not the current one", async () => {
    let call = 0;
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json(treeResponse()),
      ),
      http.patch("*/api/admin/categories/reorder", async ({ request }) => {
        bodies.push(await request.json());
        call += 1;
        if (call === 1) {
          // The outdent succeeded: Силіконові now sits under Аксесуари.
          return HttpResponse.json(
            treeResponse([
              node(A, null, 1, [
                node(A1, A, 2),
                node(A1A, A, 2),
                node(A2, A, 2),
              ]),
              node(B, null, 1),
              node(C, null, 1),
            ]),
          );
        }
        return HttpResponse.json(
          { statusCode: 400, error: "CATEGORY_CYCLE", message: "x" },
          { status: 400 },
        );
      }),
    );
    await renderTree();

    // Outdent Силіконові out of Чохли, then undo it.
    rowEl(A1).focus();
    fireEvent.keyDown(rowEl(A1), { key: "ArrowRight" }); // expand
    await waitFor(() => expect(visibleIds()).toContain(A1A));
    rowEl(A1A).focus();
    fireEvent.keyDown(rowEl(A1A), {
      key: "ArrowLeft",
      altKey: true,
      shiftKey: true,
    });
    await waitFor(() => expect(bodies).toHaveLength(1));

    const undo = await screen.findByRole("button", {
      name: dict.categories.tree.undo,
    });
    await waitFor(() => expect(undo).toHaveAttribute("aria-disabled", "false"));
    fireEvent.click(undo);

    await waitFor(() => expect(bodies).toHaveLength(2));
    // The undo aimed Силіконові back under „Чохли“ — NOT under „Аксесуари“,
    // where the original move left it.
    await waitFor(() =>
      expect(assertive()).toBe(
        dict.reorderTree.rejected.CATEGORY_CYCLE("Силіконові", "Чохли"),
      ),
    );
  });
});

describe("AdminCategoryTree — key-repeat suppression (§7.3)", () => {
  it("a HELD arrow announces only the SETTLED position, after the 150 ms idle", async () => {
    mockReorder();
    await renderTree();

    jest.useFakeTimers();
    try {
      rowEl(C).focus();
      fireEvent.keyDown(rowEl(C), { key: " " });
      expect(polite()).toBe(
        dict.reorderTree.announce.grabbedRoot("Зарядки", 3, 3),
      );

      // Held key: the intermediate step is SUPPRESSED — the region still shows
      // the pick-up message, not the intermediate position.
      fireEvent.keyDown(rowEl(C), { key: "ArrowUp", repeat: true });
      expect(polite()).toBe(
        dict.reorderTree.announce.grabbedRoot("Зарядки", 3, 3),
      );

      fireEvent.keyDown(rowEl(C), { key: "ArrowUp", repeat: true });
      act(() => {
        jest.advanceTimersByTime(160);
      });

      // Only the settled position is spoken.
      expect(polite()).toBe(
        dict.reorderTree.announce.movedRoot("Зарядки", 1, 3),
      );
      expect(visibleIds()[0]).toBe(C);
    } finally {
      jest.useRealTimers();
    }
    assertAriaInvariants();
  });
});

/* ───────────────── multi-select + bulk status (TASK-293) ───────────────── */

const bulkBodies: unknown[] = [];

/**
 * The bulk endpoint returns the FULL refreshed tree, exactly as the real one does —
 * so a successful PATCH must resync the grid from the response alone.
 */
function mockBulkStatus(
  respond: () => Response | Promise<Response> = () =>
    HttpResponse.json(treeResponse()),
) {
  server.use(
    http.patch("*/api/admin/categories/status", async ({ request }) => {
      bulkBodies.push(await request.json());
      return respond();
    }),
  );
}

const bulkDict = dict.categories.tree.bulk;

const checkboxOf = (id: string): HTMLElement =>
  within(rowEl(id)).getByRole("checkbox", {
    name: bulkDict.selectRow(NAMES[id]),
  });

describe("AdminCategoryTree — multi-select + bulk status (TASK-293)", () => {
  beforeEach(() => {
    bulkBodies.length = 0;
  });

  it("declares itself multi-selectable and marks every row's selection state", async () => {
    mockReorder();
    await renderTree();

    expect(screen.getByRole("treegrid")).toHaveAttribute(
      "aria-multiselectable",
      "true",
    );
    expect(rowEl(A)).toHaveAttribute("aria-selected", "false");

    await userEvent.click(checkboxOf(A));

    expect(rowEl(A)).toHaveAttribute("aria-selected", "true");
    expect(polite()).toBe(bulkDict.announce.selected("Аксесуари", 1));
    assertAriaInvariants();
  });

  // The key-collision regression: bare `Space` is "pick the row up" and MUST stay
  // that way — selection lives on `Ctrl+Space`.
  it("selects on Ctrl+Space, and leaves bare Space as pick-up", async () => {
    mockReorder();
    await renderTree();

    rowEl(B).focus();
    await userEvent.keyboard("{Control>} {/Control}");

    expect(rowEl(B)).toHaveAttribute("aria-selected", "true");
    expect(rowEl(B)).toHaveAttribute("data-grabbed", "false");

    await userEvent.keyboard(" ");
    expect(rowEl(B)).toHaveAttribute("data-grabbed", "true");
    expect(polite()).toContain(
      dict.reorderTree.announce.grabbedRoot("Кабелі", 2, 3),
    );
  });

  it("Shift+ArrowDown selects a contiguous range and moves focus with it", async () => {
    mockReorder();
    await renderTree();

    // Visible: A, A1, A2, B, C (A1A is under a collapsed A1).
    rowEl(A).focus();
    await userEvent.keyboard("{Shift>}{ArrowDown}{ArrowDown}{/Shift}");

    expect(rowEl(A)).toHaveAttribute("aria-selected", "true");
    expect(rowEl(A1)).toHaveAttribute("aria-selected", "true");
    expect(rowEl(A2)).toHaveAttribute("aria-selected", "true");
    expect(rowEl(B)).toHaveAttribute("aria-selected", "false");
    expect(rowEl(A2)).toHaveFocus();
    assertAriaInvariants();
  });

  it("select-all is indeterminate on a partial selection and clears when already full", async () => {
    mockReorder();
    await renderTree();

    const selectAll = screen.getByRole("checkbox", {
      name: bulkDict.selectAll,
    });
    expect(selectAll).toHaveAttribute("data-state", "unchecked");

    await userEvent.click(checkboxOf(A));
    expect(selectAll).toHaveAttribute("data-state", "indeterminate");

    await userEvent.click(selectAll);
    expect(selectAll).toHaveAttribute("data-state", "checked");
    expect(rowEl(C)).toHaveAttribute("aria-selected", "true");

    await userEvent.click(selectAll);
    expect(rowEl(A)).toHaveAttribute("aria-selected", "false");
    expect(rowEl(C)).toHaveAttribute("aria-selected", "false");
  });

  it("sends ONE PATCH with every selected id and clears the selection on success", async () => {
    mockReorder();
    mockBulkStatus();
    const confirmSpy = jest.spyOn(window, "confirm");
    await renderTree();

    await userEvent.click(checkboxOf(A));
    await userEvent.click(checkboxOf(B));

    await userEvent.click(
      screen.getByRole("button", { name: bulkDict.deactivate(2) }),
    );
    // TASK-812: an AlertDialog, not `window.confirm`.
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: bulkDict.deactivate(2),
      }),
    );
    expect(confirmSpy).not.toHaveBeenCalled();

    await waitFor(() => expect(bulkBodies).toHaveLength(1));
    expect(bulkBodies[0]).toEqual({ ids: [A, B], isActive: false });

    await waitFor(() =>
      expect(rowEl(A)).toHaveAttribute("aria-selected", "false"),
    );
    expect(
      screen.queryByRole("button", { name: bulkDict.deactivate(2) }),
    ).not.toBeInTheDocument();

    confirmSpy.mockRestore();
  });

  it("TASK-2539: a bulk hide offers «Скасувати» in a toast and in «⋯», and the undo re-shows them", async () => {
    mockReorder();
    mockBulkStatus();
    undoToast.mockClear();
    await renderTree();

    const undoItem = async () => {
      await userEvent.click(
        screen.getByRole("button", { name: dict.common.registry.bulkMoreAria }),
      );
      return screen.findByRole("menuitem", {
        name: dict.common.registry.undoLabel,
      });
    };
    // Inert before any bulk action.
    expect(await undoItem()).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");

    await userEvent.click(checkboxOf(A));
    await userEvent.click(checkboxOf(B));
    await userEvent.click(
      screen.getByRole("button", { name: bulkDict.deactivate(2) }),
    );
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: bulkDict.deactivate(2),
      }),
    );

    await waitFor(() => expect(undoToast).toHaveBeenCalledTimes(1));
    expect(undoToast.mock.calls[0][0]).toBe(
      bulkDict.toastHidden(countLabel(2, dict.categories.tree.bulkItemForms)),
    );

    await userEvent.click(await undoItem());
    await waitFor(() => expect(bulkBodies).toHaveLength(2));
    expect(bulkBodies[1]).toEqual({ ids: [A, B], isActive: true });
  });

  it("cancelling the blast-radius confirmation fires ZERO mutations", async () => {
    mockReorder();
    mockBulkStatus();
    const confirmSpy = jest.spyOn(window, "confirm");
    await renderTree();

    await userEvent.click(checkboxOf(A));
    await userEvent.click(
      screen.getByRole("button", { name: bulkDict.deactivate(1) }),
    );

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(bulkDict.deactivateConfirm(1));
    await userEvent.click(
      within(dialog).getByRole("button", { name: dict.common.cancel }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(bulkBodies).toHaveLength(0);
    // The selection survives a cancel — the operator did not lose their work.
    expect(rowEl(A)).toHaveAttribute("aria-selected", "true");

    confirmSpy.mockRestore();
  });

  it("activating asks for no confirmation (nothing is hidden by it)", async () => {
    mockReorder();
    mockBulkStatus();
    const confirmSpy = jest.spyOn(window, "confirm");
    await renderTree();

    await userEvent.click(checkboxOf(A));
    await userEvent.click(
      screen.getByRole("button", { name: bulkDict.activate(1) }),
    );

    await waitFor(() => expect(bulkBodies).toHaveLength(1));
    expect(bulkBodies[0]).toEqual({ ids: [A], isActive: true });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(confirmSpy).not.toHaveBeenCalled();

    confirmSpy.mockRestore();
  });

  it("announces a failed bulk write assertively and keeps the selection", async () => {
    mockReorder();
    mockBulkStatus(() =>
      HttpResponse.json({ message: "boom" }, { status: 500 }),
    );
    const confirmSpy = jest.spyOn(window, "confirm");
    await renderTree();

    await userEvent.click(checkboxOf(A));
    await userEvent.click(
      screen.getByRole("button", { name: bulkDict.deactivate(1) }),
    );
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: bulkDict.deactivate(1),
      }),
    );

    await waitFor(() => expect(assertive()).toBe(bulkDict.announce.failed));
    expect(rowEl(A)).toHaveAttribute("aria-selected", "true");

    confirmSpy.mockRestore();
  });
});

/* ───────────── counts and inherited visibility (TASK-408) ───────────── */

/**
 * Two numbers the treegrid used to state wrongly, both found on the live run:
 *
 * - «Товари» showed the DIRECT product count, while the storefront page for the
 *   same category lists its whole subtree (TASK-236) — a parent read 0 next to a
 *   page listing 19;
 * - an ACTIVE category under a DEACTIVATED ancestor showed «Активна» and had no
 *   storefront page, because a deactivated parent hides its entire branch. The
 *   status column can only speak about its own row, so the tree has to say the
 *   rest.
 */
describe("AdminCategoryTree — product counts and inherited visibility (TASK-408)", () => {
  const mockTree = (roots: Node[]): void => {
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json(treeResponse(roots)),
      ),
    );
  };

  it("leads with the subtree total and spells the direct count out beside it", async () => {
    // Аксесуари files nothing itself; everything sits in Чохли underneath it.
    mockTree([
      node(A, null, 1, [node(A1, A, 2, [], { productCount: 19 })], {
        productCount: 0,
        subtreeProductCount: 19,
      }),
    ]);
    await renderTree();

    const parentCell = within(rowEl(A)).getAllByRole("gridcell")[3];
    // КТ1: «19 · прямо 0» — the total leads, the direct count trails it.
    expect(parentCell).toHaveTextContent(
      `19 · ${dict.categories.productsDirect(0)}`,
    );
  });

  it("a parent says «прямо M» even when every product sits on it directly", async () => {
    mockTree([
      node(A, null, 1, [node(A1, A, 2)], {
        productCount: 4,
        subtreeProductCount: 4,
      }),
    ]);
    await renderTree();

    const cell = within(rowEl(A)).getAllByRole("gridcell")[3];
    expect(cell).toHaveTextContent(`4 · ${dict.categories.productsDirect(4)}`);
  });

  it("shows no direct count on a leaf — it would only echo the total", async () => {
    mockTree([node(A, null, 1, [], { productCount: 7 })]);
    await renderTree();

    const cell = within(rowEl(A)).getAllByRole("gridcell")[3];
    expect(cell).toHaveTextContent("7");
    expect(cell.textContent).not.toContain(dict.categories.productsDirect(7));
  });

  it("badges an ACTIVE child of a deactivated parent as hidden through it", async () => {
    mockTree([
      node(
        A,
        null,
        1,
        [node(A1, A, 2), node(A2, A, 2, [], { isActive: false })],
        { isActive: false },
      ),
      node(B, null, 1),
    ]);
    await renderTree();

    // Wave 198 (КТ1): the badge says what the SITE does — the child is not
    // shown — while its own toggle still offers to hide it (its flag is on)…
    const statusCell = within(rowEl(A1)).getAllByRole("gridcell")[4];
    expect(
      within(statusCell).getByText(dict.categories.tree.statusHidden),
    ).toBeInTheDocument();
    expect(
      within(statusCell).getByRole("button", {
        name: dict.statusToggle.categoryDeactivate,
      }),
    ).toBeInTheDocument();
    // …and «через батьківську» is what explains why it is hidden anyway.
    // TASK-1978: a tappable «ⓘ» described by the hint, not a `title`.
    const badge = within(statusCell).getByRole("button", {
      name: dict.categories.tree.hiddenByParent,
    });
    expect(badge).toHaveAccessibleDescription(
      dict.categories.tree.hiddenByParentHint(NAMES[A]),
    );

    // A row that is deactivated in its own right already says so — no second badge.
    expect(
      within(rowEl(A2)).queryByText(dict.categories.tree.hiddenByParent),
    ).not.toBeInTheDocument();
    // The deactivated ancestor itself is not hidden BY anyone.
    expect(
      within(rowEl(A)).queryByText(dict.categories.tree.hiddenByParent),
    ).not.toBeInTheDocument();
    // An unrelated active root is untouched.
    expect(
      within(rowEl(B)).queryByText(dict.categories.tree.hiddenByParent),
    ).not.toBeInTheDocument();
  });

  it("names the NEAREST deactivated ancestor, not the first one it walks past", async () => {
    // A (active) → A1 (deactivated) → A1A (active): the useful name is A1.
    mockTree([
      node(A, null, 1, [
        node(A1, A, 2, [node(A1A, A1, 3)], { isActive: false }),
      ]),
    ]);
    await renderTree();

    // Level 2 is collapsed by default (§3.11) — open Чохли to reach Силіконові.
    await userEvent.click(
      screen.getByRole("button", {
        name: dict.categories.tree.expandRow(NAMES[A1]),
      }),
    );

    const badge = await within(rowEl(A1A)).findByRole("button", {
      name: dict.categories.tree.hiddenByParent,
    });
    expect(badge).toHaveAccessibleDescription(
      dict.categories.tree.hiddenByParentHint(NAMES[A1]),
    );
  });
});

/* ───────────── wave 198: CategoriesProposal КТ1–КТ4 (TASK-1052) ───────────── */

describe("AdminCategoryTree — CategoriesProposal КТ1–КТ4 (wave 198)", () => {
  const tt = dict.categories.tree;

  it("КТ1: column headers, and the status speaks of the site — «Показується / Приховано»", async () => {
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json(
          treeResponse([
            node(A, null, 1, [node(A1, A, 2), node(A2, A, 2)]),
            node(B, null, 1, [], { isActive: false }),
            node(C, null, 1),
          ]),
        ),
      ),
    );
    await renderTree();

    const headers = screen
      .getAllByRole("columnheader")
      .map((h) => h.textContent ?? "");
    expect(headers.some((h) => h.startsWith(dict.categories.colName))).toBe(
      true,
    );
    expect(headers.some((h) => h.startsWith(dict.categories.colSlug))).toBe(
      true,
    );
    expect(headers.some((h) => h.startsWith("Товарів"))).toBe(true);
    expect(headers.some((h) => h.startsWith(dict.categories.colStatus))).toBe(
      true,
    );

    const statusOf = (id: string) =>
      within(rowEl(id)).getAllByRole("gridcell")[4];
    expect(within(statusOf(A)).getByText(tt.statusShown)).toBeInTheDocument();
    expect(within(statusOf(B)).getByText(tt.statusHidden)).toBeInTheDocument();
    // The toggles keep their verbs: hide a shown row, show a hidden one.
    expect(
      within(statusOf(A)).getByRole("button", {
        name: dict.statusToggle.categoryDeactivate,
      }),
    ).toBeInTheDocument();
    expect(
      within(statusOf(B)).getByRole("button", {
        name: dict.statusToggle.categoryActivate,
      }),
    ).toBeInTheDocument();
    // The old flag words are gone from the grid.
    expect(screen.queryByText(dict.common.active)).not.toBeInTheDocument();
  });

  it("КТ1: a root name is semibold, a child's is not", async () => {
    mockReorder();
    await renderTree();

    expect(within(rowEl(A)).getByText(NAMES[A])).toHaveClass("font-semibold");
    expect(within(rowEl(A1)).getByText(NAMES[A1])).not.toHaveClass(
      "font-semibold",
    );
  });

  it("КТ4: the name cell carries the 390 px sub-line «N тов. · status (через батьківську)»", async () => {
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json(
          treeResponse([
            node(A, null, 1, [node(A1, A, 2, [], { productCount: 8 })], {
              isActive: false,
              productCount: 0,
              subtreeProductCount: 8,
            }),
            node(B, null, 1, [], { productCount: 3 }),
          ]),
        ),
      ),
    );
    await renderTree();

    const nameCell = (id: string) =>
      within(rowEl(id)).getAllByRole("gridcell")[1];
    expect(nameCell(B)).toHaveTextContent(
      `${tt.mobileCount(3)} · ${tt.statusShown}`,
    );
    expect(nameCell(A1)).toHaveTextContent(
      `${tt.mobileCount(8)} · ${tt.statusHidden} (${tt.hiddenByParent})`,
    );
    // The desktop-only columns hide below md rather than scrolling sideways.
    const cells = within(rowEl(B)).getAllByRole("gridcell");
    expect(cells[2]).toHaveClass("hidden", "md:table-cell");
    expect(cells[3]).toHaveClass("hidden", "md:table-cell");
    expect(cells[4]).toHaveClass("hidden", "md:table-cell");
  });

  it("«Розгорнути все» opens every level; «Згорнути все» leaves only the roots", async () => {
    mockReorder();
    await renderTree();
    expect(visibleIds()).toEqual([A, A1, A2, B, C]);

    await userEvent.click(screen.getByRole("button", { name: tt.expandAll }));
    expect(visibleIds()).toEqual([A, A1, A1A, A2, B, C]);
    assertAriaInvariants();

    await userEvent.click(screen.getByRole("button", { name: tt.collapseAll }));
    expect(visibleIds()).toEqual([A, B, C]);
    assertAriaInvariants();
  });

  it("the refresh button re-reads the tree", async () => {
    let gets = 0;
    server.use(
      http.get("*/api/categories/admin/tree", () => {
        gets += 1;
        return HttpResponse.json(treeResponse());
      }),
    );
    await renderTree();
    const before = gets;

    await userEvent.click(
      screen.getByRole("button", { name: dict.common.table.refreshAria }),
    );
    await waitFor(() => expect(gets).toBe(before + 1));
  });

  it("the bulk bar is ALWAYS there: idle it teaches, active it carries the count and the actions", async () => {
    mockReorder();
    await renderTree();

    const bar = document.querySelector('[data-slot="registry-bulk-bar"]');
    expect(bar).toHaveAttribute("data-state", "idle");
    expect(bar).toHaveTextContent(tt.bulkIdleHint);
    expect(
      screen.queryByRole("button", { name: tt.bulk.activate(1) }),
    ).not.toBeInTheDocument();

    await userEvent.click(checkboxOf(A));

    expect(bar).toHaveAttribute("data-state", "active");
    expect(
      screen.getByRole("button", { name: "Показувати на сайті (1)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Приховати (1)" }),
    ).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: dict.common.table.clearSelection }),
    );
    expect(bar).toHaveAttribute("data-state", "idle");
    expect(rowEl(A)).toHaveAttribute("aria-selected", "false");
  });

  it("TASK-963: a committed move ends in a «Скасувати» toast that undoes it — and the persistent control stays", async () => {
    mockReorder();
    await renderTree();

    const persistent = screen.getByRole("button", { name: tt.undo });
    expect(persistent).toHaveAttribute("aria-disabled", "true");
    expect(persistent).not.toBeDisabled();

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), { key: " " });
    fireEvent.keyDown(rowEl(B), { key: "ArrowUp" });
    fireEvent.keyDown(rowEl(B), { key: "Enter" });

    await waitFor(() => expect(undoToast).toHaveBeenCalledTimes(1));
    const [message, options] = undoToast.mock.calls[0] as [
      string,
      { onUndo: () => void },
    ];
    expect(message).toBe(tt.movedToast.reordered("Кабелі", 1, 3));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: tt.undo })).toHaveAttribute(
        "aria-disabled",
        "false",
      ),
    );

    act(() => options.onUndo());

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual({
      groups: [{ parentId: null, orderedIds: [A, B, C] }],
    });
    // An undo is not itself a move: no second toast.
    expect(undoToast).toHaveBeenCalledTimes(1);
  });

  it("TASK-963: nesting a row says where it went — ««X» вкладено в «Y».»", async () => {
    mockReorder();
    await renderTree();

    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), { key: " " });
    fireEvent.keyDown(rowEl(B), { key: "ArrowRight" });
    fireEvent.keyDown(rowEl(B), { key: "Enter" });

    await waitFor(() => expect(undoToast).toHaveBeenCalledTimes(1));
    expect(undoToast.mock.calls[0][0]).toBe(
      tt.movedToast.nested("Кабелі", "Аксесуари"),
    );
  });

  it("every row action is still in «⋯» (nothing moved off the screen)", async () => {
    mockReorder();
    await renderTree();

    rowEl(A1).focus();
    fireEvent.keyDown(rowEl(A1), { key: "F10", shiftKey: true });
    await screen.findByRole("menuitem", { name: tt.moveUp });
    for (const name of [
      tt.moveUp,
      tt.moveDown,
      tt.outdent,
      tt.makeRoot,
      tt.moveTo,
      tt.edit,
      tt.deactivate,
    ]) {
      expect(screen.getByRole("menuitem", { name })).toBeInTheDocument();
    }
    // Indent names its target when there is one.
    expect(
      screen.getByRole("menuitem", { name: /Зробити підкатегорією/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: tt.edit })).toHaveAttribute(
      "href",
      `/categories/${A1}/edit`,
    );
  });
});

/* ──────────────── «Видалити…» in «⋯» (TASK-655, ДН-2.1) ──────────────── */

describe("AdminCategoryTree — delete (TASK-655)", () => {
  const dd = dict.categories.delete;

  function stubDetail() {
    server.use(
      http.get("*/api/admin/categories/:id", ({ params }) =>
        HttpResponse.json({
          data: {
            id: params.id,
            name: NAMES[params.id as string],
            slug: "slug",
            description: null,
            image: null,
            parentId: null,
            isActive: true,
            sortOrder: 0,
            metaTitle: null,
            metaDescription: null,
            createdAt: "2026-10-01T00:00:00.000Z",
            updatedAt: "2026-10-01T00:00:00.000Z",
            deletionImpact: {
              subcategoryCount: 1,
              productCount: 4,
              carouselCount: 0,
              carousels: [],
              deletedProductCount: 0,
            },
          },
        }),
      ),
    );
  }

  async function openMenu(id: string) {
    rowEl(id).focus();
    fireEvent.keyDown(rowEl(id), { key: "F10", shiftKey: true });
    // «Відкрити» / «Редагувати» is in every menu, writer or not.
    await screen.findByRole("menuitem", {
      name: new RegExp(
        `^(${dict.categories.tree.edit}|${dict.categories.readOnly.open})$`,
      ),
    });
  }

  it("has no «Видалити…» without categories:delete", async () => {
    mockReorder();
    await renderTree({ permissions: ["categories:write"] });
    await openMenu(A1);

    expect(
      screen.queryByRole("menuitem", { name: dd.action }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("puts «Видалити…» LAST in «⋯» and opens the delete dialog for that row", async () => {
    mockReorder();
    stubDetail();
    await renderTree({ permissions: ["categories:delete"] });
    await openMenu(A1);

    const items = screen.getAllByRole("menuitem");
    const last = items[items.length - 1];
    expect(last).toHaveAccessibleName(dd.action);
    expect(last).toHaveAttribute("data-variant", "destructive");

    fireEvent.click(last);
    const alert = await screen.findByRole("alertdialog");
    expect(
      within(alert).getByRole("heading", { name: dd.title("Чохли") }),
    ).toBeInTheDocument();
  });

  it("tints the branch the open dialog would remove — and only it (ДН-2.2)", async () => {
    mockReorder();
    stubDetail();
    await renderTree({ permissions: ["categories:delete"] });
    expect(document.querySelector("[data-doomed]")).toBeNull();

    // Deleting the ROOT «Аксесуари»: its visible children are tinted too.
    await openMenu(A);
    fireEvent.click(screen.getByRole("menuitem", { name: dd.action }));
    await screen.findByRole("alertdialog");
    for (const id of [A, A1, A2]) {
      expect(rowEl(id)).toHaveAttribute("data-doomed", "true");
    }
    for (const id of [B, C]) {
      expect(rowEl(id)).not.toHaveAttribute("data-doomed");
    }
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: dict.common.cancel,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );

    await openMenu(A1);
    fireEvent.click(screen.getByRole("menuitem", { name: dd.action }));
    await screen.findByRole("alertdialog");

    // Чохли (its collapsed Силіконові is not drawn at all); not the parent,
    // not the sibling.
    expect(rowEl(A1)).toHaveAttribute("data-doomed", "true");
    expect(rowEl(A1)).toHaveClass("bg-destructive/6");
    for (const id of [A, A2, B, C]) {
      expect(rowEl(id)).not.toHaveAttribute("data-doomed");
    }

    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: dict.common.cancel,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(document.querySelector("[data-doomed]")).toBeNull();
  });
});

/* ─────────── categories:delete without categories:write (TASK-1781) ─────────── */

describe("AdminCategoryTree — delete-only manager (TASK-1781)", () => {
  const ro = dict.categories.readOnly;
  const tt = dict.categories.tree;
  const DELETE_ONLY = { permissions: ["categories:delete"] };

  it("reads the tree with no write control — no selection, grip, toggle or undo", async () => {
    mockReorder();
    await renderTree(DELETE_ONLY);

    expect(screen.getByText(ro.treeNotice)).toBeInTheDocument();
    const grid = screen.getByRole("treegrid");
    expect(grid).not.toHaveAttribute("aria-multiselectable");
    expect(within(grid).queryAllByRole("checkbox")).toHaveLength(0);
    expect(
      screen.queryByRole("button", {
        name: dict.reorderTree.handleLabel("Чохли"),
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: dict.statusToggle.categoryDeactivate,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: tt.undo }),
    ).not.toBeInTheDocument();
    // The status is still said — as a plain badge.
    expect(
      within(rowEl(A1)).getAllByText(tt.statusShown).length,
    ).toBeGreaterThan(0);
    for (const row of dataRows()) {
      expect(row).not.toHaveAttribute("aria-selected");
    }
  });

  it("Space does not pick a row up and Ctrl+Space does not select it", async () => {
    mockReorder();
    await renderTree(DELETE_ONLY);

    rowEl(A1).focus();
    fireEvent.keyDown(rowEl(A1), { key: " " });
    expect(rowEl(A1)).toHaveAttribute("data-grabbed", "false");
    fireEvent.keyDown(rowEl(A1), { key: " ", ctrlKey: true });
    fireEvent.keyDown(rowEl(A1), {
      key: "ArrowDown",
      altKey: true,
      shiftKey: true,
    });
    expect(rowEl(A1)).not.toHaveAttribute("aria-selected");
    expect(bodies).toHaveLength(0);
  });

  it("«⋯» offers only «Відкрити» and «Видалити…»", async () => {
    mockReorder();
    await renderTree(DELETE_ONLY);

    rowEl(A1).focus();
    fireEvent.keyDown(rowEl(A1), { key: "F10", shiftKey: true });
    await screen.findByRole("menuitem", { name: ro.open });
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([ro.open, dict.categories.delete.action]);
    expect(screen.getByRole("menuitem", { name: ro.open })).toHaveAttribute(
      "href",
      `/categories/${A1}/edit`,
    );
  });

  it("a writer gets no read-only notice", async () => {
    mockReorder();
    await renderTree();
    expect(screen.queryByText(ro.treeNotice)).not.toBeInTheDocument();
    expect(
      within(screen.getByRole("treegrid")).getAllByRole("checkbox").length,
    ).toBeGreaterThan(0);
  });
});

/* ───────────── grants still loading (ревʼю хвостів 185 U) ───────────── */

describe("AdminCategoryTree — while the grants load", () => {
  /** The real provider answers `can()` false until the grants arrive. */
  const LOADING = { permissions: [], arePermissionsLoading: true };

  it("holds the skeleton until the grants are known, then draws the writer's grid", async () => {
    let served = false;
    server.use(
      http.get("*/api/categories/admin/tree", () => {
        served = true;
        return HttpResponse.json(treeResponse());
      }),
    );

    const { rerender } = renderWithProviders(
      <WithAuth {...LOADING}>
        <AdminCategoryTree />
      </WithAuth>,
    );
    await waitFor(() => expect(served).toBe(true));
    // Let the tree response settle: the data is in, only the grants are not.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    // No grid without its selection column and grips, and no read-only
    // notice that the grants would then take back.
    expect(screen.queryByRole("treegrid")).not.toBeInTheDocument();
    expect(dataRows()).toHaveLength(0);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(
      screen.queryByText(dict.categories.readOnly.treeNotice),
    ).not.toBeInTheDocument();
    // The skeleton keeps the grid's columns, selection included.
    expect(
      screen.getByText(dict.categories.tree.bulk.colSelect),
    ).toBeInTheDocument();

    rerender(
      <WithAuth {...WRITER}>
        <AdminCategoryTree />
      </WithAuth>,
    );

    const grid = await screen.findByRole("treegrid");
    expect(grid).toHaveAttribute("aria-multiselectable", "true");
    expect(within(grid).getAllByRole("checkbox").length).toBeGreaterThan(0);
  });
});

describe("AdminCategoryTree — category icons (TASK-1956)", () => {
  const ic = dict.categoryForm.icon;
  const mockTree = (roots: Node[]): void => {
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json(treeResponse(roots)),
      ),
    );
  };
  const iconBox = (id: string) =>
    rowEl(id).querySelector<HTMLElement>("[data-icon-box]");

  // A has an icon; A1 (a subcategory) has one of its own; A2 has none; the
  // roots B and C have none — C with a key the sprite no longer has.
  const ROOTS = (): Node[] => [
    node(A, null, 1, [node(A1, A, 2, [], { icon: "cases" }), node(A2, A, 2)], {
      icon: "headphones",
    }),
    node(B, null, 1),
    node(C, null, 1, [], { icon: "rocket" }),
  ];

  it("draws the icon box on roots and on subcategories that have an icon", async () => {
    mockTree(ROOTS());
    await renderTree();

    expect(iconBox(A)).toHaveAttribute("data-icon-box", "set");
    expect(iconBox(A)?.querySelector("use")).toHaveAttribute(
      "href",
      "/icons/categories.svg#cat-headphones",
    );
    expect(iconBox(A1)).toHaveAttribute("data-icon-box", "set");
    // A subcategory without an icon: no box, no badge — it is optional there.
    expect(iconBox(A2)).toBeNull();
    expect(within(rowEl(A2)).queryByText(ic.none)).not.toBeInTheDocument();
    expect(within(rowEl(A)).queryByText(ic.none)).not.toBeInTheDocument();
  });

  it("marks icon-less roots with a dashed folder box and the soft «Без іконки» badge", async () => {
    mockTree(ROOTS());
    await renderTree();

    for (const id of [B, C]) {
      expect(iconBox(id)).toHaveAttribute("data-icon-box", "missing");
      expect(iconBox(id)).toHaveClass("border-dashed");
      expect(iconBox(id)?.querySelector("use")).toHaveAttribute(
        "href",
        "/icons/categories.svg#cat-folder",
      );
      expect(within(rowEl(id)).getByText(ic.none)).toBeInTheDocument();
    }
  });

  it("counts the icon-less roots in a banner for an editor only", async () => {
    mockTree(ROOTS());
    const { unmount } = await renderTree();
    expect(screen.getByText(ic.missingRoots(2))).toBeInTheDocument();
    expect(screen.getByText(ic.missingRootsBody)).toBeInTheDocument();
    unmount();

    mockTree(ROOTS());
    await renderTree({ permissions: ["categories:delete"] });
    expect(screen.queryByText(ic.missingRoots(2))).not.toBeInTheDocument();
  });

  it("shows no banner when every root has an icon", async () => {
    mockTree([
      node(A, null, 1, [], { icon: "cases" }),
      node(B, null, 1, [], { icon: "cables" }),
    ]);
    await renderTree();
    expect(screen.queryByText(ic.missingRootsBody)).not.toBeInTheDocument();
  });
});

/* ───── background re-reads only when no move is in progress (TASK-2690) ───── */

describe("AdminCategoryTree — background re-reads (TASK-2690)", () => {
  const tt = dict.categories.tree;

  /** The app mounts `useRefetchOnReturn` once, in its providers. */
  function RefetchOnReturn() {
    useRefetchOnReturn();
    return null;
  }

  async function renderTreeWithReturn() {
    renderWithProviders(
      <>
        <RefetchOnReturn />
        <AdminCategoryTree />
      </>,
      { auth: WRITER },
    );
    await screen.findByRole("treegrid");
    await waitFor(() => expect(dataRows().length).toBeGreaterThan(0));
  }

  /** Away from the tab long enough, then back (the TASK-2540 rule). */
  function returnToTab() {
    let visibility: DocumentVisibilityState = "visible";
    const visibilitySpy = jest
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility);
    const start = Date.now();
    const nowSpy = jest.spyOn(Date, "now").mockReturnValue(start);
    act(() => {
      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    nowSpy.mockReturnValue(start + RETURN_REFETCH_AFTER_MS);
    act(() => {
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    nowSpy.mockRestore();
    visibilitySpy.mockRestore();
  }

  /** The window loses focus and gets it back. */
  function refocusWindow() {
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    focusManager.setFocused(undefined);
  }

  /** Give any refetch the triggers above started time to reach the handler. */
  const settle = () =>
    act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

  it("re-reads the tree on a return to the tab when nothing is moving", async () => {
    mockReorder();
    await renderTreeWithReturn();
    const before = treeReads;

    returnToTab();

    await waitFor(() => expect(treeReads).toBe(before + 1));
  });

  it("re-reads the tree on window focus when nothing is moving", async () => {
    mockReorder();
    await renderTreeWithReturn();
    const before = treeReads;

    refocusWindow();

    await waitFor(() => expect(treeReads).toBe(before + 1));
  });

  it("does not re-read while a row is held in keyboard move mode", async () => {
    mockReorder();
    await renderTreeWithReturn();
    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), { key: " " });
    fireEvent.keyDown(rowEl(B), { key: "ArrowUp" });
    const before = treeReads;

    returnToTab();
    refocusWindow();
    await settle();

    expect(treeReads).toBe(before);
    expect(rowEl(B)).toHaveAttribute("data-grabbed", "true");
    expect(visibleIds()).toEqual([B, A, A1, A2, C]);
  });

  it("does not re-read while a reorder PATCH is in flight", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockReorder(async () => {
      await gate;
      return HttpResponse.json(treeResponse());
    });
    await renderTreeWithReturn();
    rowEl(B).focus();
    fireEvent.keyDown(rowEl(B), {
      key: "ArrowUp",
      altKey: true,
      shiftKey: true,
    });
    await waitFor(() =>
      expect(screen.getByRole("treegrid")).toHaveAttribute("aria-busy", "true"),
    );
    const before = treeReads;

    returnToTab();
    refocusWindow();
    await settle();

    expect(treeReads).toBe(before);

    release();
    await waitFor(() =>
      expect(screen.getByRole("treegrid")).toHaveAttribute(
        "aria-busy",
        "false",
      ),
    );
  });

  it("does not re-read while «Перемістити в…» is open", async () => {
    mockReorder();
    await renderTreeWithReturn();
    rowEl(A1).focus();
    fireEvent.keyDown(rowEl(A1), { key: "F10", shiftKey: true });
    fireEvent.click(await screen.findByRole("menuitem", { name: tt.moveTo }));
    await screen.findByRole("dialog");
    const before = treeReads;

    returnToTab();
    refocusWindow();
    await settle();

    expect(treeReads).toBe(before);
  });

  /** The primitive's dnd-kit handlers, as the grid rendered them. */
  const dnd = () => {
    const current = mockDndProps.current;
    if (!current) throw new Error("DndContext was not rendered");
    return current;
  };

  it("does not re-read while a row is held in a pointer drag", async () => {
    mockReorder();
    await renderTreeWithReturn();
    act(() => dnd().onDragStart?.({ active: { id: B } }));
    const before = treeReads;

    returnToTab();
    refocusWindow();
    await settle();

    expect(treeReads).toBe(before);
    act(() => dnd().onDragCancel?.({ active: { id: B } }));
  });

  it("makes the re-read skipped during a pointer drag once the drag ends — exactly once", async () => {
    mockReorder();
    await renderTreeWithReturn();
    act(() => dnd().onDragStart?.({ active: { id: B } }));
    const before = treeReads;
    returnToTab();
    refocusWindow();
    await settle();
    expect(treeReads).toBe(before);

    // Released over nothing: no move, no PATCH — only the caught-up re-read.
    act(() => dnd().onDragEnd?.({ active: { id: B }, over: null }));

    await waitFor(() => expect(treeReads).toBe(before + 1));
    await settle();
    expect(treeReads).toBe(before + 1);
    expect(bodies).toEqual([]);
  });

  it("makes the re-read skipped while «Перемістити в…» was open once it is cancelled", async () => {
    mockReorder();
    await renderTreeWithReturn();
    rowEl(A1).focus();
    fireEvent.keyDown(rowEl(A1), { key: "F10", shiftKey: true });
    fireEvent.click(await screen.findByRole("menuitem", { name: tt.moveTo }));
    const dialog = await screen.findByRole("dialog");
    const before = treeReads;
    returnToTab();
    await settle();
    expect(treeReads).toBe(before);

    fireEvent.click(
      within(dialog).getByRole("button", { name: tt.moveDialog.cancel }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    await waitFor(() => expect(treeReads).toBe(before + 1));
    await settle();
    expect(treeReads).toBe(before + 1);
  });

  it("a drag with nothing skipped re-reads nothing when it ends", async () => {
    mockReorder();
    await renderTreeWithReturn();
    const before = treeReads;
    act(() => dnd().onDragStart?.({ active: { id: B } }));
    act(() => dnd().onDragEnd?.({ active: { id: B }, over: null }));
    await settle();

    expect(treeReads).toBe(before);
  });
});
