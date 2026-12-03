/**
 * TASK-2537 / TASK-2538 on the product edit page: three tokens, one «Зберегти».
 *
 * The page writes the product's fields (`updatedAt`), its specs
 * (`specsVersion`) and its compatibility (`deviceCompatVersion`) from ONE
 * load. The stub below enforces every token the way the API does, so the
 * self-409 regression — the page refusing its own second save — fails here
 * rather than on the stand.
 */

import { http, HttpResponse } from "msw";
import {
  act,
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { WithAuth } from "@/entities/session/model/auth-context.fixture";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { dict } from "@/shared/config";
import { EditProductView } from "./edit-product-view";

// The whole sectioned form per case — the heavy-suite budget of
// `edit-product-view.test.tsx`.
jest.setTimeout(20000);

const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush }),
  usePathname: () => `/products/${PRODUCT_ID}/edit`,
}));

const toastSuccess = jest.fn();
const toastError = jest.fn();
jest.mock("@/shared/ui/toast", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

const PRODUCT_ID = "product-uuid-1";
const CATEGORY_ID = "3f0e8f9a-1111-4222-8333-444455556666";
const c = dict.canon;
const pf = dict.productForm;

const SPEC_DEF = {
  id: "def-magsafe",
  categoryId: CATEGORY_ID,
  key: "magsafe",
  label: "Підтримка MagSafe",
  type: "BOOLEAN",
  unit: null,
  options: [],
  isFilterable: true,
  sortOrder: 0,
};

const MODEL = {
  id: "m-1",
  name: "iPhone 15",
  slug: "i15",
  deviceBrandId: "b-1",
};

const hex = (n: number, digit: string) => `${digit.repeat(63)}${n}`;

interface Served {
  name: string;
  sku: string | null;
  updatedAt: string;
  specs: { definitionId: string; value: string }[];
  specsVersion: string;
  deviceModelIds: string[];
  deviceCompatVersion: string;
  attributes: Record<string, string>;
  stock: number;
}

interface Write {
  kind: "product" | "specs" | "compat";
  status: number;
  body: Record<string, unknown>;
}

/** The product as the server holds it, every write judged by its own token. */
function stubServer(initial: Partial<Served> = {}) {
  let tick = 0;
  const served: Served = {
    name: "Чохол MagSafe",
    sku: null,
    updatedAt: "2026-06-01T09:00:00.000Z",
    specs: [],
    specsVersion: hex(0, "a"),
    deviceModelIds: [],
    deviceCompatVersion: hex(0, "c"),
    attributes: {},
    stock: 10,
    ...initial,
  };
  const writes: Write[] = [];

  const entity = () => ({
    id: PRODUCT_ID,
    name: served.name,
    slug: "chohol-magsafe",
    description: null,
    price: "29.99",
    compareAtPrice: null,
    sku: served.sku,
    stock: served.stock,
    reservedQty: 0,
    physicalQty: served.stock,
    categoryId: CATEGORY_ID,
    groupId: null,
    brand: null,
    attributes: served.attributes,
    positionOrder: 0,
    isActive: false,
    metaTitle: null,
    metaDescription: null,
    specs: served.specs.map((spec) => ({
      key: "magsafe",
      label: SPEC_DEF.label,
      type: "BOOLEAN",
      unit: null,
      value: spec.value,
      isFilterable: true,
    })),
    compatibleDeviceModels: served.deviceModelIds.map((id) => ({
      id,
      name: MODEL.name,
      slug: MODEL.slug,
    })),
    specsVersion: served.specsVersion,
    deviceCompatVersion: served.deviceCompatVersion,
    groupDeviceCompatVersion: null,
    createdAt: "2026-06-01T09:00:00.000Z",
    updatedAt: served.updatedAt,
  });

  const stale = () =>
    HttpResponse.json(
      { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
      { status: 409 },
    );

  server.use(
    http.get("*/api/categories/admin/tree", () =>
      HttpResponse.json({
        data: [
          {
            id: CATEGORY_ID,
            name: "Чохли",
            slug: "chohly",
            description: null,
            image: null,
            isActive: true,
            sortOrder: 0,
            children: [],
          },
        ],
      }),
    ),
    http.get("*/api/product-groups", () => HttpResponse.json({ data: [] })),
    http.get("*/api/brands/admin/list", () =>
      HttpResponse.json({
        data: [],
        meta: { total: 0, page: 1, limit: 100, totalPages: 0 },
      }),
    ),
    http.get(
      `*/api/categories/${CATEGORY_ID}/effective-attribute-definitions`,
      () => HttpResponse.json({ data: [SPEC_DEF] }),
    ),
    http.get(`*/api/products/${PRODUCT_ID}/images`, () =>
      HttpResponse.json({ data: [] }),
    ),
    http.get(`*/api/products/${PRODUCT_ID}/publish-state`, () =>
      HttpResponse.json({ data: { blockers: [], hiddenByCategory: null } }),
    ),
    http.get(
      `*/api/addon-services/admin/resolved-for-product/${PRODUCT_ID}`,
      () => HttpResponse.json({ data: [] }),
    ),
    http.get(`*/api/addon-services/deltas/product/${PRODUCT_ID}`, () =>
      HttpResponse.json({ data: [] }),
    ),
    http.get("*/api/device-brands", () =>
      HttpResponse.json({
        data: [{ id: "b-1", name: "Apple", slug: "apple" }],
      }),
    ),
    http.get("*/api/device-models", () => HttpResponse.json({ data: [MODEL] })),
    http.get("*/api/addon-services/admin/active", () =>
      HttpResponse.json({ data: [] }),
    ),
    http.get(`*/api/products/admin/${PRODUCT_ID}`, () =>
      HttpResponse.json({ data: entity() }),
    ),
    http.put(`*/api/products/${PRODUCT_ID}`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.expectedUpdatedAt !== served.updatedAt) {
        writes.push({ kind: "product", status: 409, body });
        return stale();
      }
      // TASK-2704, as the API judges it: a stock write carries the stock the
      // form loaded (400 without it), and a moved stock is 409 STOCK_CHANGED.
      if (body.stock !== undefined && body.expectedStock === undefined) {
        writes.push({ kind: "product", status: 400, body });
        return HttpResponse.json(
          { statusCode: 400, error: "Bad Request", message: "expectedStock" },
          { status: 400 },
        );
      }
      if (body.stock !== undefined && body.expectedStock !== served.stock) {
        writes.push({ kind: "product", status: 409, body });
        return HttpResponse.json(
          {
            statusCode: 409,
            error: "STOCK_CHANGED",
            message: "The stock changed",
            currentStock: served.stock,
          },
          { status: 409 },
        );
      }
      writes.push({ kind: "product", status: 200, body });
      served.stock = (body.stock as number | undefined) ?? served.stock;
      served.name = body.name as string;
      served.sku = (body.sku as string | undefined) ?? null;
      served.attributes =
        (body.attributes as Record<string, string> | undefined) ??
        served.attributes;
      tick += 1;
      served.updatedAt = `2026-06-01T10:00:0${tick}.000Z`;
      return HttpResponse.json({ data: entity() });
    }),
    http.put(`*/api/products/${PRODUCT_ID}/specs`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      if (body.expectedVersion !== served.specsVersion) {
        writes.push({ kind: "specs", status: 409, body });
        return stale();
      }
      writes.push({ kind: "specs", status: 200, body });
      served.specs = body.specs as Served["specs"];
      tick += 1;
      served.specsVersion = hex(tick, "a");
      return HttpResponse.json({ data: entity() });
    }),
    http.put(
      `*/api/products/${PRODUCT_ID}/device-compat`,
      async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        if (body.expectedVersion !== served.deviceCompatVersion) {
          writes.push({ kind: "compat", status: 409, body });
          return stale();
        }
        writes.push({ kind: "compat", status: 200, body });
        served.deviceModelIds = body.deviceModelIds as string[];
        tick += 1;
        served.deviceCompatVersion = hex(tick, "c");
        return HttpResponse.json({ data: entity() });
      },
    ),
  );

  /** A colleague's save in another tab: the token moves, nothing else here. */
  const colleague = (change: Partial<Served>) => {
    tick += 1;
    Object.assign(served, change);
  };
  /** A customer's order (TASK-2704): the stock moves, the version does not. */
  const sale = (quantity: number) => {
    served.stock -= quantity;
  };
  return { served, writes, colleague, sale };
}

