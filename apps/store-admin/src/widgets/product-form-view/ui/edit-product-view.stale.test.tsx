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
}

interface Write {
  kind: "product" | "specs" | "compat";
  status: number;
  body: Record<string, unknown>;
}

/** The product as the server holds it, every write judged by its own token. */
function stubServer() {
  let tick = 0;
  const served: Served = {
    name: "Чохол MagSafe",
    sku: null,
    updatedAt: "2026-06-01T09:00:00.000Z",
    specs: [],
    specsVersion: hex(0, "a"),
    deviceModelIds: [],
    deviceCompatVersion: hex(0, "c"),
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
    stock: 10,
    reservedQty: 0,
    physicalQty: 10,
    categoryId: CATEGORY_ID,
    groupId: null,
    brand: null,
    attributes: {},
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
      writes.push({ kind: "product", status: 200, body });
      served.name = body.name as string;
      served.sku = (body.sku as string | undefined) ?? null;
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
  return { served, writes, colleague };
}

async function renderPage() {
  const user = userEvent.setup();
  renderWithProviders(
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
  return user;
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
