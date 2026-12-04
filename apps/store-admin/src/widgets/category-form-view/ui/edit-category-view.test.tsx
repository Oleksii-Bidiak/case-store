import { http, HttpResponse } from "msw";
import {
  fireEvent,
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
  type RenderWithProvidersOptions,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict, STOREFRONT_URL } from "@/shared/config";
import { toast } from "@/shared/ui/toast";
import { getCategoryControllerGetAdminTreeQueryKey } from "@/entities/category";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { WRITES_CHANNEL_NAME } from "@/shared/lib/cross-tab-sync";
import { useCrossTabRefresh } from "@/shared/lib/use-cross-tab-refresh";
import { EditCategoryView } from "./edit-category-view";

const mockPush = jest.fn();
// next/navigation is unavailable under jsdom — mock the router.
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: mockPush }),
  usePathname: () => "/categories/c1/edit",
}));

/** The add-on template's version (TASK-2537) the stubs serve. */
const TEMPLATE_V1 = "1".repeat(64);
const TEMPLATE_V2 = "2".repeat(64);

jest.mock("@/shared/ui/toast", () => ({
  UNDO_TOAST_DURATION_MS: 10_000,
  toast: {
    success: jest.fn(),
    error: jest.fn(),
    undo: jest.fn(),
    dismiss: jest.fn(),
  },
}));

const CATEGORY_ID = "11111111-1111-4111-8111-111111111111";
const CHILD_ID = "22222222-2222-4222-8222-222222222222";

function makeCategory(
  isActive: boolean,
  texts: { description?: string; metaTitle?: string } = {},
) {
  return {
    id: CATEGORY_ID,
    name: "Чохли",
    slug: "chohly",
    description: texts.description ?? null,
    image: null,
    parentId: null,
    isActive,
    sortOrder: 0,
    metaTitle: texts.metaTitle ?? null,
    metaDescription: null,
    createdAt: "2026-06-01T09:00:00.000Z",
    updatedAt: "2026-06-01T09:00:00.000Z",
    // TASK-655: the delete dialog's preview. Empty here, so the card's delete
    // test runs the target-less variant (ДН-2.9).
    deletionImpact: {
      subcategoryCount: 0,
      productCount: 0,
      carouselCount: 0,
      carousels: [],
      deletedProductCount: 0,
    },
  };
}

function treeNode(
  id: string,
  name: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    name,
    slug: name,
    description: null,
    image: null,
    isActive: true,
    sortOrder: 0,
    metaTitle: null,
    metaDescription: null,
    updatedAt: "2026-06-01T09:00:00.000Z",
    parentId: null,
    productCount: 0,
    subtreeProductCount: 0,
    depth: 1,
    children: [],
    ...extra,
  };
}