async function renderPage() {
  const user = userEvent.setup();
  const { queryClient } = renderWithProviders(
    <UnsavedChangesProvider>
      {/* A menu link; its own preventDefault keeps jsdom from navigating
          once the guard lets a clean page go. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/orders" onClick={(event) => event.preventDefault()}>
        Замовлення
      </a>
      <WithAuth isOwner>
        <EditProductView productId={PRODUCT_ID} />
      </WithAuth>
    </UnsavedChangesProvider>,
  );
  await screen.findByRole("group", { name: SPEC_DEF.label });
  await screen.findByLabelText(MODEL.name);
  await waitFor(() =>
    expect(screen.getByLabelText(pf.name)).toHaveValue("Чохол MagSafe"),
  );
  return Object.assign(user, { queryClient });
}

const nameInput = () => screen.getByLabelText(pf.name);
const skuInput = () => screen.getByLabelText(pf.sku);
const magsafe = (answer: string) =>
  within(screen.getByRole("group", { name: SPEC_DEF.label })).getByRole(
    "button",
    { name: answer },
  );
const saveButton = () => screen.getByRole("button", { name: dict.common.save });
const bar = () =>
  document.querySelector<HTMLElement>('[data-slot="form-actions-bar"]')!;
const specsSection = () => document.getElementById("product-section-specs")!;
const compatSection = () => document.getElementById("product-section-compat")!;
const pageIsClean = () =>
  waitFor(() =>
    expect(
      screen.queryByRole("button", { name: c.discardChanges }),
    ).not.toBeInTheDocument(),
  );

beforeEach(() => {
  mockPush.mockClear();
  toastSuccess.mockClear();
  toastError.mockClear();
});

describe("EditProductView — one load, three tokens (TASK-2537)", () => {
  it("saves the fields, then the specs, then the compatibility — none refuses the page's own earlier save", async () => {
    const { writes } = stubServer();
    const user = await renderPage();

    await user.type(nameInput(), " New");
    await user.click(saveButton());
    await pageIsClean();

    await user.click(magsafe(dict.productSpecs.booleanYes));
    await user.click(saveButton());
    await pageIsClean();

    await user.click(screen.getByLabelText(MODEL.name));
    await user.click(saveButton());
    await pageIsClean();

    // …and all three at once, from the state those saves left.
    await user.type(nameInput(), "!");
    await user.click(magsafe(dict.productSpecs.booleanNo));
    await user.click(screen.getByLabelText(MODEL.name));
    await user.click(saveButton());
    await pageIsClean();

    expect(writes.map((write) => `${write.kind} ${write.status}`)).toEqual([
      "product 200",
      "specs 200",
      "compat 200",
      "product 200",
      "specs 200",
      "compat 200",
    ]);
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("EditProductView — a colleague saved the product's fields (TASK-2537)", () => {
  const COLLEAGUE_AT = "2026-06-02T12:00:00.000Z";

  async function refusedSave() {
    const server = stubServer();
    const user = await renderPage();
    server.colleague({ sku: "COLLEAGUE-1", updatedAt: COLLEAGUE_AT });

    await user.type(nameInput(), " New");
    await user.click(saveButton());
    expect(
      await within(bar()).findByText(c.staleWriteTitle),
    ).toBeInTheDocument();
    return { ...server, user };
  }

  it("shows the panel in the bar, keeps what was typed, no toast", async () => {
    const { writes } = await refusedSave();

    expect(writes).toEqual([
      expect.objectContaining({ kind: "product", status: 409 }),
    ]);
    expect(nameInput()).toHaveValue("Чохол MagSafe New");
    expect(saveButton()).toBeDisabled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const { user } = await refusedSave();

    await user.click(screen.getByRole("button", { name: c.staleWriteReload }));

    await waitFor(() => expect(nameInput()).toHaveValue("Чохол MagSafe"));
    expect(skuInput()).toHaveValue("COLLEAGUE-1");
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched field", async () => {
    const { user, writes } = await refusedSave();

    await user.click(
      screen.getByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(nameInput()).toHaveValue("Чохол MagSafe New");
    await waitFor(() => expect(skuInput()).toHaveValue("COLLEAGUE-1"));

    await user.click(saveButton());

    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toMatchObject({
      kind: "product",
      status: 200,
      body: {
        expectedUpdatedAt: COLLEAGUE_AT,
        name: "Чохол MagSafe New",
        sku: "COLLEAGUE-1",
      },
    });
  });
});

describe("EditProductView — the stock edit is guarded by the stock it loaded (TASK-2704)", () => {
  const stockInput = () => screen.getByLabelText(pf.stock);

  it("a save that leaves the stock alone sends no stock — a sale meanwhile is no conflict", async () => {
    const { writes, sale } = stubServer();
    const user = await renderPage();
    sale(1);

    await user.type(nameInput(), " New");
    await user.click(saveButton());
    await pageIsClean();

    expect(writes).toEqual([
      expect.objectContaining({ kind: "product", status: 200 }),
    ]);
    expect(writes[0].body).not.toHaveProperty("stock");
    expect(writes[0].body).not.toHaveProperty("expectedStock");
    expect(toastError).not.toHaveBeenCalled();
  });

  it("a stock edit sends the new stock with the stock the form loaded", async () => {
    const { writes } = stubServer();
    const user = await renderPage();

    await user.clear(stockInput());
    await user.type(stockInput(), "7");
    await user.click(saveButton());
    await pageIsClean();

    expect(writes).toEqual([
      expect.objectContaining({
        kind: "product",
        status: 200,
        body: expect.objectContaining({ stock: 7, expectedStock: 10 }),
      }),
    ]);
  });

  it("a sale before the stock edit lands: the refusal under the field, the typed value kept, and the retry goes through", async () => {
    const { writes, sale } = stubServer();
    const user = await renderPage();
    sale(2);

    await user.clear(stockInput());
    await user.type(stockInput(), "7");
    await user.click(saveButton());

    expect(
      await screen.findByText(pf.errors.stockChanged(8)),
    ).toBeInTheDocument();
    expect(stockInput()).toHaveAttribute("aria-invalid", "true");
    expect(stockInput()).toHaveValue(7);
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();

    await user.click(saveButton());
    await pageIsClean();

    expect(writes.map((write) => `${write.kind} ${write.status}`)).toEqual([
      "product 409",
      "product 200",
    ]);
    expect(writes[1].body).toMatchObject({ stock: 7, expectedStock: 8 });
  });
});

describe("EditProductView — a colleague saved the specs (TASK-2537)", () => {
  it("shows the panel only in «Характеристики» and keeps the specs draft", async () => {
    const { writes, colleague } = stubServer();
    const user = await renderPage();
    colleague({
      specs: [{ definitionId: SPEC_DEF.id, value: "false" }],
      specsVersion: hex(9, "b"),
    });

    await user.click(magsafe(dict.productSpecs.booleanYes));
    await user.click(screen.getByLabelText(MODEL.name));
    await user.click(saveButton());

    expect(
      await within(specsSection()).findByText(c.staleWriteTitle),
    ).toBeInTheDocument();
    expect(screen.getAllByText(c.staleWriteTitle)).toHaveLength(1);
    expect(within(bar()).queryByText(c.staleWriteTitle)).toBeNull();
    expect(within(compatSection()).queryByText(c.staleWriteTitle)).toBeNull();
    // The chain stopped at the specs: the compatibility was not written.
    expect(writes.map((write) => `${write.kind} ${write.status}`)).toEqual([
      "specs 409",
    ]);
    expect(magsafe(dict.productSpecs.booleanYes)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByLabelText(MODEL.name)).toBeChecked();
    // The panel speaks; no toast and no «не вдалося» alert on top of it.
    expect(toastError).not.toHaveBeenCalled();
    expect(
      screen.queryByText(pf.saveFailed(pf.sectionSpecs, "Changed")),
    ).not.toBeInTheDocument();

    // «Залишити мої зміни» → the next save is judged by the colleague's
    // version and lands, the compatibility after it.
    await user.click(
      within(specsSection()).getByRole("button", {
        name: c.staleWriteKeepMine,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    await user.click(saveButton());
    await pageIsClean();
    expect(writes.map((write) => `${write.kind} ${write.status}`)).toEqual([
      "specs 409",
      "specs 200",
      "compat 200",
    ]);
    expect(writes[1].body).toMatchObject({ expectedVersion: hex(9, "b") });
  });
});

describe("EditProductView — leaving with unsaved edits (TASK-2538)", () => {
  const menuLink = () => screen.getByRole("link", { name: "Замовлення" });

  it("asks on a menu link while dirty — a specs edit alone counts", async () => {
    stubServer();
    const user = await renderPage();

    await user.click(magsafe(dict.productSpecs.booleanYes));
    await user.click(menuLink());

    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("lets a clean page go, and a just-saved one", async () => {
    stubServer();
    const user = await renderPage();

    await user.click(menuLink());
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();

    await user.type(nameInput(), " New");
    await user.click(saveButton());
    await pageIsClean();
    await user.click(menuLink());
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();
  });
});

describe("EditProductView — a background refetch over a draft (TASK-2540)", () => {
  const COLLEAGUE_AT = "2026-06-02T12:00:00.000Z";
  const attrKey = (n: number) => screen.getByLabelText(pf.attrKeyAria(n));
  const attrValue = (n: number) => screen.getByLabelText(pf.attrValueAria(n));

  it("keeps the typed field and the edited attributes, refreshes a pristine field, and still saves against the version the draft started from", async () => {
    const { writes, colleague } = stubServer({
      attributes: { material: "silicone", color: "black" },
    });
    const user = await renderPage();
    await waitFor(() => expect(attrKey(1)).toHaveValue("material"));

    await user.type(nameInput(), " New");
    await user.clear(attrValue(1));
    await user.type(attrValue(1), "leather");

    // A colleague's save in another tab: a field this operator did not touch,
    // and the attributes reordered with a row added.
    colleague({
      sku: "COLLEAGUE-1",
      attributes: { color: "red", material: "silicone", size: "L" },
      updatedAt: COLLEAGUE_AT,
    });
    // What a cross-tab message or a return to the tab does to the open card.
    await act(() => user.queryClient.refetchQueries({ type: "active" }));

    await waitFor(() => expect(skuInput()).toHaveValue("COLLEAGUE-1"));
    expect(nameInput()).toHaveValue("Чохол MagSafe New");
    // The draft's attributes stay exactly as the operator left them — no row
    // pairs the operator's value with the colleague's key.
    expect(attrKey(1)).toHaveValue("material");
    expect(attrValue(1)).toHaveValue("leather");
    expect(attrKey(2)).toHaveValue("color");
    expect(attrValue(2)).toHaveValue("black");
    expect(screen.queryByLabelText(pf.attrKeyAria(3))).not.toBeInTheDocument();

    await user.click(saveButton());

    expect(
      await within(bar()).findByText(c.staleWriteTitle),
    ).toBeInTheDocument();
    expect(writes).toEqual([
      expect.objectContaining({
        kind: "product",
        status: 409,
        body: expect.objectContaining({
          expectedUpdatedAt: "2026-06-01T09:00:00.000Z",
          name: "Чохол MagSafe New",
        }),
      }),
    ]);
    expect(attrValue(1)).toHaveValue("leather");

    // «Перечитати» lets the held list go: the colleague's rows, as written.
    await user.click(screen.getByRole("button", { name: c.staleWriteReload }));
    await waitFor(() => expect(attrKey(3)).toHaveValue("size"));
    expect(attrKey(1)).toHaveValue("color");
    expect(attrValue(1)).toHaveValue("red");
    expect(attrValue(2)).toHaveValue("silicone");
  });

  it("«Залишити мої зміни» then saves the operator's list as typed, and the card stays on it", async () => {
    const { writes, colleague } = stubServer({
      attributes: { material: "silicone", color: "black" },
    });
    const user = await renderPage();
    await waitFor(() => expect(attrKey(1)).toHaveValue("material"));
    await user.clear(attrValue(1));
    await user.type(attrValue(1), "leather");
    colleague({
      attributes: { color: "red", material: "silicone", size: "L" },
      updatedAt: COLLEAGUE_AT,
    });
    await act(() => user.queryClient.refetchQueries({ type: "active" }));
    await user.click(saveButton());
    await within(bar()).findByText(c.staleWriteTitle);

    await user.click(
      screen.getByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    await user.click(saveButton());
    await pageIsClean();

    expect(writes[1]).toMatchObject({
      kind: "product",
      status: 200,
      body: {
        expectedUpdatedAt: COLLEAGUE_AT,
        attributes: { material: "leather", color: "black" },
      },
    });
    expect(attrKey(1)).toHaveValue("material");
    expect(attrValue(1)).toHaveValue("leather");
    expect(attrKey(2)).toHaveValue("color");
  });

  it("re-seeds the attributes from the server while they are pristine", async () => {
    const { colleague } = stubServer({
      attributes: { material: "silicone" },
    });
    const user = await renderPage();
    await waitFor(() => expect(attrKey(1)).toHaveValue("material"));

    await user.type(nameInput(), " New");
    colleague({
      attributes: { color: "red", material: "TPU" },
      updatedAt: COLLEAGUE_AT,
    });
    await act(() => user.queryClient.refetchQueries({ type: "active" }));

    await waitFor(() => expect(attrKey(2)).toHaveValue("material"));
    expect(attrKey(1)).toHaveValue("color");
    expect(attrValue(1)).toHaveValue("red");
    expect(attrValue(2)).toHaveValue("TPU");
    expect(nameInput()).toHaveValue("Чохол MagSafe New");
  });
});

describe("EditProductView — the publish panel moves the product's version (TASK-2673)", () => {
  const TOGGLED_AT = "2026-06-01T11:00:00.000Z";
  const pp = dict.productPublish;

  /** `activate`, judged by the product's token like every other write. */
  function stubActivate(served: Served) {
    const bodies: Record<string, unknown>[] = [];
    server.use(
      http.patch(
        `*/api/products/${PRODUCT_ID}/activate`,
        async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          bodies.push(body);
          if (body.expectedUpdatedAt !== served.updatedAt) {
            return HttpResponse.json(
              { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
              { status: 409 },
            );
          }
          served.updatedAt = TOGGLED_AT;
          return HttpResponse.json({
            data: { id: PRODUCT_ID, isActive: true, updatedAt: TOGGLED_AT },
          });
        },
      ),
    );
    return bodies;
  }

  const publishButton = () => screen.getByRole("button", { name: pp.publish });

  it("the operator's own toggle with a dirty form, then «Зберегти» — no stale panel", async () => {
    const { served, writes } = stubServer();
    const toggles = stubActivate(served);
    const user = await renderPage();

    await user.type(nameInput(), " New");
    await waitFor(() => expect(publishButton()).toBeEnabled());
    await user.click(publishButton());
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(pp.toastPublished),
    );
    expect(toggles).toEqual([
      { expectedUpdatedAt: "2026-06-01T09:00:00.000Z" },
    ]);
    // The draft survives the toggle.
    expect(nameInput()).toHaveValue("Чохол MagSafe New");

    await user.click(saveButton());
    await pageIsClean();

    expect(writes).toEqual([
      expect.objectContaining({
        kind: "product",
        status: 200,
        body: expect.objectContaining({
          expectedUpdatedAt: TOGGLED_AT,
          name: "Чохол MagSafe New",
        }),
      }),
    ]);
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("a colleague's change first: the toggle toasts, the draft stays, the save opens the panel", async () => {
    const { served, writes, colleague } = stubServer();
    stubActivate(served);
    const user = await renderPage();

    await user.type(nameInput(), " New");
    colleague({ sku: "COLLEAGUE-1", updatedAt: "2026-06-02T12:00:00.000Z" });
    await waitFor(() => expect(publishButton()).toBeEnabled());
    await user.click(publishButton());

    await waitFor(() => expect(toastError).toHaveBeenCalledWith(pp.toastStale));
    // Rule 8b: the page re-read the product, the form kept the draft and
    // its own token — the colleague's version is decided in its panel.
    await waitFor(() => expect(skuInput()).toHaveValue("COLLEAGUE-1"));
    expect(nameInput()).toHaveValue("Чохол MagSafe New");

    await user.click(saveButton());
    expect(
      await within(bar()).findByText(c.staleWriteTitle),
    ).toBeInTheDocument();
    expect(writes).toEqual([
      expect.objectContaining({ kind: "product", status: 409 }),
    ]);
  });
});
