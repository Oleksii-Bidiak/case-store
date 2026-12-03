import { useState } from "react";
import { QueryClient } from "@tanstack/react-query";
import { http, HttpResponse, delay } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
  type RenderWithProvidersOptions,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { toast } from "@/shared/ui/toast";
import {
  getAdminCategoryControllerFindAllWithProductCountQueryKey,
  getAdminCategoryControllerFindByIdQueryKey,
  getCategoryControllerGetAdminTreeQueryKey,
  getCategoryControllerGetCategoryTreeQueryKey,
} from "@/entities/category";
import {
  getProductControllerAdminFindAllQueryKey,
  getProductControllerFindByIdQueryKey,
} from "@/entities/product";
import {
  getAdminCarouselControllerFindAllQueryKey,
  getAdminCarouselControllerFindByIdQueryKey,
} from "@/entities/carousel";
import { WithAuth } from "@/entities/session/model/auth-context.fixture";
import { CategoryDeleteDialog } from "./category-delete-dialog";

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn() }),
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
const successToast = toast.success as jest.Mock;

const d = dict.categories.delete;

/* ─────────────────────────────── fixtures ──────────────────────────────── */

const HEAD = "11111111-1111-4111-8111-111111111111"; // Навушники (deleted)
const TWS = "12121212-1212-4121-8121-121212121212"; //   TWS
const WIRED = "13131313-1313-4131-8131-131313131313"; //   Дротові
const ACC = "21212121-2121-4212-8212-212121212121"; // Аксесуари
const AUDIO = "22222222-2222-4222-8222-222222222222"; //   Аудіоаксесуари
const PIXEL = "33333333-3333-4333-8333-333333333333"; // Чохли для Pixel (empty)

function node(
  id: string,
  name: string,
  slug: string,
  parentId: string | null,
  depth: number,
  children: unknown[] = [],
) {
  return {
    id,
    name,
    slug,
    description: null,
    image: null,
    isActive: true,
    sortOrder: 0,
    metaTitle: null,
    metaDescription: null,
    updatedAt: "2026-10-01T00:00:00.000Z",
    parentId,
    productCount: 0,
    subtreeProductCount: 0,
    depth,
    children,
  };
}

const TREE = [
  node(HEAD, "Навушники", "headphones", null, 1, [
    node(TWS, "Бездротові вкладиші (TWS)", "tws", HEAD, 2),
    node(WIRED, "Дротові", "wired", HEAD, 2),
  ]),
  node(ACC, "Аксесуари", "accessories", null, 1, [
    node(AUDIO, "Аудіоаксесуари", "audio-accessories", ACC, 2),
  ]),
  node(PIXEL, "Чохли для Pixel", "pixel-cases", null, 1),
];

interface Impact {
  subcategoryCount: number;
  productCount: number;
  carouselCount: number;
  carousels: { id: string; name: string }[];
  deletedProductCount: number;
  /** `deletionImpact.branchVersion` (TASK-2551); `BRANCH_VERSION` unless set. */
  branchVersion?: string;
}

/** The branch fingerprint every preview carries unless a test says otherwise. */
const BRANCH_VERSION = "a".repeat(64);

const HEAD_IMPACT: Impact = {
  subcategoryCount: 2,
  productCount: 15,
  carouselCount: 1,
  carousels: [{ id: "c-1", name: "Навушники тижня" }],
  deletedProductCount: 0,
};
const EMPTY_IMPACT: Impact = {
  subcategoryCount: 0,
  productCount: 0,
  carouselCount: 0,
  carousels: [],
  deletedProductCount: 0,
};

const NAMES: Record<string, [string, string]> = {
  [HEAD]: ["Навушники", "headphones"],
  [PIXEL]: ["Чохли для Pixel", "pixel-cases"],
  [AUDIO]: ["Аудіоаксесуари", "audio-accessories"],
};

function detail(id: string, impact: Impact) {
  const [name, slug] = NAMES[id];
  return {
    data: {
      id,
      name,
      slug,
      description: null,
      image: null,
      parentId: null,
      isActive: true,
      sortOrder: 0,
      metaTitle: null,
      metaDescription: null,
      keywords: [],
      ogImage: null,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
      deletionImpact: impact && { branchVersion: BRANCH_VERSION, ...impact },
    },
  };
}

/** The id the server gives a category created by `moveToNew`. */
const CREATED = "44444444-4444-4444-8444-444444444444";

interface DeleteResult {
  targetId: string | null;
  movedProducts: number;
  /** Of `movedProducts`, the non-soft-deleted ones (review of 185 U). */
  movedLiveProducts: number;
  switchedCarousels: number;
}

/**
 * The 200 answer of a delete (TASK-1775): what the server DID. Unless a test
 * says otherwise, every moved product was a live one.
 */
function deleted(result: Partial<DeleteResult> = {}) {
  return HttpResponse.json({
    data: {
      targetId: null,
      movedProducts: 0,
      switchedCarousels: 0,
      ...result,
      movedLiveProducts: result.movedLiveProducts ?? result.movedProducts ?? 0,
    },
  });
}

interface DeleteBody {
  moveToId?: string;
  moveToNew?: { name: string; parentId?: string };
}

/** Every DELETE body the dialog sent, in order. */
let bodies: unknown[] = [];
/** How many times the tree and the preview were read. */
let treeGets = 0;
let detailGets = 0;

function stub({
  impacts = { [HEAD]: HEAD_IMPACT, [PIXEL]: EMPTY_IMPACT },
  respond,
}: {
  impacts?: Record<string, Impact>;
  respond?: (body: DeleteBody) => Response | Promise<Response>;
} = {}) {
  server.use(
    http.get("*/api/categories/admin/tree", () => {
      treeGets += 1;
      return HttpResponse.json({ data: TREE });
    }),
    http.get("*/api/admin/categories/:id", ({ params }) => {
      detailGets += 1;
      return HttpResponse.json(
        detail(params.id as string, impacts[params.id as string]),
      );
    }),
    http.delete("*/api/admin/categories/:id", async ({ request, params }) => {
      const body = (await request.json()) as DeleteBody;
      bodies.push(body);
      if (respond) return respond(body);
      // By default the server moves exactly what its preview counted.
      const impact = impacts[params.id as string];
      const targetId = body.moveToId ?? (body.moveToNew ? CREATED : null);
      return deleted({
        targetId,
        movedProducts: targetId
          ? impact.productCount + impact.deletedProductCount
          : 0,
        movedLiveProducts: targetId ? impact.productCount : 0,
        switchedCarousels: targetId ? impact.carouselCount : 0,
      });
    }),
  );
}

const ADMIN = { isOwner: true } as const;
const DELETE_ONLY = { permissions: ["categories:delete"] };

function renderDialog(
  categoryId: string | null = HEAD,
  auth: RenderWithProvidersOptions["auth"] = ADMIN,
  queryClient?: QueryClient,
) {
  const onOpenChange = jest.fn();
  const onDeleted = jest.fn();
  const result = renderWithProviders(
    <CategoryDeleteDialog
      categoryId={categoryId}
      onOpenChange={onOpenChange}
      onDeleted={onDeleted}
    />,
    { auth, queryClient },
  );
  return { ...result, onOpenChange, onDeleted };
}

const dialog = () => screen.getByRole("alertdialog");
const targetBox = () => screen.getByRole("combobox", { name: d.targetLabel });

/** Wait until the server's numbers are in and the form is on screen. */
async function ready() {
  await screen.findByRole("button", { name: /^Видалити/ });
}

async function pickTarget(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(targetBox());
  await user.click(
    await screen.findByRole("option", { name: optionName(name) }),
  );
}

/** A target option is named by its label, then its «N тов.» figure. */
function optionName(name: string) {
  return new RegExp(`^${name}\\s*\\d+ тов\\.$`);
}

/** The picked target as the field shows it — the whole path (ДН-2.4). */
const AUDIO_PATH = "Аксесуари › Аудіоаксесуари";

beforeEach(() => {
  bodies = [];
  treeGets = 0;
  detailGets = 0;
  mockPush.mockClear();
  successToast.mockClear();
});