function stubCategory(
  category: ReturnType<typeof makeCategory>,
  {
    addonStatus = 200,
    putStatus = 200,
  }: { addonStatus?: number; putStatus?: number } = {},
) {
  const calls: string[] = [];
  const putCalls: unknown[] = [];
  const addonCalls: unknown[] = [];
  server.use(
    // Parent options + header counts — the COMPLETE admin tree (TASK-291).
    http.get("*/api/categories/admin/tree", () =>
      HttpResponse.json({
        data: [
          treeNode(CATEGORY_ID, "Чохли", {
            slug: "chohly",
            isActive: category.isActive,
            productCount: 0,
            subtreeProductCount: 30,
            children: [
              treeNode(CHILD_ID, "Чохли для iPhone", {
                parentId: CATEGORY_ID,
                depth: 2,
                productCount: 30,
                subtreeProductCount: 30,
              }),
            ],
          }),
        ],
      }),
    ),
    // Characteristics section (TASK-191).
    http.get(`*/api/categories/${CATEGORY_ID}/attribute-definitions`, () =>
      HttpResponse.json({ data: [] }),
    ),
    // Add-on services section (TASK-174).
    http.get("*/api/addon-services/admin/active", () =>
      HttpResponse.json({
        data: [
          {
            id: "svc-1",
            name: "Гарантія",
            description: null,
            price: "499.00",
            isActive: true,
            createdAt: "2026-07-01T00:00:00.000Z",
            updatedAt: "2026-07-01T00:00:00.000Z",
          },
        ],
      }),
    ),
    http.get("*/api/addon-services/templates/category/:categoryId", () =>
      HttpResponse.json({
        data: { addonServiceIds: [], templateVersion: TEMPLATE_V1 },
      }),
    ),
    http.get(
      "*/api/addon-services/templates/category/:categoryId/resolved",
      () =>
        HttpResponse.json({
          data: {
            source: "none",
            sourceCategoryId: null,
            sourceCategoryName: null,
            addons: [],
          },
        }),
    ),
    http.patch(
      "*/api/addon-services/templates/category/:categoryId",
      async ({ request }) => {
        calls.push("addons");
        addonCalls.push(await request.json());
        return addonStatus === 200
          ? HttpResponse.json({
              data: {
                addonServiceIds: ["svc-1"],
                templateVersion: TEMPLATE_V2,
              },
            })
          : HttpResponse.json({ message: "boom" }, { status: addonStatus });
      },
    ),
    http.get(`*/api/admin/categories/${CATEGORY_ID}`, () =>
      HttpResponse.json({ data: category }),
    ),
    http.put(`*/api/admin/categories/${CATEGORY_ID}`, async ({ request }) => {
      calls.push("category");
      putCalls.push(await request.json());
      return putStatus === 200
        ? HttpResponse.json({ data: category })
        : HttpResponse.json({ message: "boom" }, { status: putStatus });
    }),
  );
  return { calls, putCalls, addonCalls };
}

const WRITER = { permissions: ["categories:write"] };

async function renderAndWaitForForm(
  category: ReturnType<typeof makeCategory>,
  options?: Parameters<typeof stubCategory>[1],
  auth?: RenderWithProvidersOptions["auth"],
) {
  const stubs = stubCategory(category, options);
  const { queryClient } = renderWithProviders(
    <EditCategoryView categoryId={CATEGORY_ID} />,
    // The form is the editor's — `categories:write` (TASK-1781).
    { auth: auth ?? WRITER },
  );
  await waitFor(() =>
    expect(screen.getByLabelText(dict.categoryForm.slug)).toHaveValue(
      category.slug,
    ),
  );
  return { ...stubs, queryClient };
}

const editName = () =>
  userEvent.type(
    screen.getByRole("textbox", { name: dict.categoryForm.name }),
    " нові",
  );

const submit = () =>
  userEvent.click(screen.getByRole("button", { name: dict.common.save }));

beforeEach(() => {
  mockPush.mockClear();
  (toast.success as jest.Mock).mockClear();
  (toast.error as jest.Mock).mockClear();
});

describe("EditCategoryView — slug-rename guard (TASK-285)", () => {
  let confirmSpy: jest.SpyInstance;

  beforeEach(() => {
    // Wave 198: an AlertDialog — `window.confirm` must never be reached.
    confirmSpy = jest.spyOn(window, "confirm");
  });

  afterEach(() => {
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  async function changeSlug() {
    const slugField = screen.getByLabelText(dict.categoryForm.slug);
    await userEvent.clear(slugField);
    await userEvent.type(slugField, "nova-adresa");
    await submit();
  }

  it("submits without any confirm when the slug is unchanged on an active category", async () => {
    const { putCalls } = await renderAndWaitForForm(makeCategory(true));

    await submit();

    await waitFor(() => expect(putCalls).toHaveLength(1));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("blocks the update when the admin cancels the active-slug-change dialog", async () => {
    const { putCalls } = await renderAndWaitForForm(makeCategory(true));

    await changeSlug();

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(
      dict.categories.slugChangeConfirm("chohly", "nova-adresa"),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: dict.common.cancel }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(putCalls).toHaveLength(0);
  });

  it("fires the update after the admin accepts the dialog", async () => {
    const { putCalls } = await renderAndWaitForForm(makeCategory(true));

    await changeSlug();
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: dict.categories.slugChangeConfirmAction,
      }),
    );

    await waitFor(() => expect(putCalls).toHaveLength(1));
  });

  it("never asks about a slug change on an INACTIVE category", async () => {
    const { putCalls } = await renderAndWaitForForm(makeCategory(false));

    await changeSlug();

    await waitFor(() => expect(putCalls).toHaveLength(1));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});

describe("EditCategoryView — cache invalidation (TASK-291-K)", () => {
  it("invalidates the admin-tree query after a successful save", async () => {
    const { putCalls, queryClient } = await renderAndWaitForForm(
      makeCategory(true),
    );
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");

    await submit();

    await waitFor(() => expect(putCalls).toHaveLength(1));
    // The treegrid reads the admin-tree query; a rename or a parent change made
    // through the form's kept <Select> must not leave it stale (§3.11).
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: getCategoryControllerGetAdminTreeQueryKey(),
      }),
    );
  });
});

