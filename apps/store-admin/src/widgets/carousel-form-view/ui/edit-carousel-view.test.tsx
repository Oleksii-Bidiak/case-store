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
import { PERM } from "@/entities/permission";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { EditCarouselView } from "./edit-carousel-view";

const push = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: jest.fn() }),
  usePathname: () => "/carousels/c1/edit",
}));

beforeEach(() => push.mockReset());

const carouselId = "11111111-2222-3333-4444-555555555555";
const c = dict.carouselItems;
const f = dict.carouselForm;

function carousel(source: string, status = "PUBLISHED") {
  return {
    id: carouselId,
    title: "Популярне",
    source,
    categoryId: null,
    itemLimit: 12,
    sortOrder: 0,
    status,
    publishedAt: "2026-07-01T00:00:00.000Z",
    scheduledAt: null,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

const ITEMS = [
  {
    id: "i1",
    productId: "p1",
    sortOrder: 0,
    product: {
      id: "p1",
      name: "iPhone 16 Pro 128",
      imageUrl: null,
      price: "54999.00",
      isActive: true,
    },
  },
  {
    id: "i2",
    productId: "p2",
    sortOrder: 1,
    product: {
      id: "p2",
      name: "iPhone 16 Pro 256",
      imageUrl: null,
      price: "59999.00",
      isActive: true,
    },
  },
];

const ITEMS_V1 = "1".repeat(64);
const ITEMS_V2 = "2".repeat(64);

/** Stub the carousel and its items; capture every write. */
function stubCarousel(source: string, status = "PUBLISHED") {
  const writes: { kind: string; body: unknown }[] = [];
  server.use(
    http.get(`*/api/admin/carousels/${carouselId}`, () =>
      HttpResponse.json({ data: carousel(source, status) }),
    ),
    http.get(`*/api/admin/carousels/${carouselId}/items`, () =>
      HttpResponse.json({
        data: source === "MANUAL" ? ITEMS : [],
        meta: { version: ITEMS_V1 },
      }),
    ),
    http.put(`*/api/admin/carousels/${carouselId}`, async ({ request }) => {
      writes.push({ kind: "carousel", body: await request.json() });
      return HttpResponse.json({ data: carousel(source, status) });
    }),
    http.put(
      `*/api/admin/carousels/${carouselId}/items`,
      async ({ request }) => {
        writes.push({ kind: "items", body: await request.json() });
        return HttpResponse.json({ data: ITEMS, meta: { version: ITEMS_V2 } });
      },
    ),
  );
  return writes;
}

const chooseSource = (value: keyof typeof f.sourceOptions) =>
  userEvent.click(
    within(screen.getByRole("radiogroup", { name: f.source })).getByRole(
      "radio",
      { name: f.sourceOptions[value] },
    ),
  );

/**
 * AD-CNT-25 (TASK-429): a non-MANUAL carousel used to render NOTHING where the
 * item picker sits, and operators reported that as "reordering is broken". The
 * screen must still explain itself when there is no live preview to show.
 */
describe("EditCarouselView — items section for an automatic source (AD-CNT-25)", () => {
  it("explains that the order is automatic instead of showing an empty space", async () => {
    stubCarousel("BESTSELLING", "DRAFT");
    renderWithProviders(<EditCarouselView carouselId={carouselId} />, {
      auth: { permissions: [PERM.carouselsWrite] },
    });

    expect(await screen.findByText(c.autoHeading)).toBeInTheDocument();
    // Names the source that is actually in charge…
    expect(
      screen.getByText(c.autoHint(f.sourceOptions.BESTSELLING)),
    ).toBeInTheDocument();
    // …and the single action that brings the picker back.
    expect(screen.getByText(c.autoSwitchHint)).toBeInTheDocument();
    // The real picker is NOT mounted — no dead search box.
    expect(
      screen.queryByPlaceholderText(c.searchPlaceholder),
    ).not.toBeInTheDocument();
  });

  it("shows the real picker for a MANUAL carousel, with its saved list", async () => {
    stubCarousel("MANUAL");
    renderWithProviders(<EditCarouselView carouselId={carouselId} />, {
      auth: { permissions: [PERM.carouselsWrite] },
    });

    expect(
      await screen.findByPlaceholderText(c.searchPlaceholder),
    ).toBeInTheDocument();
    expect(await screen.findByText("iPhone 16 Pro 128")).toBeInTheDocument();
    expect(screen.queryByText(c.autoHeading)).not.toBeInTheDocument();
  });

  it("swaps the notice for the picker the moment the source flips to MANUAL", async () => {
    stubCarousel("NEWEST", "DRAFT");
    renderWithProviders(<EditCarouselView carouselId={carouselId} />, {
      auth: { permissions: [PERM.carouselsWrite] },
    });

    expect(await screen.findByText(c.autoHeading)).toBeInTheDocument();

    await chooseSource("MANUAL");

    // The gate is on the LIVE value, so the operator sees the list before
    // saving — «список з'явиться одразу, без збереження».
    expect(
      await screen.findByPlaceholderText(c.searchPlaceholder),
    ).toBeInTheDocument();
    expect(screen.queryByText(c.autoHeading)).not.toBeInTheDocument();
  });
});

describe("EditCarouselView — «Зараз на сайті» (КР7)", () => {
  it("shows what the site shows now for a published automatic carousel", async () => {
    stubCarousel("BESTSELLING");
    server.use(
      http.get("*/api/carousels", () =>
        HttpResponse.json({
          data: [
            {
              id: carouselId,
              title: "Популярне",
              source: "BESTSELLING",
              status: "PUBLISHED",
              sortOrder: 0,
              products: [
                { id: "a", name: "Навушники AirPods", price: "10999.00" },
                { id: "b", name: "Чохол Spigen", price: "749.00" },
              ],
            },
          ],
        }),
      ),
    );
    renderWithProviders(<EditCarouselView carouselId={carouselId} />, {
      auth: { permissions: [PERM.carouselsWrite] },
    });

    expect(await screen.findByText(f.livePreview(2))).toBeInTheDocument();
    expect(screen.getByText("Навушники AirPods")).toBeInTheDocument();
    expect(screen.getByText(c.autoSwitchHint)).toBeInTheDocument();
  });
});

describe("EditCarouselView — the list saves with the one «Зберегти» (КР5/КР6)", () => {
  it("names «Товари каруселі» as unsaved and writes the list after the carousel", async () => {
    const writes = stubCarousel("MANUAL");
    renderWithProviders(<EditCarouselView carouselId={carouselId} />, {
      auth: { permissions: [PERM.carouselsWrite] },
    });

    await screen.findByText("iPhone 16 Pro 128");
    await userEvent.click(
      screen.getByRole("button", { name: c.removeAria("iPhone 16 Pro 128") }),
    );
    expect(
      screen.getByText(dict.canon.unsavedChanges(c.heading)),
    ).toBeInTheDocument();
    // TASK-2706: the carousel is written only when its own fields changed.
    await userEvent.type(
      screen.getByRole("textbox", { name: f.title }),
      " 2026",
    );

    await userEvent.click(
      screen.getByRole("button", { name: dict.common.save }),
    );

    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[0]).toMatchObject({
      kind: "carousel",
      body: { expectedUpdatedAt: "2026-07-01T00:00:00.000Z" },
    });
    expect(writes[1]).toEqual({
      kind: "items",
      body: {
        items: [{ productId: "p2", sortOrder: 0 }],
        expectedVersion: ITEMS_V1,
      },
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith("/carousels"));
  });

  // TASK-1984 Rule 6b: a server 400 lands under the field it names, and the
  // list is not written after a refused carousel.
  it("puts a refused title under the title field", async () => {
    const writes = stubCarousel("BESTSELLING");
    server.use(
      http.put(`*/api/admin/carousels/${carouselId}`, () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: "Bad Request",
            message: "Title must be at most 255 characters",
            fieldErrors: [{ field: "title", constraint: "maxLength" }],
          },
          { status: 400 },
        ),
      ),
    );
    renderWithProviders(<EditCarouselView carouselId={carouselId} />, {
      auth: { permissions: [PERM.carouselsWrite] },
    });

    await waitFor(() =>
      expect(screen.getByLabelText(new RegExp(f.title))).toHaveValue(
        "Популярне",
      ),
    );
    await userEvent.click(
      screen.getByRole("button", { name: dict.common.save }),
    );

    expect(await screen.findByText(dict.forms.tooLong)).toBeInTheDocument();
    expect(screen.getByLabelText(new RegExp(f.title))).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(writes).toHaveLength(0);
    expect(push).not.toHaveBeenCalled();
  });

  it("«Скасувати зміни» brings the saved list back", async () => {
    stubCarousel("MANUAL");
    renderWithProviders(<EditCarouselView carouselId={carouselId} />, {
      auth: { permissions: [PERM.carouselsWrite] },
    });

    await screen.findByText("iPhone 16 Pro 128");
    await userEvent.click(
      screen.getByRole("button", { name: c.removeAria("iPhone 16 Pro 128") }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: dict.canon.discardChanges }),
    );

    expect(await screen.findByText("iPhone 16 Pro 128")).toBeInTheDocument();
  });

  it("does not rewrite an untouched list", async () => {
    const writes = stubCarousel("MANUAL");
    renderWithProviders(<EditCarouselView carouselId={carouselId} />, {
      auth: { permissions: [PERM.carouselsWrite] },
    });

    await screen.findByText("iPhone 16 Pro 128");
    await userEvent.click(
      screen.getByRole("button", { name: dict.common.save }),
    );

    await waitFor(() => expect(push).toHaveBeenCalledWith("/carousels"));
    expect(writes.map((w) => w.kind)).toEqual(["carousel"]);
  });
});