/* ──────────────────────────────── the suite ────────────────────────────── */

describe("CategoryDeleteDialog — gate (TASK-655)", () => {
  it("renders nothing without categories:delete", () => {
    stub();
    renderDialog(HEAD, { permissions: ["categories:write"] });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("renders nothing while the permissions are still loading, then appears", async () => {
    stub();
    const { rerender } = renderDialog(HEAD, {
      arePermissionsLoading: true,
      permissions: [],
    });
    // `can()` answers false until the answer arrives — no flash of a dialog
    // that a 403 would then take away.
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(bodies).toEqual([]);

    rerender(
      <WithAuth permissions={["categories:delete"]}>
        <CategoryDeleteDialog
          categoryId={HEAD}
          onOpenChange={jest.fn()}
          onDeleted={jest.fn()}
        />
      </WithAuth>,
    );
    await ready();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("is an alertdialog asking about the category by name", async () => {
    stub();
    renderDialog(HEAD, DELETE_ONLY);
    await ready();
    expect(
      within(dialog()).getByRole("heading", { name: d.title("Навушники") }),
    ).toBeInTheDocument();
    expect(within(dialog()).getByText(d.lead)).toBeInTheDocument();
  });

  it("keeps the first focus on «Скасувати» while the numbers arrive", async () => {
    stub();
    renderDialog();
    const cancel = await screen.findByRole("button", {
      name: dict.common.cancel,
    });
    await waitFor(() => expect(cancel).toHaveFocus());
    await ready();
    // The same node — not unmounted from under the focus by the form.
    expect(screen.getByRole("button", { name: dict.common.cancel })).toBe(
      cancel,
    );
    expect(cancel).toHaveFocus();
  });
});

describe("CategoryDeleteDialog — the server's numbers, never guessed", () => {
  it("shows a loading state — no counts, no confirm — until deletionImpact arrives", async () => {
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json({ data: TREE }),
      ),
      http.get("*/api/admin/categories/:id", async () => {
        await delay("infinite");
        return HttpResponse.json({});
      }),
    );
    renderDialog();

    expect(await screen.findByText(d.loading)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Видалити/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/0 товарів/)).not.toBeInTheDocument();
    expect(within(dialog()).getByText(d.leadUnknown)).toBeInTheDocument();
  });

  it("shows an error with a retry — and still no counts — when the preview fails", async () => {
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json({ data: TREE }),
      ),
      http.get("*/api/admin/categories/:id", () =>
        HttpResponse.json({ message: "boom" }, { status: 500 }),
      ),
    );
    renderDialog();

    expect(await screen.findByText(d.loadError)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: d.retry })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Видалити/ }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(d.consequences)).not.toBeInTheDocument();
  });

  it("before a target is picked, states only the loss (ДН-2.2)", async () => {
    stub();
    renderDialog();
    await ready();

    expect(screen.getByText(d.goneCount(3))).toBeInTheDocument(); // «3 категорії»
    expect(
      screen.getByText(d.goneText(3, "Навушники", 2), { exact: false }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Бездротові вкладиші \(TWS\) · Дротові\./),
    ).toBeInTheDocument();
    // Where things go is not a fact yet.
    expect(screen.queryByText(d.productsCount(15))).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    ).toBeInTheDocument();
  });

  it("once the target is picked, says what moves where (ДН-2.4)", async () => {
    const user = userEvent.setup();
    stub();
    renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");

    expect(screen.getByText("15 товарів")).toBeInTheDocument();
    expect(
      screen.getByText("переїдуть у «Аудіоаксесуари»", { exact: false }),
    ).toBeInTheDocument();
    // TASK-1776: the carousel is named, as ДН-2.4 draws it.
    expect(screen.getByText("1 карусель головної")).toBeInTheDocument();
    expect(
      screen.getByText("«Навушники тижня» перемкнеться на «Аудіоаксесуари»", {
        exact: false,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Інакше вона лишилася б без товарів."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("/categories/headphones звільниться", { exact: false }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(d.templatesWarning("«Аудіоаксесуари»")),
    ).toBeInTheDocument();
  });

  it("agrees the Ukrainian plurals with the numbers", async () => {
    const user = userEvent.setup();
    stub({
      impacts: {
        [HEAD]: {
          subcategoryCount: 2,
          productCount: 1,
          carouselCount: 3,
          carousels: [
            { id: "c-1", name: "Навушники тижня" },
            { id: "c-2", name: "Хіти" },
            { id: "c-3", name: "Новинки" },
          ],
          deletedProductCount: 2,
        },
      },
    });
    renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");

    expect(screen.getByText("1 товар")).toBeInTheDocument();
    expect(
      screen.getByText("переїде у «Аудіоаксесуари»", { exact: false }),
    ).toBeInTheDocument();
    expect(screen.getByText("3 каруселі головної")).toBeInTheDocument();
    expect(
      screen.getByText(
        "«Навушники тижня», «Хіти» і «Новинки» перемкнуться на «Аудіоаксесуари»",
        { exact: false },
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Інакше вони лишилися б без товарів."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(d.productsDeletedToo(2), { exact: false }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Видалити й перенести 1 товар" }),
    ).toBeInTheDocument();
  });
});

describe("CategoryDeleteDialog — read afresh on opening (review of 185 U)", () => {
  /** The app's own default: a cached read stays «fresh» for five minutes. */
  const appClient = () =>
    new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 5 * 60_000 },
        mutations: { retry: false },
      },
    });

  it("never offers to confirm on the cached numbers of the card the operator came from", async () => {
    const queryClient = appClient();
    queryClient.setQueryData(
      getAdminCategoryControllerFindByIdQueryKey(HEAD),
      detail(HEAD, { ...HEAD_IMPACT, productCount: 3 }),
    );
    let answer: () => void = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json({ data: TREE }),
      ),
      http.get("*/api/admin/categories/:id", async ({ params }) => {
        await answered;
        return HttpResponse.json(detail(params.id as string, HEAD_IMPACT));
      }),
    );
    renderDialog(HEAD, ADMIN, queryClient);

    expect(await screen.findByText(d.loading)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Видалити/ }),
    ).not.toBeInTheDocument();

    answer();
    expect(
      await screen.findByRole("button", {
        name: "Видалити й перенести 15 товарів",
      }),
    ).toBeInTheDocument();
  });

  it("keeps out of the picker a subcategory added since the tree was cached", async () => {
    const user = userEvent.setup();
    const queryClient = appClient();
    queryClient.setQueryData(getCategoryControllerGetAdminTreeQueryKey(), {
      data: TREE,
    });
    // Since then a colleague moved «Аудіоаксесуари» under «Навушники».
    const moved = [
      node(HEAD, "Навушники", "headphones", null, 1, [
        node(TWS, "Бездротові вкладиші (TWS)", "tws", HEAD, 2),
        node(WIRED, "Дротові", "wired", HEAD, 2),
        node(AUDIO, "Аудіоаксесуари", "audio-accessories", HEAD, 2),
      ]),
      node(ACC, "Аксесуари", "accessories", null, 1),
      node(PIXEL, "Чохли для Pixel", "pixel-cases", null, 1),
    ];
    stub();
    server.use(
      http.get("*/api/categories/admin/tree", () => {
        treeGets += 1;
        return HttpResponse.json({ data: moved });
      }),
    );
    renderDialog(HEAD, ADMIN, queryClient);
    await ready();

    await waitFor(() => expect(treeGets).toBeGreaterThan(0));
    await user.click(targetBox());
    await waitFor(() => {
      expect(
        screen.getByRole("option", { name: optionName("Аксесуари") }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("option", { name: optionName("Аудіоаксесуари") }),
      ).not.toBeInTheDocument();
    });
  });

  it("says nothing about templates when the branch holds no product", async () => {
    const user = userEvent.setup();
    stub({
      impacts: {
        [HEAD]: {
          ...EMPTY_IMPACT,
          // Empty subcategories still need a target — but nothing to reshape.
          subcategoryCount: 2,
        },
      },
    });
    renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");

    expect(
      screen.queryByText(d.templatesWarning("«Аудіоаксесуари»")),
    ).not.toBeInTheDocument();
  });
});