describe("EditCategoryView — CategoriesProposal КТ5 (wave 198)", () => {
  it("heads the page with the name, the site status and the counts", async () => {
    await renderAndWaitForForm(makeCategory(true));

    expect(
      screen.getByRole("link", { name: dict.categories.back }),
    ).toHaveAttribute("href", "/categories");
    expect(
      screen.getByRole("heading", { level: 2, name: "Чохли" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(dict.categories.tree.statusShown),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByText(dict.categories.headerProducts(30, 1), {
          exact: false,
        }),
      ).toHaveTextContent("/categories/chohly"),
    );
  });

  it("offers the category on the site as a button, in a new tab (ДН-2.12)", async () => {
    await renderAndWaitForForm(makeCategory(true));

    const link = screen.getByRole("link", {
      name: dict.categories.openOnSite,
    });
    expect(link).toHaveAttribute("href", `${STOREFRONT_URL}/categories/chohly`);
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("puts every section in one form: characteristics and add-on services included", async () => {
    await renderAndWaitForForm(makeCategory(true));

    const nav = screen.getByRole("navigation", {
      name: dict.categoryForm.sectionsAria,
    });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual([
      dict.categoryForm.sectionMain,
      dict.categoryForm.sectionImage,
      dict.categoryForm.sectionAttributes,
      dict.categoryForm.sectionAddons,
      dict.categoryForm.sectionSeo,
    ]);
    // ONE save button on the page — the add-on section lost its own.
    expect(screen.getAllByRole("button", { name: /Зберегти/ })).toHaveLength(1);
  });

  it("one «Зберегти» saves the category FIRST, then the add-on services, then leaves", async () => {
    const { calls, addonCalls } = await renderAndWaitForForm(
      makeCategory(false),
    );

    // TASK-2706: the category is written only when its own fields changed.
    await editName();
    await userEvent.click(await screen.findByLabelText("Гарантія"));
    const bar = document.querySelector('[data-slot="form-actions-bar"]');
    expect(bar).toHaveTextContent(
      dict.canon.unsavedChanges(
        `${dict.categoryForm.sectionMain}, ${dict.categoryForm.sectionAddons}`,
      ),
    );

    await submit();

    await waitFor(() => expect(calls).toEqual(["category", "addons"]));
    expect(addonCalls[0]).toEqual({
      addonServiceIds: ["svc-1"],
      expectedVersion: TEMPLATE_V1,
    });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(dict.categories.toastUpdated),
    );
    expect(mockPush).toHaveBeenCalledWith("/categories");
  });

  it("does not touch the add-on services when nobody changed them", async () => {
    const { calls } = await renderAndWaitForForm(makeCategory(false));

    await submit();

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/categories"));
    expect(calls).toEqual(["category"]);
  });

  it("stops at the first failing section: the category fails → add-ons are not sent", async () => {
    const { calls } = await renderAndWaitForForm(makeCategory(false), {
      putStatus: 500,
    });

    // TASK-2706: the category is written only when its own fields changed.
    await editName();
    await userEvent.click(await screen.findByLabelText("Гарантія"));
    await submit();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        dict.categories.saveStepFailed("", dict.categoryForm.sectionMain),
      ),
    );
    expect(calls).toEqual(["category"]);
    expect(mockPush).not.toHaveBeenCalled();
  });

  // TASK-1984 Rule 6b: one refusal, said once, under its field.
  it("puts a 409 slug conflict under the slug, not in a toast", async () => {
    await renderAndWaitForForm(makeCategory(false));
    server.use(
      http.put(`*/api/admin/categories/${CATEGORY_ID}`, () =>
        HttpResponse.json(
          {
            statusCode: 409,
            error: "CATEGORY_SLUG_CONFLICT",
            message: "A category with this slug already exists",
          },
          { status: 409 },
        ),
      ),
    );

    await submit();

    const slug = screen.getByLabelText(dict.categoryForm.slug);
    await waitFor(() => expect(slug).toHaveAttribute("aria-invalid", "true"));
    expect(
      screen.getByText(dict.categoryForm.errors.slugTaken),
    ).toHaveAttribute("id", "category-slug-error");
    expect(toast.error).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("puts a 400 on the image under that field", async () => {
    await renderAndWaitForForm(makeCategory(false));
    server.use(
      http.put(`*/api/admin/categories/${CATEGORY_ID}`, () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: "Bad Request",
            message: [
              "image must be an image uploaded to this store (/uploads/…)",
            ],
            fieldErrors: [{ field: "image", constraint: "isOwnUploadUrl" }],
          },
          { status: 400 },
        ),
      ),
    );

    await submit();

    expect(await screen.findByText(dict.forms.invalid)).toHaveAttribute(
      "role",
      "alert",
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says what DID save when a later section fails, and stays on the page", async () => {
    const { calls } = await renderAndWaitForForm(makeCategory(false), {
      addonStatus: 500,
    });

    // TASK-2706: the category is written only when its own fields changed.
    await editName();
    await userEvent.click(await screen.findByLabelText("Гарантія"));
    await submit();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        dict.categories.saveStepFailed(
          dict.categoryForm.sectionMain,
          dict.categoryForm.sectionAddons,
        ),
      ),
    );
    expect(calls).toEqual(["category", "addons"]);
    expect(mockPush).not.toHaveBeenCalled();
    // The add-on edit is still on screen, still unsaved.
    expect(screen.getByLabelText("Гарантія")).toBeChecked();
  });

  it("a services-only save that fails does not claim the category saved (TASK-2706)", async () => {
    const { calls } = await renderAndWaitForForm(makeCategory(false), {
      addonStatus: 500,
    });

    await userEvent.click(await screen.findByLabelText("Гарантія"));
    await submit();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        dict.categories.saveStepFailed("", dict.categoryForm.sectionAddons),
      ),
    );
    expect(calls).toEqual(["addons"]);
  });
});