describe("EditCarouselView — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const k = dict.canon;
  const LOADED_AT = "2026-07-01T00:00:00.000Z";

  /**
   * Token-enforcing: a carousel PUT with an old `expectedUpdatedAt`, or an
   * items PUT with an old `expectedVersion`, is a 409 STALE_WRITE. Each write
   * moves only its own token.
   */
  function enforcingServer(source: string) {
    let stamp = 1;
    let listStamp = 1;
    const state = {
      carousel: carousel(source),
      items: source === "MANUAL" ? ITEMS : [],
      version: String(listStamp).repeat(64),
    };
    const puts: {
      kind: string;
      body: Record<string, unknown>;
      status: number;
    }[] = [];
    const nextAt = () => `2026-07-0${++stamp}T00:00:00.000Z`;
    server.use(
      http.get(`*/api/admin/carousels/${carouselId}`, () =>
        HttpResponse.json({ data: state.carousel }),
      ),
      http.get(`*/api/admin/carousels/${carouselId}/items`, () =>
        HttpResponse.json({
          data: state.items,
          meta: { version: state.version },
        }),
      ),
      http.put(`*/api/admin/carousels/${carouselId}`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        if (body.expectedUpdatedAt !== state.carousel.updatedAt) {
          puts.push({ kind: "carousel", body, status: 409 });
          return HttpResponse.json(
            { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
            { status: 409 },
          );
        }
        puts.push({ kind: "carousel", body, status: 200 });
        const { expectedUpdatedAt: _token, ...fields } = body;
        void _token;
        state.carousel = {
          ...state.carousel,
          ...(fields as object),
          updatedAt: nextAt(),
        };
        return HttpResponse.json({ data: state.carousel });
      }),
      http.put(
        `*/api/admin/carousels/${carouselId}/items`,
        async ({ request }) => {
          const body = (await request.json()) as {
            items: { productId: string }[];
            expectedVersion: string;
          };
          if (body.expectedVersion !== state.version) {
            puts.push({ kind: "items", body, status: 409 });
            return HttpResponse.json(
              { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
              { status: 409 },
            );
          }
          puts.push({ kind: "items", body, status: 200 });
          state.items = body.items.map((item) =>
            ITEMS.find((row) => row.productId === item.productId)!,
          );
          state.version = String(++listStamp).repeat(64);
          return HttpResponse.json({
            data: state.items,
            meta: { version: state.version },
          });
        },
      ),
    );
    return {
      puts,
      colleagueSavesCarousel: (fields: Partial<typeof state.carousel>) => {
        state.carousel = { ...state.carousel, ...fields, updatedAt: nextAt() };
      },
      colleagueSavesItems: (items: typeof ITEMS) => {
        state.items = items;
        state.version = String(++listStamp).repeat(64);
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
        <EditCarouselView carouselId={carouselId} />
      </UnsavedChangesProvider>,
      { auth: { permissions: [PERM.carouselsWrite] } },
    );
    await waitFor(() => expect(titleInput()).toHaveValue("Популярне"));
  }

  const titleInput = () => screen.getByRole("textbox", { name: f.title });
  const limitInput = () =>
    screen.getByRole("spinbutton", { name: f.itemLimit });
  const saveButton = () =>
    screen.getByRole("button", { name: dict.common.save });
  const itemsSection = () => screen.getByRole("region", { name: c.heading });
  const removeFirst = () =>
    userEvent.click(
      screen.getByRole("button", { name: c.removeAria("iPhone 16 Pro 128") }),
    );

  it("a stale carousel save: the panel in the bar, the typed title kept, «Зберегти» held", async () => {
    const user = userEvent.setup();
    const { puts, colleagueSavesCarousel } = enforcingServer("BESTSELLING");
    await renderGuarded();

    colleagueSavesCarousel({ itemLimit: 8 });
    await user.type(titleInput(), " 2026");
    await user.click(saveButton());

    expect(await screen.findByText(k.staleWriteTitle)).toBeInTheDocument();
    expect(puts).toEqual([
      expect.objectContaining({
        status: 409,
        body: expect.objectContaining({ expectedUpdatedAt: LOADED_AT }),
      }),
    ]);
    expect(titleInput()).toHaveValue("Популярне 2026");
    expect(saveButton()).toBeDisabled();
    expect(push).not.toHaveBeenCalled();
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const user = userEvent.setup();
    const { colleagueSavesCarousel } = enforcingServer("BESTSELLING");
    await renderGuarded();

    colleagueSavesCarousel({ itemLimit: 8 });
    await user.type(titleInput(), " 2026");
    await user.click(saveButton());
    await user.click(
      await screen.findByRole("button", { name: k.staleWriteReload }),
    );

    await waitFor(() => expect(titleInput()).toHaveValue("Популярне"));
    expect(limitInput()).toHaveValue(8);
    expect(screen.queryByText(k.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched count", async () => {
    const user = userEvent.setup();
    const { puts, colleagueSavesCarousel } = enforcingServer("BESTSELLING");
    await renderGuarded();

    colleagueSavesCarousel({ itemLimit: 8 });
    await user.type(titleInput(), " 2026");
    await user.click(saveButton());
    await user.click(
      await screen.findByRole("button", { name: k.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(k.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(titleInput()).toHaveValue("Популярне 2026");
    await waitFor(() => expect(limitInput()).toHaveValue(8));

    await user.click(saveButton());

    await waitFor(() => expect(push).toHaveBeenCalledWith("/carousels"));
    expect(puts[1]).toMatchObject({
      status: 200,
      body: { title: "Популярне 2026", itemLimit: 8 },
    });
    expect(puts[1].body.expectedUpdatedAt).not.toBe(LOADED_AT);
  });

  it("a stale list: the panel only in the list's section, the carousel saved, the page stays", async () => {
    const user = userEvent.setup();
    const { puts, colleagueSavesItems } = enforcingServer("MANUAL");
    await renderGuarded();
    await screen.findByText("iPhone 16 Pro 128");

    colleagueSavesItems([ITEMS[1], ITEMS[0]]);
    await user.type(titleInput(), " 2026");
    await removeFirst();
    await user.click(saveButton());

    const title = await screen.findByText(k.staleWriteTitle);
    expect(itemsSection()).toContainElement(title);
    expect(screen.getAllByText(k.staleWriteTitle)).toHaveLength(1);
    expect(puts.map((put) => [put.kind, put.status])).toEqual([
      ["carousel", 200],
      ["items", 409],
    ]);
    expect(push).not.toHaveBeenCalled();
    // The carousel's own fields saved: the bar's «Зберегти» is not held.
    expect(saveButton()).not.toBeDisabled();

    // «Залишити мої зміни» keeps the operator's whole list; the next save
    // overwrites with the fresh version and passes. The carousel's fields
    // saved already, so only the list is written (TASK-2706).
    await user.click(
      screen.getByRole("button", { name: k.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(k.staleWriteTitle)).not.toBeInTheDocument(),
    );
    await user.click(saveButton());

    await waitFor(() => expect(push).toHaveBeenCalledWith("/carousels"));
    expect(puts.slice(2).map((put) => [put.kind, put.status])).toEqual([
      ["items", 200],
    ]);
    expect(puts[2].body.items).toEqual([{ productId: "p2", sortOrder: 0 }]);
  });

  describe("only the list changed (TASK-2706, AD-UX-34)", () => {
    /**
     * One more browser tab on the same carousel, with its own cache. Its
     * «Зберегти» targets the form by id — the FIRST tab's form in this shared
     * document — so a second tab submits its own form element directly.
     */
    async function renderTab() {
      const { container, unmount } = renderWithProviders(
        <EditCarouselView carouselId={carouselId} />,
        { auth: { permissions: [PERM.carouselsWrite] } },
      );
      const root = container as HTMLElement;
      const tab = within(root);
      await tab.findByText("iPhone 16 Pro 128");
      return { tab, form: root.querySelector("form")!, unmount };
    }

    it("writes only the list — no carousel PUT — and leaves the page", async () => {
      const user = userEvent.setup();
      const { puts } = enforcingServer("MANUAL");
      await renderGuarded();
      await screen.findByText("iPhone 16 Pro 128");

      await removeFirst();
      await user.click(saveButton());

      await waitFor(() => expect(push).toHaveBeenCalledWith("/carousels"));
      expect(puts.map((put) => [put.kind, put.status])).toEqual([
        ["items", 200],
      ]);
      expect(puts[0].body.items).toEqual([{ productId: "p2", sortOrder: 0 }]);
    });

    it("a colleague saved only the list: the panel above the list, and «Залишити мої зміни» saves my list on the first retry", async () => {
      const user = userEvent.setup();
      const { puts } = enforcingServer("MANUAL");
      const mine = await renderTab();
      const colleague = await renderTab();

      // The colleague drops the second product in the other tab and saves.
      await user.click(
        colleague.tab.getByRole("button", {
          name: c.removeAria("iPhone 16 Pro 256"),
        }),
      );
      fireEvent.submit(colleague.form);
      await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
      colleague.unmount();

      // Mine drops the first one, from the load before that save.
      await user.click(
        mine.tab.getByRole("button", {
          name: c.removeAria("iPhone 16 Pro 128"),
        }),
      );
      await user.click(
        mine.tab.getByRole("button", { name: dict.common.save }),
      );

      const title = await mine.tab.findByText(k.staleWriteTitle);
      expect(
        mine.tab.getByRole("region", { name: c.heading }),
      ).toContainElement(title);
      expect(mine.tab.getAllByText(k.staleWriteTitle)).toHaveLength(1);

      await user.click(
        mine.tab.getByRole("button", { name: k.staleWriteKeepMine }),
      );
      await waitFor(() =>
        expect(mine.tab.queryByText(k.staleWriteTitle)).not.toBeInTheDocument(),
      );
      await user.click(
        mine.tab.getByRole("button", { name: dict.common.save }),
      );

      await waitFor(() => expect(push).toHaveBeenCalledTimes(2));
      expect(puts.map((put) => [put.kind, put.status])).toEqual([
        ["items", 200],
        ["items", 409],
        ["items", 200],
      ]);
      // My whole list — no merge with the colleague's.
      expect(puts[2].body.items).toEqual([{ productId: "p2", sortOrder: 0 }]);
      expect(mine.tab.queryByText(k.staleWriteTitle)).not.toBeInTheDocument();
    });
  });

  it("saves the fields AND the list from one load — both pass, and so does the next save (no self-409)", async () => {
    const user = userEvent.setup();
    const { puts } = enforcingServer("MANUAL");
    await renderGuarded();
    await screen.findByText("iPhone 16 Pro 128");

    await user.type(titleInput(), " 2026");
    await removeFirst();
    await user.click(saveButton());
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(puts.map((put) => [put.kind, put.status])).toEqual([
      ["carousel", 200],
      ["items", 200],
    ]);

    // The page stays mounted here (the router is a mock): a second edit of
    // both must carry the tokens the first save produced.
    await waitFor(() => expect(titleInput()).toHaveValue("Популярне 2026"));
    await user.type(titleInput(), "!");
    await user.click(
      screen.getByRole("button", { name: c.removeAria("iPhone 16 Pro 256") }),
    );
    await user.click(saveButton());

    await waitFor(() => expect(push).toHaveBeenCalledTimes(2));
    expect(puts.map((put) => [put.kind, put.status])).toEqual([
      ["carousel", 200],
      ["items", 200],
      ["carousel", 200],
      ["items", 200],
    ]);
    expect(screen.queryByText(k.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("asks before the menu drops a draft — the fields or the list — and lets a clean or just-saved page go", async () => {
    const user = userEvent.setup();
    enforcingServer("MANUAL");
    await renderGuarded();
    await screen.findByText("iPhone 16 Pro 128");

    // Clean: the link goes through unasked.
    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(screen.queryByText(k.unsavedLeaveTitle)).not.toBeInTheDocument();

    // A field edit asks.
    await user.type(titleInput(), " 2026");
    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(await screen.findByText(k.unsavedLeaveTitle)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: k.unsavedLeaveStay }));
    await waitFor(() =>
      expect(screen.queryByText(k.unsavedLeaveTitle)).not.toBeInTheDocument(),
    );

    // Discarded, then a list-only edit asks too.
    await user.click(
      screen.getByRole("button", { name: dict.canon.discardChanges }),
    );
    await waitFor(() => expect(titleInput()).toHaveValue("Популярне"));
    await removeFirst();
    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(await screen.findByText(k.unsavedLeaveTitle)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: k.unsavedLeaveStay }));
    await waitFor(() =>
      expect(screen.queryByText(k.unsavedLeaveTitle)).not.toBeInTheDocument(),
    );

    // Saved: clean again, the link goes unasked.
    await user.click(saveButton());
    await waitFor(() => expect(push).toHaveBeenCalledWith("/carousels"));
    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(screen.queryByText(k.unsavedLeaveTitle)).not.toBeInTheDocument();
  });
});

describe("EditCarouselView — header «⋯» (КР5)", () => {
  it("names the carousel and keeps «Дублювати» / «Видалити…» in «⋯»", async () => {
    stubCarousel("BESTSELLING", "DRAFT");
    const deleted: string[] = [];
    server.use(
      http.delete("*/api/admin/carousels/:id", ({ params }) => {
        deleted.push(String(params.id));
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderWithProviders(<EditCarouselView carouselId={carouselId} />, {
      auth: { permissions: [PERM.carouselsWrite] },
    });

    expect(
      await screen.findByRole("heading", { name: "Популярне" }),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", {
        name: dict.common.registry.rowActionsAria("Популярне"),
      }),
    );
    expect(
      await screen.findByRole("menuitem", { name: dict.carousels.duplicate }),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("menuitem", { name: dict.carousels.deleteAction }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText(dict.carousels.deleteDescription("Популярне")),
    ).toBeInTheDocument();
    await userEvent.click(
      within(dialog).getByRole("button", {
        name: dict.carousels.deleteConfirmLabel,
      }),
    );

    await waitFor(() => expect(deleted).toEqual([carouselId]));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/carousels"));
  });

  it("offers no «⋯» without carousels:write", async () => {
    stubCarousel("BESTSELLING", "DRAFT");
    renderWithProviders(<EditCarouselView carouselId={carouselId} />);

    await screen.findByRole("heading", { name: "Популярне" });
    expect(
      screen.queryByRole("button", {
        name: dict.common.registry.rowActionsAria("Популярне"),
      }),
    ).not.toBeInTheDocument();
  });

  it("is the read-only template with carousels:read alone (TASK-667)", async () => {
    const writes = stubCarousel("MANUAL", "DRAFT");
    renderWithProviders(<EditCarouselView carouselId={carouselId} />, {
      auth: { permissions: [PERM.carouselsRead] },
    });

    expect(
      await screen.findByText(dict.readOnlyView.notices.carousels),
    ).toBeInTheDocument();
    for (const title of [f.sectionMain, f.source, c.heading, f.status]) {
      expect(screen.getByRole("region", { name: title })).toBeInTheDocument();
    }
    // The saved list in its order, as text — no picker, no search box.
    const list = await screen.findAllByRole("listitem");
    expect(list.map((item) => item.textContent)).toEqual([
      "iPhone 16 Pro 128",
      "iPhone 16 Pro 256",
    ]);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: dict.common.save }),
    ).not.toBeInTheDocument();
    expect(writes).toHaveLength(0);
  });
});