describe("CategoryDeleteDialog — the carousels by name (TASK-1776)", () => {
  const carousels = (names: string[]) =>
    names.map((name, i) => ({ id: `c-${i}`, name }));

  async function renderWithCarousels(names: string[]) {
    const user = userEvent.setup();
    stub({
      impacts: {
        [HEAD]: {
          ...HEAD_IMPACT,
          carouselCount: names.length,
          carousels: carousels(names),
        },
      },
    });
    renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
  }

  it("names two with «і»", async () => {
    await renderWithCarousels(["Навушники тижня", "Хіти"]);
    expect(screen.getByText("2 каруселі головної")).toBeInTheDocument();
    expect(
      screen.getByText(
        "«Навушники тижня» і «Хіти» перемкнуться на «Аудіоаксесуари»",
        { exact: false },
      ),
    ).toBeInTheDocument();
  });

  it("names the first three and counts the rest", async () => {
    await renderWithCarousels(["А", "Б", "В", "Г", "Ґ"]);
    expect(screen.getByText("5 каруселей головної")).toBeInTheDocument();
    expect(
      screen.getByText(
        "«А», «Б», «В» і ще 2 перемкнуться на «Аудіоаксесуари»",
        {
          exact: false,
        },
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/«Г»/)).not.toBeInTheDocument();
  });
});

describe("CategoryDeleteDialog — the target picker", () => {
  it("does not offer the branch being deleted", async () => {
    const user = userEvent.setup();
    stub();
    renderDialog();
    await ready();
    await user.click(targetBox());

    const listbox = await screen.findByRole("listbox");
    const options = within(listbox)
      .getAllByRole("option")
      .map((o) => o.firstElementChild?.textContent);
    expect(options).toEqual(["Аксесуари", "Аудіоаксесуари", "Чохли для Pixel"]);
  });

  it("says how many products each target holds, and checks the picked one (ДН-2.3)", async () => {
    const user = userEvent.setup();
    const counted = TREE.map((root) =>
      root.id === ACC
        ? {
            ...root,
            subtreeProductCount: 22,
            children: root.children.map((child) => ({
              ...(child as ReturnType<typeof node>),
              subtreeProductCount: 7,
            })),
          }
        : root,
    );
    stub();
    // The handler added last answers first.
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        HttpResponse.json({ data: counted }),
      ),
    );
    renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");

    // The field names the target by its whole path.
    expect(targetBox()).toHaveValue(AUDIO_PATH);

    // Still focused after the pick — ArrowDown reopens the list.
    await user.keyboard("{ArrowDown}");
    const listbox = await screen.findByRole("listbox");
    const acc = within(listbox).getByRole("option", {
      name: optionName("Аксесуари"),
    });
    const audio = within(listbox).getByRole("option", {
      name: optionName("Аудіоаксесуари"),
    });
    expect(acc).toHaveTextContent(d.targetOptionCount(22));
    expect(audio).toHaveTextContent(d.targetOptionCount(7));
    expect(audio).toHaveAttribute("aria-checked", "true");
    expect(acc).not.toHaveAttribute("aria-checked");
  });

  it("says the tree did not load — and offers a retry — instead of an empty picker", async () => {
    const user = userEvent.setup();
    let fail = true;
    stub();
    server.use(
      http.get("*/api/categories/admin/tree", () =>
        fail
          ? HttpResponse.json({ message: "boom" }, { status: 500 })
          : HttpResponse.json({ data: TREE }),
      ),
    );
    renderDialog();
    await ready();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(d.treeLoadError);
    expect(targetBox()).toBeDisabled();
    expect(screen.queryByText(d.targetEmpty)).not.toBeInTheDocument();

    fail = false;
    await user.click(within(alert).getByRole("button"));
    await waitFor(() =>
      expect(screen.queryByText(d.treeLoadError)).not.toBeInTheDocument(),
    );
    expect(targetBox()).toBeEnabled();
    await pickTarget(user, "Аудіоаксесуари");
    expect(targetBox()).toHaveValue(AUDIO_PATH);
  });

  it("refuses to submit without a target — says why under the field and focuses it", async () => {
    const user = userEvent.setup();
    stub();
    renderDialog();
    await ready();

    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    expect(await screen.findByText(d.targetRequired)).toBeInTheDocument();
    expect(targetBox()).toHaveFocus();
    expect(targetBox()).toHaveAttribute("aria-invalid", "true");
    expect(bodies).toEqual([]);
  });

  it("sends { moveToId } and confirms with a toast that shows the products (ДН-2.11)", async () => {
    const user = userEvent.setup();
    stub();
    const { onDeleted, onOpenChange, queryClient } = renderDialog();
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(bodies).toEqual([
      { moveToId: AUDIO, expectedBranchVersion: BRANCH_VERSION },
    ]);
    expect(onOpenChange).toHaveBeenCalledWith(false);

    const keys = invalidate.mock.calls.map(([filters]) =>
      JSON.stringify(filters?.queryKey),
    );
    for (const key of [
      getCategoryControllerGetAdminTreeQueryKey(),
      getAdminCategoryControllerFindAllWithProductCountQueryKey(),
      getAdminCategoryControllerFindByIdQueryKey(AUDIO),
      getCategoryControllerGetCategoryTreeQueryKey(),
    ]) {
      expect(keys).toContain(JSON.stringify(key));
    }
    // Review of 185 U: what the move changed beyond the tree — the product
    // list AND every cached product card (it would save a tombstoned category
    // back), the carousel list and every carousel card.
    const predicates = invalidate.mock.calls
      .map(([filters]) => filters?.predicate)
      .filter((p): p is NonNullable<typeof p> => p !== undefined);
    const hit = (queryKey: readonly unknown[]) =>
      predicates.some((p) => p({ queryKey } as never));
    for (const key of [
      getProductControllerAdminFindAllQueryKey({ page: 2 } as never),
      getProductControllerFindByIdQueryKey("p-1"),
      getAdminCarouselControllerFindAllQueryKey(),
      getAdminCarouselControllerFindByIdQueryKey("c-1"),
    ]) {
      expect(hit(key)).toBe(true);
    }
    expect(hit(["/api/admin/brands"])).toBe(false);

    expect(successToast).toHaveBeenCalledTimes(1);
    const [message, options] = successToast.mock.calls[0];
    expect(message).toBe(d.toastMoved("Навушники", 15, "Аудіоаксесуари"));
    expect(options.action.label).toBe(d.toastShowProducts);
    options.action.onClick();
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith(`/products?categoryId=${AUDIO}`),
    );
  });

  it("the toast states what the server moved, not the preview's number (TASK-1775)", async () => {
    const user = userEvent.setup();
    // Two products were filed in the branch after the dialog loaded.
    stub({
      respond: () =>
        deleted({ targetId: AUDIO, movedProducts: 17, switchedCarousels: 1 }),
    });
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    const [message] = successToast.mock.calls[0];
    expect(message).toBe(d.toastMoved("Навушники", 17, "Аудіоаксесуари"));
    expect(message).toBe(
      "Категорію «Навушники» видалено. 17 товарів тепер у «Аудіоаксесуари».",
    );
  });

  it("«Показати товари» opens the category created here by the id in the answer — no tree re-read (TASK-1775)", async () => {
    const user = userEvent.setup();
    stub();
    const { onDeleted, queryClient } = renderDialog();
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    await ready();
    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.type(
      screen.getByRole("textbox", { name: /Назва нової/ }),
      "Аудіо",
    );
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    // The created target's card is refreshed too — it is known by id now.
    expect(
      invalidate.mock.calls.map(([filters]) =>
        JSON.stringify(filters?.queryKey),
      ),
    ).toContain(
      JSON.stringify(getAdminCategoryControllerFindByIdQueryKey(CREATED)),
    );
    const [message, options] = successToast.mock.calls[0];
    expect(message).toBe(d.toastMoved("Навушники", 15, "Аудіо"));
    const treeReadsBefore = treeGets;
    options.action.onClick();
    expect(mockPush).toHaveBeenCalledWith(`/products?categoryId=${CREATED}`);
    // Nothing is looked up by a guessed slug any more.
    expect(treeGets).toBe(treeReadsBefore);
  });

  it("names the deleted products that moved, without «Показати товари» (TASK-1836)", async () => {
    const user = userEvent.setup();
    stub({
      impacts: {
        [HEAD]: {
          subcategoryCount: 0,
          productCount: 0,
          carouselCount: 0,
          carousels: [],
          deletedProductCount: 2,
        },
      },
    });
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    await user.click(screen.getByRole("button", { name: d.confirm }));

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(bodies).toEqual([
      { moveToId: AUDIO, expectedBranchVersion: BRANCH_VERSION },
    ]);
    expect(successToast).toHaveBeenCalledTimes(1);
    const [message, options] = successToast.mock.calls[0];
    expect(message).toBe(d.toastMovedDeleted("Навушники", 2, "Аудіоаксесуари"));
    expect(options?.action).toBeUndefined();
  });

  // The preview counted only deleted products, but a live one was filed in
  // the branch before the confirm: the answer says so, and the toast follows
  // it — no guessing from the preview (ревʼю хвостів 185 U).
  it("names a live product added after the preview, with «Показати товари»", async () => {
    const user = userEvent.setup();
    stub({
      impacts: {
        [HEAD]: {
          subcategoryCount: 0,
          productCount: 0,
          carouselCount: 0,
          carousels: [],
          deletedProductCount: 2,
        },
      },
      respond: () =>
        deleted({ targetId: AUDIO, movedProducts: 3, movedLiveProducts: 1 }),
    });
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    await user.click(screen.getByRole("button", { name: d.confirm }));

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    const [message, options] = successToast.mock.calls[0];
    expect(message).toBe(
      `${d.toastMoved("Навушники", 1, "Аудіоаксесуари")} ${d.toastAlsoDeleted(2)}`,
    );
    expect(options.action.label).toBe(d.toastShowProducts);
  });

  it("counts live and deleted products apart when both moved", async () => {
    const user = userEvent.setup();
    stub({
      respond: () =>
        deleted({ targetId: AUDIO, movedProducts: 17, movedLiveProducts: 15 }),
    });
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    const [message, options] = successToast.mock.calls[0];
    expect(message).toBe(
      "Категорію «Навушники» видалено. 15 товарів тепер у «Аудіоаксесуари». " +
        "Разом із ними — 2 видалені товари: їх видно у виді «Видалені».",
    );
    expect(options.action.label).toBe(d.toastShowProducts);
  });

  it("says nothing about the product list when only deleted products moved — whatever the preview said", async () => {
    const user = userEvent.setup();
    // The preview counted 15 live products; by the confirm they were all
    // deleted, and only tombstones moved.
    stub({
      respond: () =>
        deleted({ targetId: AUDIO, movedProducts: 15, movedLiveProducts: 0 }),
    });
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    const [message, options] = successToast.mock.calls[0];
    expect(message).toBe(
      d.toastMovedDeleted("Навушники", 15, "Аудіоаксесуари"),
    );
    expect(options?.action).toBeUndefined();
  });
});