describe("EditCategoryView — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const c = dict.canon;
  const FRESH_AT = "2026-06-02T12:00:00.000Z";
  const NEXT_AT = "2026-06-03T08:00:00.000Z";

  /**
   * A server that ENFORCES both tokens, separately: the category PUT checks
   * `expectedUpdatedAt` against the category's `updatedAt`, the template
   * PATCH checks `expectedVersion` against the template's version — and
   * neither write moves the other's token. `colleague*` save from another tab.
   */
  function enforcingServer() {
    const stubs = stubCategory(makeCategory(true));
    const state = {
      category: makeCategory(true),
      template: { ids: [] as string[], version: TEMPLATE_V1 },
    };
    const puts: Record<string, unknown>[] = [];
    const patches: Record<string, unknown>[] = [];
    const stale = () =>
      HttpResponse.json(
        { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
        { status: 409 },
      );
    server.use(
      http.get(`*/api/admin/categories/${CATEGORY_ID}`, () =>
        HttpResponse.json({ data: state.category }),
      ),
      http.put(`*/api/admin/categories/${CATEGORY_ID}`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        puts.push(body);
        if (body.expectedUpdatedAt !== state.category.updatedAt) return stale();
        state.category = {
          ...state.category,
          name: String(body.name),
          updatedAt: NEXT_AT,
        };
        return HttpResponse.json({ data: state.category });
      }),
      http.get("*/api/addon-services/templates/category/:categoryId", () =>
        HttpResponse.json({
          data: {
            addonServiceIds: state.template.ids,
            templateVersion: state.template.version,
          },
        }),
      ),
      http.patch(
        "*/api/addon-services/templates/category/:categoryId",
        async ({ request }) => {
          const body = (await request.json()) as {
            addonServiceIds: string[];
            expectedVersion: string;
          };
          patches.push(body);
          if (body.expectedVersion !== state.template.version) return stale();
          state.template = { ids: body.addonServiceIds, version: TEMPLATE_V2 };
          return HttpResponse.json({
            data: {
              addonServiceIds: state.template.ids,
              templateVersion: state.template.version,
            },
          });
        },
      ),
    );
    return {
      ...stubs,
      puts,
      patches,
      colleagueSavesCategory: (fields: Partial<typeof state.category>) => {
        state.category = { ...state.category, ...fields, updatedAt: FRESH_AT };
      },
      colleagueSavesTemplate: (ids: string[]) => {
        state.template = { ids, version: "9".repeat(64) };
      },
    };
  }

  async function renderGuarded() {
    renderWithProviders(
      <UnsavedChangesProvider>
        {/* A menu link; its own preventDefault keeps jsdom from navigating
            once the guard lets a clean form go. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/orders" onClick={(event) => event.preventDefault()}>
          Замовлення
        </a>
        <EditCategoryView categoryId={CATEGORY_ID} />
      </UnsavedChangesProvider>,
      { auth: WRITER },
    );
    await waitFor(() => expect(nameInput()).toHaveValue("Чохли"));
  }

  const nameInput = () =>
    screen.getByRole("textbox", { name: dict.categoryForm.name });
  const activeSwitch = () =>
    screen.getByRole("switch", { name: dict.categoryForm.active });
  const addonsSection = () =>
    screen.getByRole("region", { name: dict.categoryForm.sectionAddons });

  it("saves the fields AND the template from one load — both pass, no panel (no self-409)", async () => {
    const user = userEvent.setup();
    const { puts, patches } = enforcingServer();
    await renderGuarded();

    await user.type(nameInput(), " нові");
    await user.click(await screen.findByLabelText("Гарантія"));
    await submit();

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/categories"));
    expect(puts).toEqual([
      expect.objectContaining({
        name: "Чохли нові",
        expectedUpdatedAt: "2026-06-01T09:00:00.000Z",
      }),
    ]);
    expect(patches).toEqual([
      { addonServiceIds: ["svc-1"], expectedVersion: TEMPLATE_V1 },
    ]);
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("a stale category save: the panel in the bar, no toast, the typed name kept", async () => {
    const user = userEvent.setup();
    const { puts, patches, colleagueSavesCategory } = enforcingServer();
    await renderGuarded();

    colleagueSavesCategory({ isActive: false });
    await user.type(nameInput(), " нові");
    await user.click(await screen.findByLabelText("Гарантія"));
    await submit();

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(addonsSection()).not.toContainElement(
      screen.getByText(c.staleWriteTitle),
    );
    expect(puts).toHaveLength(1);
    // The chain stopped at the category: the template was not sent.
    expect(patches).toHaveLength(0);
    expect(nameInput()).toHaveValue("Чохли нові");
    expect(
      screen.getByRole("button", { name: dict.common.save }),
    ).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const user = userEvent.setup();
    const { colleagueSavesCategory } = enforcingServer();
    await renderGuarded();

    colleagueSavesCategory({ isActive: false });
    await user.type(nameInput(), " нові");
    await submit();
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(nameInput()).toHaveValue("Чохли"));
    expect(activeSwitch()).not.toBeChecked();
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched switch", async () => {
    const user = userEvent.setup();
    const { puts, colleagueSavesCategory } = enforcingServer();
    await renderGuarded();

    colleagueSavesCategory({ isActive: false });
    await user.type(nameInput(), " нові");
    await submit();
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(nameInput()).toHaveValue("Чохли нові");
    await waitFor(() => expect(activeSwitch()).not.toBeChecked());

    await submit();

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/categories"));
    expect(puts[1]).toMatchObject({
      name: "Чохли нові",
      isActive: false,
      expectedUpdatedAt: FRESH_AT,
    });
  });

  it("a stale template: the panel only in the picker, the category saved, the page stays", async () => {
    const user = userEvent.setup();
    const { puts, patches, colleagueSavesTemplate } = enforcingServer();
    await renderGuarded();

    colleagueSavesTemplate(["svc-1"]);
    await user.type(nameInput(), " нові");
    await user.click(await screen.findByLabelText("Гарантія"));
    await submit();

    const title = await screen.findByText(c.staleWriteTitle);
    expect(addonsSection()).toContainElement(title);
    expect(screen.getAllByText(c.staleWriteTitle)).toHaveLength(1);
    expect(puts).toHaveLength(1);
    expect(patches).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    // The category's own fields saved: the bar's «Зберегти» is not held.
    expect(
      screen.getByRole("button", { name: dict.common.save }),
    ).not.toBeDisabled();
  });

  describe("only the add-on services changed (TASK-2706, AD-UX-29)", () => {
    /** Two services to tick, so each tab can pick a different one. */
    function twoServices() {
      server.use(
        http.get("*/api/addon-services/admin/active", () =>
          HttpResponse.json({
            data: ["Гарантія", "Захисне скло"].map((name, index) => ({
              id: `svc-${index + 1}`,
              name,
              description: null,
              price: "499.00",
              isActive: true,
              createdAt: "2026-07-01T00:00:00.000Z",
              updatedAt: "2026-07-01T00:00:00.000Z",
            })),
          }),
        ),
      );
    }

    /**
     * One more browser tab on the same card, with its own cache. Two React
     * roots repeat each other's `useId`s, so a label in the SECOND tab points
     * at the first tab's control — the second tab is driven by its own DOM.
     */
    async function renderTab() {
      const { container, unmount } = renderWithProviders(
        <EditCategoryView categoryId={CATEGORY_ID} />,
        { auth: WRITER },
      );
      const root = container as HTMLElement;
      const control = (serviceId: string) =>
        root.querySelector<HTMLInputElement>(`#addon-template-${serviceId}`);
      await waitFor(() => expect(control("svc-2")).not.toBeNull());
      const form = root.querySelector("form")!;
      return { tab: within(root), control, form, unmount };
    }

    it("writes only the template — no category PUT — and leaves the page", async () => {
      const user = userEvent.setup();
      const { puts, patches } = enforcingServer();
      await renderGuarded();

      await user.click(await screen.findByLabelText("Гарантія"));
      await submit();

      await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/categories"));
      expect(puts).toHaveLength(0);
      expect(patches).toEqual([
        { addonServiceIds: ["svc-1"], expectedVersion: TEMPLATE_V1 },
      ]);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("a colleague saved only the services: the panel in the services block, and «Залишити мої зміни» saves both ticks on the first retry", async () => {
      const user = userEvent.setup();
      const { puts, patches } = enforcingServer();
      twoServices();
      const { tab: mine } = await renderTab();
      const colleague = await renderTab();

      // The colleague ticks one service in the other tab and saves. Its
      // «Зберегти» targets `form="category-form"` — the FIRST tab's form in
      // this shared document — so its own form is submitted directly.
      await user.click(colleague.control("svc-2")!);
      fireEvent.submit(colleague.form);
      await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));
      expect(patches).toEqual([
        { addonServiceIds: ["svc-2"], expectedVersion: TEMPLATE_V1 },
      ]);
      colleague.unmount();

      // Mine ticks a different one, from the load before that save.
      await user.click(mine.getByLabelText("Гарантія"));
      await user.click(mine.getByRole("button", { name: dict.common.save }));

      const title = await mine.findByText(c.staleWriteTitle);
      expect(
        mine.getByRole("region", { name: dict.categoryForm.sectionAddons }),
      ).toContainElement(title);
      expect(mine.getAllByText(c.staleWriteTitle)).toHaveLength(1);
      expect(puts).toHaveLength(0);
      expect(toast.error).not.toHaveBeenCalled();

      await user.click(
        mine.getByRole("button", { name: c.staleWriteKeepMine }),
      );
      await waitFor(() =>
        expect(mine.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
      );
      // My tick kept, the colleague's pulled in.
      await waitFor(() =>
        expect(mine.getByLabelText("Захисне скло")).toBeChecked(),
      );
      expect(mine.getByLabelText("Гарантія")).toBeChecked();

      await user.click(mine.getByRole("button", { name: dict.common.save }));

      await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(2));
      expect(patches).toHaveLength(3);
      expect(patches[2].addonServiceIds).toEqual(
        expect.arrayContaining(["svc-1", "svc-2"]),
      );
      expect(patches[2].addonServiceIds).toHaveLength(2);
      expect(puts).toHaveLength(0);
      expect(mine.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
    });

    it("the fields and the services twice in one tab: both saves pass, no panel", async () => {
      const user = userEvent.setup();
      const { puts, patches } = enforcingServer();
      await renderGuarded();

      await user.type(nameInput(), " нові");
      await user.click(await screen.findByLabelText("Гарантія"));
      await submit();
      await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1));

      await waitFor(() => expect(nameInput()).toHaveValue("Чохли нові"));
      await user.type(nameInput(), "!");
      await user.click(screen.getByLabelText("Гарантія"));
      await submit();

      await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(2));
      expect(puts).toHaveLength(2);
      expect(puts[1]).toMatchObject({
        name: "Чохли нові!",
        expectedUpdatedAt: NEXT_AT,
      });
      expect(patches).toEqual([
        { addonServiceIds: ["svc-1"], expectedVersion: TEMPLATE_V1 },
        { addonServiceIds: [], expectedVersion: TEMPLATE_V2 },
      ]);
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
      expect(toast.error).not.toHaveBeenCalled();
    });
  });

  it("asks before the menu drops a draft — the fields or the template — and lets a clean card go", async () => {
    const user = userEvent.setup();
    enforcingServer();
    await renderGuarded();

    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();

    await user.click(await screen.findByLabelText("Гарантія"));
    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: c.unsavedLeaveStay }));
    await waitFor(() =>
      expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument(),
    );
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("EditCategoryView — «Видалити…» on the card (TASK-655, ДН-2.12)", () => {
  const dd = dict.categories.delete;

  it("has no delete button without categories:delete", async () => {
    // A writer who may not delete.
    await renderAndWaitForForm(makeCategory(true));

    expect(
      screen.queryByRole("button", { name: dd.action }),
    ).not.toBeInTheDocument();
  });

  it("deletes through the same dialog and goes back to /categories", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.delete(
        `*/api/admin/categories/${CATEGORY_ID}`,
        async ({ request }) => {
          bodies.push(await request.json());
          // TASK-1775: the delete answers with what it did.
          return HttpResponse.json({
            data: {
              targetId: null,
              movedProducts: 0,
              movedLiveProducts: 0,
              switchedCarousels: 0,
            },
          });
        },
      ),
    );
    await renderAndWaitForForm(makeCategory(true), undefined, {
      permissions: ["categories:write", "categories:delete"],
    });

    await userEvent.click(screen.getByRole("button", { name: dd.action }));
    const alert = await screen.findByRole("alertdialog");
    expect(
      within(alert).getByRole("heading", { name: dd.title("Чохли") }),
    ).toBeInTheDocument();
    await userEvent.click(
      await within(alert).findByRole("button", { name: dd.confirm }),
    );

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/categories"));
    expect(bodies).toEqual([{}]);
    expect(toast.success).toHaveBeenCalledWith(dd.toastDone("Чохли"));
  });
});

