import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { PERM } from "@/entities/permission";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { EditBrandView } from "./edit-brand-view";

const mockPush = jest.fn();
// next/navigation is unavailable under jsdom — mock the router.
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: mockPush }),
  usePathname: () => "/brands/b1/edit",
}));

const toastError = jest.fn();
jest.mock("@/shared/ui/toast", () => ({
  toast: {
    success: jest.fn(),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

beforeEach(() => {
  toastError.mockReset();
  mockPush.mockClear();
});

const BRAND_ID = "3f2b8c1e-5a4d-4e7f-9b21-0c6d8e9fa123";

const brand = {
  id: BRAND_ID,
  name: "Apple",
  slug: "apple",
  logo: null,
  isActive: true,
  createdAt: "2026-06-01T09:00:00.000Z",
  updatedAt: "2026-06-01T09:00:00.000Z",
};

function stubBrand() {
  server.use(
    http.get(`*/api/brands/admin/${BRAND_ID}`, () =>
      HttpResponse.json({ data: brand }),
    ),
  );
}

/** jsdom ships no clipboard — install one the test controls. */
function withClipboard(writeText: jest.Mock): void {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
}

afterEach(() => {
  Object.defineProperty(navigator, "clipboard", {
    value: undefined,
    configurable: true,
  });
});

/** «Технічне: ID бренду» is folded by default (БР5) — unfold it. */
async function openTechnical() {
  const section = await screen.findByRole("region", {
    name: dict.brands.technicalTitle,
  });
  await userEvent.click(
    within(section).getByRole("button", { name: dict.canon.expand }),
  );
}

describe("EditBrandView — header and side panel (БР5, БР9)", () => {
  it("names the brand in the heading with its site status and a «← Бренди» link", async () => {
    stubBrand();
    renderWithProviders(<EditBrandView brandId={BRAND_ID} />, {
      auth: { permissions: [PERM.brandsWrite] },
    });

    expect(
      await screen.findByRole("heading", { name: "Apple" }),
    ).toBeInTheDocument();
    expect(screen.getByText(dict.brands.statusActive)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: dict.brands.back }),
    ).toHaveAttribute("href", "/brands");
  });

  it("shows the product count as a link into «Товари» and when it was changed", async () => {
    stubBrand();
    server.use(
      http.get("*/api/products/admin/list", ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get("brandId")).toBe(BRAND_ID);
        return HttpResponse.json({
          data: [],
          meta: { total: 29, page: 1, limit: 1, totalPages: 29 },
        });
      }),
    );
    renderWithProviders(<EditBrandView brandId={BRAND_ID} />, {
      auth: { permissions: [PERM.brandsWrite, PERM.productsRead] },
    });

    const link = await screen.findByRole("link", { name: /29/ });
    expect(link).toHaveAttribute("href", `/products?brandId=${BRAND_ID}`);
    expect(screen.getByText(dict.brands.asideUpdated)).toBeInTheDocument();
  });

  it("is a writable form for `brands:write` and view-only without it", async () => {
    stubBrand();
    const { unmount } = renderWithProviders(
      <EditBrandView brandId={BRAND_ID} />,
      { auth: { permissions: [PERM.brandsWrite] } },
    );
    expect(
      await screen.findByRole("textbox", { name: dict.brandForm.name }),
    ).toHaveValue("Apple");
    unmount();

    stubBrand();
    renderWithProviders(<EditBrandView brandId={BRAND_ID} />);
    expect(
      await screen.findByText(dict.readOnlyView.notices.brands),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: dict.brandForm.name }),
    ).not.toBeInTheDocument();
  });
});