describe("CategoryDeleteDialog — in flight and after (ДН-2.7 / ДН-2.11)", () => {
  it("while deleting: «Видаляємо…», still destructive, and Escape waits", async () => {
    const user = userEvent.setup();
    stub({
      respond: async () => {
        await delay("infinite");
        return deleted({ targetId: AUDIO, movedProducts: 15 });
      },
    });
    const { onOpenChange } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    const busy = await screen.findByRole("button", { name: d.busy });
    expect(busy).toBeDisabled();
    // ДН-2.7: red with a white spinner, not the grey «not allowed» look.
    expect(busy).toHaveAttribute("data-variant", "destructive");
    expect(busy).toHaveClass("disabled:bg-destructive", "disabled:text-white");
    await user.keyboard("{Escape}");
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("forgets the deleted branch's cached details — but only once nothing watches them", async () => {
    const user = userEvent.setup();
    stub();
    const onDeleted = jest.fn();
    // A real owner of the open state: closing really unmounts the content.
    function Harness() {
      const [id, setId] = useState<string | null>(HEAD);
      return (
        <CategoryDeleteDialog
          categoryId={id}
          onOpenChange={(open) => {
            if (!open) setId(null);
          }}
          onDeleted={onDeleted}
        />
      );
    }
    const { queryClient } = renderWithProviders(<Harness />, { auth: ADMIN });
    // An unwatched card of a deleted subcategory, cached from an earlier visit.
    queryClient.setQueryData(getAdminCategoryControllerFindByIdQueryKey(TWS), {
      data: { id: TWS },
    });
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    const remove = jest.spyOn(queryClient, "removeQueries");
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());

    // Dropped quietly, never through a refetch of a live observer.
    expect(remove).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(
        queryClient.getQueryData(
          getAdminCategoryControllerFindByIdQueryKey(TWS),
        ),
      ).toBeUndefined();
      // The dialog's own preview was watched; it goes once the dialog closes.
      expect(
        queryClient.getQueryData(
          getAdminCategoryControllerFindByIdQueryKey(HEAD),
        ),
      ).toBeUndefined();
    });
    // …and was not read again on its way out.
    expect(detailGets).toBe(1);
  });
});

describe("CategoryDeleteDialog — «Створити нову» (ДН-2.5 / ДН-2.6)", () => {
  it("sends { moveToNew } with the typed name; the root parent is omitted", async () => {
    const user = userEvent.setup();
    stub();
    const { onDeleted } = renderDialog();
    await ready();

    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    const nameInput = screen.getByRole("textbox", { name: /Назва нової/ });
    await user.type(nameInput, "Аудіо");
    expect(screen.getByText(d.newNameHint("audio"))).toBeInTheDocument();
    expect(
      screen.getByText("переїдуть у «Аудіо» (нова, у корені каталогу)", {
        exact: false,
      }),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      { moveToNew: { name: "Аудіо" }, expectedBranchVersion: BRANCH_VERSION },
    ]);
  });

  it("sends the parent picked outside the branch", async () => {
    const user = userEvent.setup();
    stub();
    const { onDeleted } = renderDialog();
    await ready();

    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.type(
      screen.getByRole("textbox", { name: /Назва нової/ }),
      "Аудіо",
    );
    await user.click(screen.getByRole("combobox", { name: d.newParent }));
    const listbox = await screen.findByRole("listbox");
    // The branch being deleted cannot be the parent either.
    expect(
      within(listbox).queryByRole("option", { name: "Навушники" }),
    ).not.toBeInTheDocument();
    await user.click(
      within(listbox).getByRole("option", { name: "Аксесуари" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      {
        moveToNew: { name: "Аудіо", parentId: ACC },
        expectedBranchVersion: BRANCH_VERSION,
      },
    ]);
  });

  it("refuses an empty name and focuses the field", async () => {
    const user = userEvent.setup();
    stub();
    renderDialog();
    await ready();

    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    expect(await screen.findByText(d.newNameRequired)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /Назва нової/ })).toHaveFocus();
    expect(bodies).toEqual([]);
  });

  it("is locked, with the reason, without categories:write", async () => {
    stub();
    renderDialog(HEAD, DELETE_ONLY);
    await ready();

    const locked = screen.getByRole("radio", { name: d.modeNew });
    expect(locked).toBeDisabled();
    expect(locked).toHaveAccessibleDescription(d.modeNewLocked);
    expect(screen.getByRole("radio", { name: d.modeExisting })).toBeChecked();
  });
});