describe("EditCategoryView — categories:delete without categories:write (TASK-1781)", () => {
  const ro = dict.categories.readOnly;

  function renderDeleteOnly() {
    const reads: string[] = [];
    stubCategory(
      makeCategory(true, {
        description: "Чохли для смартфонів",
        metaTitle: "Чохли — магазин",
      }),
    );
    // The editor-only sections must not even be asked for.
    server.use(
      http.get(`*/api/categories/${CATEGORY_ID}/attribute-definitions`, () => {
        reads.push("attributes");
        return HttpResponse.json({ data: [] });
      }),
      http.get("*/api/addon-services/templates/category/:categoryId", () => {
        reads.push("addons");
        return HttpResponse.json({ data: { addonServiceIds: [] } });
      }),
    );
    renderWithProviders(<EditCategoryView categoryId={CATEGORY_ID} />, {
      auth: { permissions: ["categories:delete"] },
    });
    return { reads };
  }

  it("shows the card read-only — no form, no «Зберегти», one plain notice", async () => {
    const { reads } = renderDeleteOnly();

    expect(await screen.findByText(ro.cardNotice)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: dict.common.save }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText(dict.categoryForm.slug),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();

    // What the category is, as definitions.
    const term = (label: string) =>
      screen.getByText(label, { selector: "dt" }).nextElementSibling;
    expect(term(ro.fieldName)).toHaveTextContent("Чохли");
    expect(term(ro.fieldAddress)).toHaveTextContent("/categories/chohly");
    expect(term(ro.fieldParent)).toHaveTextContent(ro.fieldParentRoot);
    expect(term(ro.fieldDescription)).toHaveTextContent("Чохли для смартфонів");
    expect(term(ro.fieldMetaTitle)).toHaveTextContent("Чохли — магазин");
    expect(term(ro.fieldMetaDescription)).toHaveTextContent(
      dict.readOnlyView.notSet,
    );
    // TASK-667: the switch is a word, not a disabled control.
    expect(term(dict.categoryForm.active)).toHaveTextContent(
      dict.categories.tree.statusShown,
    );
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();

    expect(reads).toEqual([]);
  });

  it("categories:read alone: the generic notice — no promise of «Видалити»", async () => {
    stubCategory(makeCategory(true));
    renderWithProviders(<EditCategoryView categoryId={CATEGORY_ID} />, {
      auth: { permissions: ["categories:read"] },
    });
    expect(
      await screen.findByText(dict.readOnlyView.notices.categories),
    ).toBeInTheDocument();
    expect(screen.queryByText(ro.cardNotice)).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("keeps «Видалити» in the header", async () => {
    renderDeleteOnly();
    expect(
      await screen.findByRole("button", {
        name: dict.categories.delete.action,
      }),
    ).toBeInTheDocument();
  });
});

describe("EditCategoryView — a write in another tab (TASK-2540)", () => {
  function CrossTab() {
    useCrossTabRefresh();
    return null;
  }

  it("shows the new status once the other tab announces its write — no reload", async () => {
    const category = makeCategory(true);
    stubCategory(category);
    renderWithProviders(
      <>
        <CrossTab />
        <EditCategoryView categoryId={CATEGORY_ID} />
      </>,
      { auth: WRITER },
    );
    await waitFor(() =>
      expect(
        screen.getByRole("switch", { name: dict.categoryForm.active }),
      ).toBeChecked(),
    );
    expect(screen.getByText(dict.categories.tree.statusShown)).toBeVisible();

    // The other tab hid it in bulk, and its MutationCache posted.
    category.isActive = false;
    const otherTab = new BroadcastChannel(WRITES_CHANNEL_NAME);
    otherTab.postMessage({ type: "written", at: Date.now() });
    otherTab.close();

    await waitFor(() =>
      expect(
        screen.getByText(dict.categories.tree.statusHidden),
      ).toBeInTheDocument(),
    );
    expect(
      screen.getByRole("switch", { name: dict.categoryForm.active }),
    ).not.toBeChecked();
  });
});