describe("EditBrandView — a refused save (TASK-1984)", () => {
  async function saveWith(status: number, body: Record<string, unknown>) {
    stubBrand();
    server.use(
      http.patch(`*/api/brands/${BRAND_ID}`, () =>
        HttpResponse.json({ statusCode: status, ...body }, { status }),
      ),
    );
    renderWithProviders(<EditBrandView brandId={BRAND_ID} />, {
      auth: { permissions: [PERM.brandsWrite] },
    });
    await screen.findByRole("textbox", { name: dict.brandForm.name });
    await userEvent.click(
      screen.getByRole("button", { name: dict.common.save }),
    );
  }

  it("puts a 409 slug conflict under the slug, not in a toast", async () => {
    await saveWith(409, { error: "BRAND_SLUG_CONFLICT", message: "taken" });

    const slug = screen.getByRole("textbox", { name: dict.brandForm.slug });
    await waitFor(() => expect(slug).toHaveAttribute("aria-invalid", "true"));
    expect(
      document.getElementById(
        (slug.getAttribute("aria-describedby") ?? "").split(" ")[0],
      ),
    ).toHaveTextContent(dict.brandForm.errors.slugTaken);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("puts a 400 on the logo under the logo field", async () => {
    await saveWith(400, {
      error: "Bad Request",
      message: ["logo must be an image uploaded to this store (/uploads/…)"],
      fieldErrors: [{ field: "logo", constraint: "isOwnUploadUrl" }],
    });

    expect(await screen.findByText(dict.forms.invalid)).toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("shows the server's own words when no field takes the refusal", async () => {
    await saveWith(400, { error: "Bad Request", message: "Щось не так" });

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Щось не так"));
  });
});

describe("EditBrandView — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const c = dict.canon;
  const FRESH_AT = "2026-06-02T12:00:00.000Z";

  /** GET serves `served.current`; a PATCH with an old token is a 409. */
  function enforcingServer() {
    const served = { current: brand as typeof brand };
    const patches: Record<string, unknown>[] = [];
    server.use(
      http.get(`*/api/brands/admin/${BRAND_ID}`, () =>
        HttpResponse.json({ data: served.current }),
      ),
      http.patch(`*/api/brands/${BRAND_ID}`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        patches.push(body);
        if (body.expectedUpdatedAt !== served.current.updatedAt) {
          return HttpResponse.json(
            { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
            { status: 409 },
          );
        }
        return HttpResponse.json({ data: served.current });
      }),
    );
    return {
      patches,
      // The colleague switched the brand off in another tab.
      colleague: () => {
        served.current = { ...brand, isActive: false, updatedAt: FRESH_AT };
      },
    };
  }

  function renderGuarded() {
    return renderWithProviders(
      <UnsavedChangesProvider>
        {/* A menu link; its own preventDefault keeps jsdom from navigating
            once the guard lets a clean form go. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/orders" onClick={(event) => event.preventDefault()}>
          Замовлення
        </a>
        <EditBrandView brandId={BRAND_ID} />
      </UnsavedChangesProvider>,
      { auth: { permissions: [PERM.brandsWrite] } },
    );
  }

  const nameInput = () =>
    screen.getByRole("textbox", { name: dict.brandForm.name });
  const activeSwitch = () =>
    screen.getByRole("switch", { name: dict.brandForm.active });

  async function typeAndSave(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByRole("textbox", { name: dict.brandForm.name });
    await user.type(nameInput(), " Inc");
    await user.click(screen.getByRole("button", { name: dict.common.save }));
  }

  it("shows the panel instead of a toast and keeps what was typed", async () => {
    const user = userEvent.setup();
    const { patches, colleague } = enforcingServer();
    renderGuarded();
    await screen.findByRole("textbox", { name: dict.brandForm.name });
    colleague();
    await typeAndSave(user);

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(patches[0]).toMatchObject({ expectedUpdatedAt: brand.updatedAt });
    expect(nameInput()).toHaveValue("Apple Inc");
    expect(
      screen.getByRole("button", { name: dict.common.save }),
    ).toBeDisabled();
    expect(toastError).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer();
    renderGuarded();
    await screen.findByRole("textbox", { name: dict.brandForm.name });
    colleague();
    await typeAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(nameInput()).toHaveValue("Apple"));
    expect(activeSwitch()).not.toBeChecked();
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched switch", async () => {
    const user = userEvent.setup();
    const { patches, colleague } = enforcingServer();
    renderGuarded();
    await screen.findByRole("textbox", { name: dict.brandForm.name });
    colleague();
    await typeAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(nameInput()).toHaveValue("Apple Inc");
    await waitFor(() => expect(activeSwitch()).not.toBeChecked());

    await user.click(screen.getByRole("button", { name: dict.common.save }));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/brands"));
    expect(patches[1]).toMatchObject({
      expectedUpdatedAt: FRESH_AT,
      name: "Apple Inc",
      isActive: false,
    });
  });

  it("asks before the menu drops a draft, and lets a clean form go", async () => {
    const user = userEvent.setup();
    enforcingServer();
    renderGuarded();
    await screen.findByRole("textbox", { name: dict.brandForm.name });

    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();

    await user.type(nameInput(), " Inc");
    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("EditBrandView — brand id (TASK-831)", () => {
  it("shows the brand uuid as selectable text once the brand has loaded", async () => {
    stubBrand();
    renderWithProviders(<EditBrandView brandId={BRAND_ID} />);
    await openTechnical();

    const idText = await screen.findByText(BRAND_ID);
    expect(idText).toHaveClass("select-all");
    expect(idText).toHaveClass("font-mono");
    expect(screen.getByText(dict.brands.idLabel)).toBeInTheDocument();
    // The label names a group that holds the uuid — not the <code> itself,
    // whose implicit role cannot carry a name.
    expect(
      screen.getByRole("group", { name: dict.brands.idLabel }),
    ).toContainElement(idText);
    expect(idText).not.toHaveAttribute("aria-labelledby");
  });

  it("copies the uuid to the clipboard and confirms it", async () => {
    stubBrand();
    const writeText = jest.fn().mockResolvedValue(undefined);
    withClipboard(writeText);
    renderWithProviders(<EditBrandView brandId={BRAND_ID} />);
    await openTechnical();

    await userEvent.click(
      await screen.findByRole("button", { name: dict.brands.copyIdAria }),
    );

    expect(writeText).toHaveBeenCalledWith(BRAND_ID);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        dict.brands.copyIdDone,
      ),
    );
  });

  it("says so when the browser refuses the clipboard, keeping the id visible", async () => {
    stubBrand();
    renderWithProviders(<EditBrandView brandId={BRAND_ID} />);
    await openTechnical();

    await userEvent.click(
      await screen.findByRole("button", { name: dict.brands.copyIdAria }),
    );

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        dict.brands.copyIdFailed,
      ),
    );
    expect(screen.getByText(BRAND_ID)).toBeInTheDocument();
  });

  it("renders no id row while the brand fails to load", async () => {
    server.use(
      http.get(`*/api/brands/admin/${BRAND_ID}`, () =>
        HttpResponse.json({ message: "boom" }, { status: 500 }),
      ),
    );
    renderWithProviders(<EditBrandView brandId={BRAND_ID} />);

    expect(
      await screen.findByText(dict.brands.loadOneError),
    ).toBeInTheDocument();
    expect(screen.queryByText(dict.brands.idLabel)).not.toBeInTheDocument();
  });
});