describe("CategoryDeleteDialog — an empty category (ДН-2.9)", () => {
  it("asks no target and sends an empty body", async () => {
    const user = userEvent.setup();
    stub();
    const { onDeleted } = renderDialog(PIXEL);
    await ready();

    expect(screen.getByText(d.leadEmpty)).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByText("1 категорія")).toBeInTheDocument();
    expect(screen.getByText(d.goneSubEmpty)).toBeInTheDocument();
    expect(
      screen.getByText("/categories/pixel-cases звільниться", {
        exact: false,
      }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: d.confirm }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([{ expectedBranchVersion: BRANCH_VERSION }]);
    expect(successToast).toHaveBeenCalledWith(d.toastDone("Чохли для Pixel"));
  });

  it("is NOT empty while soft-deleted products are filed in it", async () => {
    stub({
      impacts: { [PIXEL]: { ...EMPTY_IMPACT, deletedProductCount: 1 } },
    });
    renderDialog(PIXEL);
    await ready();

    expect(screen.getByRole("radiogroup")).toBeInTheDocument();
    expect(targetBox()).toBeInTheDocument();
  });
});

/* ─────────────────────── a hidden target (TASK-1837) ───────────────────── */

type TreeNode = ReturnType<typeof node>;

/** TREE with these categories hidden (their own `isActive = false`). */
function treeHiding(hidden: string[], nodes: unknown[] = TREE): TreeNode[] {
  return (nodes as TreeNode[]).map((n) => ({
    ...n,
    isActive: !hidden.includes(n.id),
    children: treeHiding(hidden, n.children),
  }));
}

/** A hidden target's option: its label, «прихована», then its figure. */
function hiddenOptionName(name: string) {
  return new RegExp(`^${name}\\s*прихована · \\d+ тов\\.$`);
}

describe("CategoryDeleteDialog — a hidden target (TASK-1837)", () => {
  /** Serve this tree to every read from now on. */
  const serveTree = (tree: () => unknown) =>
    server.use(
      http.get("*/api/categories/admin/tree", () => {
        treeGets += 1;
        return HttpResponse.json({ data: tree() });
      }),
    );

  const confirm = () =>
    screen.getByRole("button", { name: "Видалити й перенести 15 товарів" });

  it("marks a hidden target, warns with the count, and sends the consent", async () => {
    const user = userEvent.setup();
    stub();
    serveTree(() => treeHiding([AUDIO]));
    const { onDeleted } = renderDialog();
    await ready();

    await user.click(targetBox());
    const listbox = await screen.findByRole("listbox");
    // Still selectable — only marked.
    expect(
      within(listbox).getByRole("option", { name: optionName("Аксесуари") }),
    ).toBeInTheDocument();
    await user.click(
      within(listbox).getByRole("option", {
        name: hiddenOptionName("Аудіоаксесуари"),
      }),
    );

    expect(
      screen.getByText(d.hiddenTargetWarning("Аудіоаксесуари", 15, 1)),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        // TASK-1841: the switched carousel is named in the warning too.
        "«Аудіоаксесуари» прихована: після переїзду 15 товарів зникнуть із сайту, а 1 карусель головної нічого не показуватиме, доки ви не покажете «Аудіоаксесуари».",
      ),
    ).toBeInTheDocument();
    // The closed picker keeps the mark next to the choice, and the field's
    // description carries it to a screen reader.
    expect(targetBox()).toHaveAccessibleDescription(
      expect.stringContaining(d.targetSelectedHidden),
    );
    // The «не ховається» promise is gone; the products row says what is true.
    expect(screen.queryByText(d.productsSub)).not.toBeInTheDocument();
    const row = screen.getByText(d.productsSubHidden).closest("li");
    expect(row).toHaveAttribute("data-tone", "warning");
    // …and so does the carousels row (TASK-1841).
    expect(screen.queryByText(d.carouselsSub(1))).not.toBeInTheDocument();
    const carouselRow = screen.getByText(d.carouselsSubHidden(1)).closest("li");
    expect(carouselRow).toHaveAttribute("data-tone", "warning");

    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      {
        moveToId: AUDIO,
        allowHiddenTarget: true,
        expectedBranchVersion: BRANCH_VERSION,
      },
    ]);
    // The toast repeats that the products are off the site (TASK-1841).
    const [message, options] = successToast.mock.calls[0];
    expect(message).toBe(
      "Категорію «Навушники» видалено. 15 товарів тепер у «Аудіоаксесуари». На сайті їх не видно, а 1 карусель головної порожня, доки ви не покажете «Аудіоаксесуари».",
    );
    expect(options.action.label).toBe(d.toastShowProducts);
  });

  it("without carousels the warning and the toast speak of the products only (TASK-1841)", async () => {
    const user = userEvent.setup();
    stub({
      impacts: {
        [HEAD]: { ...HEAD_IMPACT, carouselCount: 0, carousels: [] },
      },
    });
    serveTree(() => treeHiding([AUDIO]));
    const { onDeleted } = renderDialog();
    await ready();
    await user.click(targetBox());
    await user.click(
      await screen.findByRole("option", {
        name: hiddenOptionName("Аудіоаксесуари"),
      }),
    );

    expect(
      screen.getByText(
        "«Аудіоаксесуари» прихована: після переїзду 15 товарів зникнуть із сайту, доки ви не покажете «Аудіоаксесуари».",
      ),
    ).toBeInTheDocument();
    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(successToast.mock.calls[0][0]).toBe(
      "Категорію «Навушники» видалено. 15 товарів тепер у «Аудіоаксесуари». На сайті їх не видно, доки ви не покажете «Аудіоаксесуари».",
    );
  });

  it("a move into a visible target keeps the plain toast", async () => {
    const user = userEvent.setup();
    stub();
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    expect(screen.getByText(d.carouselsSub(1))).toBeInTheDocument();
    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(successToast.mock.calls[0][0]).toBe(
      d.toastMoved("Навушники", 15, "Аудіоаксесуари"),
    );
  });

  it("a visible target gets no warning and no consent — also after a hidden one was picked first", async () => {
    const user = userEvent.setup();
    stub();
    serveTree(() => treeHiding([AUDIO]));
    const { onDeleted } = renderDialog();
    await ready();

    await user.click(targetBox());
    await user.click(
      await screen.findByRole("option", {
        name: hiddenOptionName("Аудіоаксесуари"),
      }),
    );
    expect(
      screen.getByText(d.hiddenTargetWarning("Аудіоаксесуари", 15, 1)),
    ).toBeInTheDocument();

    // Still focused after the pick — ArrowDown reopens the list.
    await user.keyboard("{ArrowDown}");
    await user.click(
      await screen.findByRole("option", {
        name: optionName("Чохли для Pixel"),
      }),
    );
    expect(targetBox()).not.toHaveAccessibleDescription(
      expect.stringContaining(d.targetSelectedHidden),
    );
    expect(
      screen.queryByText(/прихована: після переїзду/),
    ).not.toBeInTheDocument();
    expect(screen.getByText(d.productsSub)).toBeInTheDocument();

    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      { moveToId: PIXEL, expectedBranchVersion: BRANCH_VERSION },
    ]);
  });

  it("409 CATEGORY_MOVE_TARGET_HIDDEN: says so, keeps the choice, and the second confirm consents", async () => {
    const user = userEvent.setup();
    let hidden = false;
    let refusals = 0;
    stub({
      respond: () => {
        if (refusals > 0)
          return deleted({ targetId: AUDIO, movedProducts: 15 });
        refusals += 1;
        // Someone hid the target while the dialog was open.
        hidden = true;
        return HttpResponse.json(
          {
            statusCode: 409,
            error: "CATEGORY_MOVE_TARGET_HIDDEN",
            message: "hidden",
          },
          { status: 409 },
        );
      },
    });
    serveTree(() => (hidden ? treeHiding([AUDIO]) : TREE));
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    expect(
      screen.queryByText(/прихована: після переїзду/),
    ).not.toBeInTheDocument();
    const before = treeGets;

    await user.click(confirm());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(d.errorTitle);
    expect(alert).toHaveTextContent(d.errorTargetHidden("Аудіоаксесуари"));
    expect(onDeleted).not.toHaveBeenCalled();
    await waitFor(() => expect(treeGets).toBeGreaterThan(before));
    // The choice is kept, and now the warning is there.
    expect(targetBox()).toHaveValue(AUDIO_PATH);
    expect(
      await screen.findByText(d.hiddenTargetWarning("Аудіоаксесуари", 15, 1)),
    ).toBeInTheDocument();

    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      { moveToId: AUDIO, expectedBranchVersion: BRANCH_VERSION },
      {
        moveToId: AUDIO,
        allowHiddenTarget: true,
        expectedBranchVersion: BRANCH_VERSION,
      },
    ]);
  });

  it("trusts the 409 until the re-read tree says otherwise — the warning shows at once", async () => {
    const user = userEvent.setup();
    let refusals = 0;
    stub({
      respond: () => {
        if (refusals > 0)
          return deleted({ targetId: AUDIO, movedProducts: 15 });
        refusals += 1;
        return HttpResponse.json(
          {
            statusCode: 409,
            error: "CATEGORY_MOVE_TARGET_HIDDEN",
            message: "hidden",
          },
          { status: 409 },
        );
      },
    });
    // The tree keeps answering «shown» (the re-read raced the hide).
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");

    await user.click(confirm());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      d.errorTargetHidden("Аудіоаксесуари"),
    );
    expect(
      await screen.findByText(d.hiddenTargetWarning("Аудіоаксесуари", 15, 1)),
    ).toBeInTheDocument();

    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      { moveToId: AUDIO, expectedBranchVersion: BRANCH_VERSION },
      {
        moveToId: AUDIO,
        allowHiddenTarget: true,
        expectedBranchVersion: BRANCH_VERSION,
      },
    ]);
  });

  it("409 CATEGORY_MOVE_TARGET_HIDDEN for a hidden ANCESTOR: the re-read tree names the ancestor, in the warning and the toast", async () => {
    const user = userEvent.setup();
    let hidden = false;
    let refusals = 0;
    stub({
      impacts: {
        [HEAD]: { ...HEAD_IMPACT, carouselCount: 0, carousels: [] },
      },
      respond: () => {
        if (refusals > 0)
          return deleted({ targetId: AUDIO, movedProducts: 15 });
        refusals += 1;
        // Someone hid the target's PARENT while the dialog was open.
        hidden = true;
        return HttpResponse.json(
          {
            statusCode: 409,
            error: "CATEGORY_MOVE_TARGET_HIDDEN",
            message: "hidden",
          },
          { status: 409 },
        );
      },
    });
    serveTree(() => (hidden ? treeHiding([ACC]) : TREE));
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");

    await user.click(confirm());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      d.errorTargetHidden("Аудіоаксесуари"),
    );
    expect(
      await screen.findByText(
        d.hiddenAncestorWarning("Аудіоаксесуари", "Аксесуари", 15, 0),
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/прихована: після переїзду/),
    ).not.toBeInTheDocument();

    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      { moveToId: AUDIO, expectedBranchVersion: BRANCH_VERSION },
      {
        moveToId: AUDIO,
        allowHiddenTarget: true,
        expectedBranchVersion: BRANCH_VERSION,
      },
    ]);
    expect(successToast.mock.calls[0][0]).toBe(
      "Категорію «Навушники» видалено. 15 товарів тепер у «Аудіоаксесуари». «Аксесуари» прихована, тож на сайті їх не видно, доки ви не покажете її.",
    );
  });

  it("«Створити нову» under a hidden parent: the note says the moved products are off the site, no consent (TASK-2552)", async () => {
    const user = userEvent.setup();
    stub();
    serveTree(() => treeHiding([ACC]));
    const { onDeleted } = renderDialog();
    await ready();

    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.type(
      screen.getByRole("textbox", { name: /Назва нової/ }),
      "Аудіо",
    );
    await user.click(screen.getByRole("combobox", { name: d.newParent }));
    const listbox = await screen.findByRole("listbox");
    // The hidden parent is offered, and marked; the visible child is not.
    expect(
      within(listbox).getByRole("option", { name: "Аудіоаксесуари" }),
    ).toBeInTheDocument();
    await user.click(
      within(listbox).getByRole("option", { name: /^Аксесуари\s*прихована$/ }),
    );

    // The storefront hides a product under ANY hidden ancestor (TASK-1032):
    // the note must not promise the products stay on the site.
    const note = screen.getByText(d.newParentHiddenNote("Аксесуари"));
    expect(note).toHaveTextContent(
      "«Аксесуари» прихована — нова категорія не зʼявиться в меню сайту, а перенесені товари не буде видно на сайті, доки «Аксесуари» не покажуть.",
    );
    expect(note).not.toHaveTextContent("Товари лишаться на сайті");
    // The new category is created shown: no hidden-TARGET warning, no consent.
    expect(
      screen.queryByText(/прихована: після переїзду/),
    ).not.toBeInTheDocument();

    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      {
        moveToNew: { name: "Аудіо", parentId: ACC },
        expectedBranchVersion: BRANCH_VERSION,
      },
    ]);
  });

  it("names the hidden ANCESTOR when the parent itself is shown", async () => {
    const user = userEvent.setup();
    stub();
    serveTree(() => treeHiding([ACC]));
    renderDialog();
    await ready();

    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.click(screen.getByRole("combobox", { name: d.newParent }));
    await user.click(
      within(await screen.findByRole("listbox")).getByRole("option", {
        name: "Аудіоаксесуари",
      }),
    );

    expect(
      screen.getByText(d.newParentHiddenNote("Аксесуари")),
    ).toBeInTheDocument();
  });

  it.each([
    ["a hidden parent", /^Аксесуари\s*прихована$/],
    ["a hidden ANCESTOR", /^Аудіоаксесуари$/],
  ])(
    "«Створити нову» under %s: the products line does not promise «не ховається» (TASK-2610)",
    async (_case, parentOption) => {
      const user = userEvent.setup();
      stub();
      serveTree(() => treeHiding([ACC]));
      renderDialog();
      await ready();

      await user.click(screen.getByRole("radio", { name: d.modeNew }));
      await user.type(
        screen.getByRole("textbox", { name: /Назва нової/ }),
        "Аудіо",
      );
      await user.click(screen.getByRole("combobox", { name: d.newParent }));
      await user.click(
        within(await screen.findByRole("listbox")).getByRole("option", {
          name: parentOption,
        }),
      );

      expect(screen.queryByText(d.productsSub)).not.toBeInTheDocument();
      expect(screen.getByText(d.productsSubHidden)).toBeInTheDocument();
    },
  );

  // TASK-2624: the storefront hides a category under ANY hidden ancestor, so
  // a target shown itself but lying in a hidden branch is a hidden target.
  it("a shown target under a hidden ANCESTOR: marked, warned with the ancestor's name, and the consent is sent", async () => {
    const user = userEvent.setup();
    stub();
    serveTree(() => treeHiding([ACC]));
    const { onDeleted } = renderDialog();
    await ready();

    await user.click(targetBox());
    await user.click(
      within(await screen.findByRole("listbox")).getByRole("option", {
        name: /^Аудіоаксесуари\s*у прихованій · \d+ тов\.$/,
      }),
    );

    expect(
      screen.getByText(
        d.hiddenAncestorWarning("Аудіоаксесуари", "Аксесуари", 15, 1),
      ),
    ).toHaveTextContent(
      "«Аудіоаксесуари» лежить у прихованій «Аксесуари»: після переїзду 15 товарів зникнуть із сайту, а 1 карусель головної нічого не показуватиме, доки ви не покажете «Аксесуари».",
    );
    // Not the self-hidden wording: «Аудіоаксесуари» itself is shown.
    expect(
      screen.queryByText(/прихована: після переїзду/),
    ).not.toBeInTheDocument();
    expect(targetBox()).toHaveAccessibleDescription(
      expect.stringContaining(d.targetSelectedUnderHidden),
    );
    expect(screen.queryByText(d.productsSub)).not.toBeInTheDocument();
    expect(screen.getByText(d.productsSubHidden).closest("li")).toHaveAttribute(
      "data-tone",
      "warning",
    );
    expect(
      screen.getByText(d.carouselsSubHidden(1)).closest("li"),
    ).toHaveAttribute("data-tone", "warning");

    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      {
        moveToId: AUDIO,
        allowHiddenTarget: true,
        expectedBranchVersion: BRANCH_VERSION,
      },
    ]);
  });

  it("a target whose whole chain is shown: no ancestor warning, no consent", async () => {
    const user = userEvent.setup();
    stub();
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");

    expect(screen.queryByText(/лежить у прихованій/)).not.toBeInTheDocument();
    expect(targetBox()).not.toHaveAccessibleDescription(
      expect.stringContaining(d.targetSelectedUnderHidden),
    );
    expect(screen.getByText(d.productsSub)).toBeInTheDocument();

    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      { moveToId: AUDIO, expectedBranchVersion: BRANCH_VERSION },
    ]);
  });

  // TASK-2625: the toast after the move says what the dialog warned about —
  // and names the category that has to be shown, not the target.
  it("the toast after «Створити нову» under a hidden parent names the parent", async () => {
    const user = userEvent.setup();
    stub();
    serveTree(() => treeHiding([ACC]));
    const { onDeleted } = renderDialog();
    await ready();

    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.type(
      screen.getByRole("textbox", { name: /Назва нової/ }),
      "Аудіо",
    );
    await user.click(screen.getByRole("combobox", { name: d.newParent }));
    await user.click(
      within(await screen.findByRole("listbox")).getByRole("option", {
        name: /^Аксесуари\s*прихована$/,
      }),
    );
    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());

    expect(successToast.mock.calls[0][0]).toBe(
      "Категорію «Навушники» видалено. 15 товарів тепер у «Аудіо». «Аксесуари» прихована, тож на сайті їх не видно, а 1 карусель головної порожня, доки ви не покажете її.",
    );
  });

  it("the toast after a move into a target under a hidden ancestor names the ancestor", async () => {
    const user = userEvent.setup();
    stub({
      impacts: {
        [HEAD]: { ...HEAD_IMPACT, carouselCount: 0, carousels: [] },
      },
    });
    serveTree(() => treeHiding([ACC]));
    const { onDeleted } = renderDialog();
    await ready();

    await user.click(targetBox());
    await user.click(
      within(await screen.findByRole("listbox")).getByRole("option", {
        name: /^Аудіоаксесуари\s*у прихованій · \d+ тов\.$/,
      }),
    );
    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());

    expect(successToast.mock.calls[0][0]).toBe(
      "Категорію «Навушники» видалено. 15 товарів тепер у «Аудіоаксесуари». «Аксесуари» прихована, тож на сайті їх не видно, доки ви не покажете її.",
    );
  });

  it("only carousels moved into a target under a hidden ancestor: the toast names the ancestor", async () => {
    const user = userEvent.setup();
    stub({
      impacts: {
        [HEAD]: { ...HEAD_IMPACT, productCount: 0 },
      },
    });
    serveTree(() => treeHiding([ACC]));
    const { onDeleted } = renderDialog();
    await ready();

    await user.click(targetBox());
    await user.click(
      within(await screen.findByRole("listbox")).getByRole("option", {
        name: /^Аудіоаксесуари\s*у прихованій · \d+ тов\.$/,
      }),
    );
    await user.click(screen.getByRole("button", { name: d.confirm }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());

    expect(successToast).toHaveBeenCalledWith(
      `${d.toastDone("Навушники")} ${d.toastHiddenAncestorCarousels("Аксесуари", 1)}`,
    );
    expect(d.toastHiddenAncestorCarousels("Аксесуари", 1)).toBe(
      "«Аксесуари» прихована, тож 1 карусель головної порожня, доки ви не покажете її.",
    );
  });

  it("«Створити нову» under a shown parent keeps the plain toast", async () => {
    const user = userEvent.setup();
    stub();
    const { onDeleted } = renderDialog();
    await ready();

    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.type(
      screen.getByRole("textbox", { name: /Назва нової/ }),
      "Аудіо",
    );
    await user.click(screen.getByRole("combobox", { name: d.newParent }));
    await user.click(
      within(await screen.findByRole("listbox")).getByRole("option", {
        name: "Аксесуари",
      }),
    );
    await user.click(confirm());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());

    expect(successToast.mock.calls[0][0]).toBe(
      d.toastMoved("Навушники", 15, "Аудіо"),
    );
  });
});

describe("CategoryDeleteDialog — the branch the operator saw (TASK-2551)", () => {
  const V1 = "1".repeat(64);
  const V2 = "2".repeat(64);

  it("sends the preview's branch version with a move", async () => {
    const user = userEvent.setup();
    stub({ impacts: { [HEAD]: { ...HEAD_IMPACT, branchVersion: V1 } } });
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([{ moveToId: AUDIO, expectedBranchVersion: V1 }]);
  });

  it("sends it with the target-less delete of an empty category too", async () => {
    const user = userEvent.setup();
    stub({ impacts: { [PIXEL]: { ...EMPTY_IMPACT, branchVersion: V1 } } });
    const { onDeleted } = renderDialog(PIXEL);
    await ready();
    await user.click(screen.getByRole("button", { name: d.confirm }));

    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([{ expectedBranchVersion: V1 }]);
  });

  it("after a 409 TREE_STALE re-read, the second confirm sends the NEW version", async () => {
    const user = userEvent.setup();
    let refusals = 0;
    stub({
      respond: () => {
        if (refusals > 0)
          return deleted({ targetId: AUDIO, movedProducts: 16 });
        refusals += 1;
        return HttpResponse.json(
          {
            statusCode: 409,
            error: "CATEGORY_TREE_STALE",
            message: "stale",
          },
          { status: 409 },
        );
      },
    });
    // A colleague added a product while the dialog was open: the re-read
    // brings a new count AND a new fingerprint.
    server.use(
      http.get("*/api/admin/categories/:id", () => {
        detailGets += 1;
        return HttpResponse.json(
          detail(
            HEAD,
            detailGets === 1
              ? { ...HEAD_IMPACT, branchVersion: V1 }
              : { ...HEAD_IMPACT, productCount: 16, branchVersion: V2 },
          ),
        );
      }),
    );
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      d.errorTreeStale,
    );
    // The re-read landed: the numbers are today's.
    await user.click(
      await screen.findByRole("button", {
        name: "Видалити й перенести 16 товарів",
      }),
    );

    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      { moveToId: AUDIO, expectedBranchVersion: V1 },
      { moveToId: AUDIO, expectedBranchVersion: V2 },
    ]);
  });

  it("a carousel pointed into the branch meanwhile: refused as stale, the re-read names it (TASK-2612)", async () => {
    const user = userEvent.setup();
    let refusals = 0;
    stub({
      respond: () => {
        if (refusals > 0)
          return deleted({ targetId: AUDIO, movedProducts: 15 });
        refusals += 1;
        return HttpResponse.json(
          {
            statusCode: 409,
            error: "CATEGORY_TREE_STALE",
            message: "stale",
          },
          { status: 409 },
        );
      },
    });
    // In another tab a colleague pointed a second carousel at the branch:
    // the products did not change, only the carousels — and the fingerprint.
    server.use(
      http.get("*/api/admin/categories/:id", () => {
        detailGets += 1;
        return HttpResponse.json(
          detail(
            HEAD,
            detailGets === 1
              ? { ...HEAD_IMPACT, branchVersion: V1 }
              : {
                  ...HEAD_IMPACT,
                  carouselCount: 2,
                  carousels: [
                    { id: "c-1", name: "Навушники тижня" },
                    { id: "c-2", name: "Хіти" },
                  ],
                  branchVersion: V2,
                },
          ),
        );
      }),
    );
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    expect(screen.getByText("1 карусель головної")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      d.errorTreeStale,
    );
    // The re-read landed: both carousels are named before the next confirm.
    expect(await screen.findByText("2 каруселі головної")).toBeInTheDocument();
    expect(
      screen.getByText(
        "«Навушники тижня» і «Хіти» перемкнуться на «Аудіоаксесуари»",
        { exact: false },
      ),
    ).toBeInTheDocument();
    expect(onDeleted).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(bodies).toEqual([
      { moveToId: AUDIO, expectedBranchVersion: V1 },
      { moveToId: AUDIO, expectedBranchVersion: V2 },
    ]);
  });
});

describe("CategoryDeleteDialog — refusals keep the choice (ДН-2.8)", () => {
  const cases: [string, number, string, string][] = [
    [
      "target in subtree",
      400,
      "CATEGORY_MOVE_TARGET_IN_SUBTREE",
      d.errorInSubtree,
    ],
    ["target gone", 404, "CATEGORY_MOVE_TARGET_NOT_FOUND", d.errorTargetGone],
    ["tree stale", 409, "CATEGORY_TREE_STALE", d.errorTreeStale],
    ["forbidden", 403, "Forbidden", d.errorForbidden],
    [
      "target required",
      400,
      "CATEGORY_MOVE_TARGET_REQUIRED",
      d.errorTargetRequired,
    ],
    // An uncoded 404 is the category itself: someone deleted it first.
    ["category itself gone", 404, "Not Found", d.goneError],
    ["anything else", 422, "Unprocessable Entity", d.errorGeneric],
    // No promise that nothing changed: the transaction may have committed.
    ["a server failure", 500, "Internal Server Error", d.errorOutcomeUnknown],
  ];

  /** Answer every DELETE with this refusal. */
  const refuse = (status: number, code: string) => () =>
    HttpResponse.json(
      { statusCode: status, error: code, message: "refused" },
      { status },
    );

  it.each([
    ["409 tree stale", 409, "CATEGORY_TREE_STALE", d.errorTreeStale],
    [
      "400 target required",
      400,
      "CATEGORY_MOVE_TARGET_REQUIRED",
      d.errorTargetRequired,
    ],
    // Review of 185 U: someone else deleted it — the tree under the dialog
    // must lose the branch, not keep a ghost row for five minutes.
    ["404 category itself gone", 404, "Not Found", d.goneError],
    [
      "500 outcome unknown",
      500,
      "Internal Server Error",
      d.errorOutcomeUnknown,
    ],
  ] as const)(
    "%s re-reads the tree and the numbers, keeping the operator's choice",
    async (_label, status, code, text) => {
      const user = userEvent.setup();
      stub({ respond: refuse(status, code) });
      renderDialog();
      await ready();
      await pickTarget(user, "Аудіоаксесуари");
      const before = { tree: treeGets, detail: detailGets };

      await user.click(
        screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
      );

      expect(await screen.findByRole("alert")).toHaveTextContent(text);
      await waitFor(() => {
        expect(treeGets).toBeGreaterThan(before.tree);
        expect(detailGets).toBeGreaterThan(before.detail);
      });
      // The refetch landed and nothing was reset under the operator.
      expect(targetBox()).toHaveValue(AUDIO_PATH);
      expect(screen.getByRole("alert")).toHaveTextContent(text);
      expect(screen.getByRole("radio", { name: d.modeExisting })).toBeChecked();
    },
  );

  it("a refusal that cannot be stale does not re-read anything", async () => {
    const user = userEvent.setup();
    stub({ respond: refuse(403, "Forbidden") });
    renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    const before = { tree: treeGets, detail: detailGets };

    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );
    await screen.findByRole("alert");
    expect({ tree: treeGets, detail: detailGets }).toEqual(before);
  });

  it("404 in «Створити нову» says the chosen PARENT is gone, keeping the name", async () => {
    const user = userEvent.setup();
    stub({ respond: refuse(404, "CATEGORY_MOVE_TARGET_NOT_FOUND") });
    renderDialog();
    await ready();
    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.type(
      screen.getByRole("textbox", { name: /Назва нової/ }),
      "Аудіо",
    );
    await user.click(screen.getByRole("combobox", { name: d.newParent }));
    await user.click(
      within(await screen.findByRole("listbox")).getByRole("option", {
        name: "Аксесуари",
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(d.errorTitle);
    expect(alert).toHaveTextContent(d.errorParentGone);
    expect(alert).not.toHaveTextContent(d.errorTargetGone);
    expect(screen.getByRole("textbox", { name: /Назва нової/ })).toHaveValue(
      "Аудіо",
    );
    expect(screen.getByRole("radio", { name: d.modeNew })).toBeChecked();
  });

  it.each(cases)("%s → its own text", async (_label, status, code, text) => {
    const user = userEvent.setup();
    stub({
      respond: () =>
        HttpResponse.json(
          { statusCode: status, error: code, message: "refused" },
          { status },
        ),
    });
    const { onDeleted } = renderDialog();
    await ready();
    await pickTarget(user, "Аудіоаксесуари");
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(d.errorTitle);
    expect(alert).toHaveTextContent(text);
    expect(onDeleted).not.toHaveBeenCalled();
    expect(successToast).not.toHaveBeenCalled();
    // Still open, the choice untouched.
    expect(dialog()).toBeInTheDocument();
    await waitFor(() => expect(targetBox()).toHaveValue(AUDIO_PATH));
  });

  it("409 slug conflict names the address and keeps the typed name", async () => {
    const user = userEvent.setup();
    stub({
      respond: () =>
        HttpResponse.json(
          {
            statusCode: 409,
            error: "CATEGORY_SLUG_CONFLICT",
            message: "taken",
          },
          { status: 409 },
        ),
    });
    renderDialog();
    await ready();
    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.type(
      screen.getByRole("textbox", { name: /Назва нової/ }),
      "Аудіо",
    );
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    // TASK-1984 Rule 6b: under the name it is about, not in the box.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(d.errorSlugConflict("audio"));
    expect(alert).not.toHaveTextContent(d.errorTitle);
    const name = screen.getByRole("textbox", { name: /Назва нової/ });
    expect(name).toHaveValue("Аудіо");
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name.getAttribute("aria-describedby")).toContain(alert.id);
  });

  it("a server 400 on the new name lands under the field (TASK-1984)", async () => {
    const user = userEvent.setup();
    stub({
      respond: () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: "Bad Request",
            message: ["moveToNew.name must be at most 255 characters"],
            fieldErrors: [{ field: "moveToNew.name", constraint: "maxLength" }],
          },
          { status: 400 },
        ),
    });
    renderDialog();
    await ready();
    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.type(
      screen.getByRole("textbox", { name: /Назва нової/ }),
      "Аудіо",
    );
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(dict.forms.tooLong);
    expect(screen.queryByText(d.errorTitle)).not.toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: /Назва нової/ }),
    ).toHaveAttribute("aria-invalid", "true");
  });

  it("a server 400 on the new parent is shown under the parent field (TASK-1984)", async () => {
    const user = userEvent.setup();
    stub({
      respond: () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: "Bad Request",
            message: ["moveToNew.parentId must be a UUID"],
            fieldErrors: [
              { field: "moveToNew.parentId", constraint: "isUuid" },
            ],
          },
          { status: 400 },
        ),
    });
    renderDialog();
    await ready();
    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.type(
      screen.getByRole("textbox", { name: /Назва нової/ }),
      "Аудіо",
    );
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    // Placed on the field, so the box stays away — and the message is
    // rendered, not set on a field nobody can see.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(dict.forms.invalid);
    expect(screen.queryByText(d.errorTitle)).not.toBeInTheDocument();
    const parent = screen.getByRole("combobox", { name: d.newParent });
    expect(parent).toHaveAttribute("aria-invalid", "true");
    expect(parent.getAttribute("aria-describedby")).toContain(alert.id);
  });

  it("403 in «Створити нову» says the write permission is missing", async () => {
    const user = userEvent.setup();
    stub({
      respond: () =>
        HttpResponse.json(
          { statusCode: 403, error: "Forbidden", message: "no" },
          { status: 403 },
        ),
    });
    renderDialog();
    await ready();
    await user.click(screen.getByRole("radio", { name: d.modeNew }));
    await user.type(
      screen.getByRole("textbox", { name: /Назва нової/ }),
      "Аудіо",
    );
    await user.click(
      screen.getByRole("button", { name: "Видалити й перенести 15 товарів" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      d.errorForbiddenNew,
    );
  });
});
