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
import { toast } from "@/shared/ui/toast";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { AttributeDefinitionEditor } from "./attribute-definition-editor";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => "/categories/c1/edit",
}));

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

const LOADED_AT = "2026-06-01T09:00:00.000Z";

const d = dict.attributeDefinitions;
const CATEGORY_ID = "11111111-1111-4111-8111-111111111111";

function def(
  id: string,
  label: string,
  type: "TEXT" | "NUMBER" | "BOOLEAN" | "SELECT",
  extra: { options?: string[]; isFilterable?: boolean; unit?: string } = {},
) {
  return {
    id,
    categoryId: CATEGORY_ID,
    key: label.toLowerCase(),
    label,
    type,
    unit: extra.unit ?? null,
    options: extra.options ?? [],
    isFilterable: extra.isFilterable ?? false,
    sortOrder: 0,
    updatedAt: LOADED_AT,
  };
}

const OWN = [
  def("d1", "Колір", "SELECT", {
    options: ["Чорний", "Білий", "Синій", "Червоний", "Зелений"],
    isFilterable: true,
  }),
  def("d2", "MagSafe", "BOOLEAN", { isFilterable: true }),
  def("d3", "Захист", "TEXT"),
  def("d4", "Вага", "NUMBER", { unit: "г" }),
];

function arrange({
  own = OWN,
  effective = OWN,
  limit = 6,
}: {
  own?: ReturnType<typeof def>[];
  effective?: ReturnType<typeof def>[];
  limit?: number;
} = {}) {
  const calls = { reorder: [] as unknown[], deleted: [] as string[] };
  server.use(
    http.get("*/api/categories/:id/attribute-definitions", () =>
      HttpResponse.json({ data: own }),
    ),
    http.get("*/api/categories/:id/effective-attribute-definitions", () =>
      HttpResponse.json({ data: effective }),
    ),
    http.get("*/api/categories/:id/facet-ceiling", () =>
      HttpResponse.json({ data: { limit, categories: [] } }),
    ),
    http.patch(
      "*/api/categories/:id/attribute-definitions/reorder",
      async ({ request }) => {
        calls.reorder.push(await request.json());
        return HttpResponse.json({ data: own });
      },
    ),
    http.delete("*/api/attribute-definitions/:id", ({ params }) => {
      calls.deleted.push(String(params.id));
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return calls;
}

const rowOf = async (label: string) =>
  (await screen.findByText(label)).closest("li") as HTMLElement;

describe("AttributeDefinitionEditor — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const c = dict.canon;
  const FRESH_AT = "2026-06-02T12:00:00.000Z";
  // A key the schema accepts — the form re-validates it on every save.
  const WEIGHT = {
    ...def("d4", "Вага", "NUMBER", { unit: "г" }),
    key: "weight",
  };

  /**
   * GET serves `served.list`; a PATCH with an old token is a 409, a good one
   * moves `updatedAt`. `colleague` saves the weight's unit from another tab.
   */
  function enforcingServer() {
    arrange();
    const served = { list: [WEIGHT] };
    const patches: Record<string, unknown>[] = [];
    server.use(
      http.get("*/api/categories/:id/attribute-definitions", () =>
        HttpResponse.json({ data: served.list }),
      ),
      http.patch("*/api/attribute-definitions/:id", async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        patches.push(body);
        const current = served.list[0];
        if (body.expectedUpdatedAt !== current.updatedAt) {
          return HttpResponse.json(
            { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
            { status: 409 },
          );
        }
        const next = {
          ...current,
          label: String(body.label),
          unit: (body.unit as string | null) ?? null,
          updatedAt: `2026-06-0${patches.length + 2}T00:00:00.000Z`,
        };
        served.list = [next];
        return HttpResponse.json({ data: next });
      }),
    );
    return {
      patches,
      colleague: () => {
        served.list = [{ ...WEIGHT, unit: "кг", updatedAt: FRESH_AT }];
      },
    };
  }

  function renderGuarded() {
    renderWithProviders(
      <UnsavedChangesProvider>
        <AttributeDefinitionEditor categoryId={CATEGORY_ID} />
      </UnsavedChangesProvider>,
    );
  }

  async function openEdit(
    user: ReturnType<typeof userEvent.setup>,
    label = "Вага",
  ) {
    const row = await rowOf(label);
    await user.click(
      within(row).getByRole("button", { name: d.rowActionsAria(label) }),
    );
    await user.click(await screen.findByRole("menuitem", { name: d.edit }));
    return screen.findByRole("dialog");
  }

  const labelInput = () => screen.getByRole("textbox", { name: d.label });
  const unitInput = () => screen.getByRole("textbox", { name: d.unit });

  async function editAndSave(user: ReturnType<typeof userEvent.setup>) {
    await openEdit(user);
    await user.type(labelInput(), " нетто");
    await user.click(screen.getByRole("button", { name: d.submitUpdate }));
  }

  beforeEach(() => (toast.error as jest.Mock).mockClear());

  it("a stale save: the panel in the dialog, the typed label kept, no toast", async () => {
    const user = userEvent.setup();
    const { patches, colleague } = enforcingServer();
    renderGuarded();
    await rowOf("Вага");
    colleague();
    await editAndSave(user);

    const dialog = screen.getByRole("dialog");
    expect(
      await within(dialog).findByText(c.staleWriteTitle),
    ).toBeInTheDocument();
    expect(patches[0]).toMatchObject({ expectedUpdatedAt: LOADED_AT });
    expect(labelInput()).toHaveValue("Вага нетто");
    expect(screen.getByRole("button", { name: d.submitUpdate })).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("«Перечитати» shows the colleague's version", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer();
    renderGuarded();
    await rowOf("Вага");
    colleague();
    await editAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(labelInput()).toHaveValue("Вага"));
    expect(unitInput()).toHaveValue("кг");
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched unit", async () => {
    const user = userEvent.setup();
    const { patches, colleague } = enforcingServer();
    renderGuarded();
    await rowOf("Вага");
    colleague();
    await editAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(labelInput()).toHaveValue("Вага нетто");
    await waitFor(() => expect(unitInput()).toHaveValue("кг"));

    await user.click(screen.getByRole("button", { name: d.submitUpdate }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(patches[1]).toMatchObject({
      expectedUpdatedAt: FRESH_AT,
      label: "Вага нетто",
      unit: "кг",
    });
  });

  it("reopened right after a save, the next edit carries the version that save produced", async () => {
    const user = userEvent.setup();
    const { patches } = enforcingServer();
    renderGuarded();
    await rowOf("Вага");
    await editAndSave(user);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    await openEdit(user, "Вага нетто");
    await user.type(labelInput(), "!");
    await user.click(screen.getByRole("button", { name: d.submitUpdate }));

    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toMatchObject({
      expectedUpdatedAt: "2026-06-03T00:00:00.000Z",
    });
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("closing with an unsaved edit asks first — editing and adding alike; a clean dialog closes at once", async () => {
    const user = userEvent.setup();
    enforcingServer();
    renderGuarded();
    await rowOf("Вага");

    await openEdit(user);
    await user.click(screen.getByRole("button", { name: d.cancel }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: d.add }));
    await user.type(
      await screen.findByRole("textbox", { name: d.label }),
      "Матеріал",
    );
    await user.keyboard("{Escape}");
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: c.unsavedLeaveStay }));
    await waitFor(() =>
      expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("textbox", { name: d.label })).toHaveValue(
      "Матеріал",
    );
  });
});

describe("AttributeDefinitionEditor — CategoriesProposal КТ5 (wave 198)", () => {
  it("speaks of types in the operator's words, with «у фільтрах» on facets", async () => {
    arrange();
    renderWithProviders(
      <AttributeDefinitionEditor categoryId={CATEGORY_ID} id="attrs" />,
    );

    const colour = await rowOf("Колір");
    expect(colour).toHaveTextContent(`${d.typeSelect} · 5 варіантів`);
    expect(within(colour).getByText(d.filterableBadge)).toBeInTheDocument();

    const magsafe = await rowOf("MagSafe");
    expect(magsafe).toHaveTextContent(d.typeBoolean);
    expect(within(magsafe).getByText(d.filterableBadge)).toBeInTheDocument();

    const protection = await rowOf("Захист");
    expect(protection).toHaveTextContent(d.typeTextLine);
    expect(
      within(protection).queryByText(d.filterableBadge),
    ).not.toBeInTheDocument();

    const weight = await rowOf("Вага");
    expect(weight).toHaveTextContent(`${d.typeNumberLine} · г`);

    // The raw enum is gone from the screen.
    expect(screen.queryByText(/SELECT|BOOLEAN/)).not.toBeInTheDocument();
  });

  it("is a titled section with its anchor id", async () => {
    arrange();
    renderWithProviders(
      <AttributeDefinitionEditor categoryId={CATEGORY_ID} id="attrs" />,
    );
    const section = await screen.findByRole("region", { name: d.heading });
    expect(section).toHaveAttribute("id", "attrs");
  });

  it("says «зараз N з 6» from the EFFECTIVE (own + inherited) facets", async () => {
    arrange({
      effective: [
        ...OWN,
        def("p1", "Бренд", "SELECT", { options: ["A"], isFilterable: true }),
      ],
    });
    renderWithProviders(<AttributeDefinitionEditor categoryId={CATEGORY_ID} />);

    expect(await screen.findByText(d.facetNow(3, 6))).toBeInTheDocument();
  });

  it("paints the count as a warning when the category is over the ceiling", async () => {
    const many = Array.from({ length: 7 }, (_, i) =>
      def(`f${i}`, `Фасет ${i}`, "BOOLEAN", { isFilterable: true }),
    );
    arrange({ effective: many });
    renderWithProviders(<AttributeDefinitionEditor categoryId={CATEGORY_ID} />);

    expect(await screen.findByText(d.facetNow(7, 6))).toHaveClass(
      "text-warning",
    );
  });

  it("keeps every row action in «⋯»: up, down, edit, delete", async () => {
    const calls = arrange();
    renderWithProviders(<AttributeDefinitionEditor categoryId={CATEGORY_ID} />);

    const magsafe = await rowOf("MagSafe");
    await userEvent.click(
      within(magsafe).getByRole("button", {
        name: d.rowActionsAria("MagSafe"),
      }),
    );
    expect(
      await screen.findByRole("menuitem", { name: d.moveUp }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: d.moveDown }),
    ).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: d.edit })).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: d.removeMenu }),
    ).toBeInTheDocument();

    // «Вгору» swaps MagSafe above Колір — the same reorder call as before.
    await userEvent.click(screen.getByRole("menuitem", { name: d.moveUp }));
    await waitFor(() => expect(calls.reorder).toHaveLength(1));
    expect(calls.reorder[0]).toEqual({
      orderedIds: ["d2", "d1", "d3", "d4"],
      expectedIds: ["d1", "d2", "d3", "d4"],
    });
  });

  it("a reorder refused as stale re-reads the list and says so (TASK-2606)", async () => {
    arrange();
    // A colleague already put «Вага» first.
    const fresh = [OWN[3], OWN[0], OWN[1], OWN[2]];
    let served = OWN;
    let listReads = 0;
    server.use(
      http.get("*/api/categories/:id/attribute-definitions", () => {
        listReads += 1;
        return HttpResponse.json({ data: served });
      }),
      http.patch("*/api/categories/:id/attribute-definitions/reorder", () => {
        served = fresh;
        return HttpResponse.json(
          { statusCode: 409, error: "REORDER_STALE", message: "x" },
          { status: 409 },
        );
      }),
    );
    renderWithProviders(<AttributeDefinitionEditor categoryId={CATEGORY_ID} />);

    const magsafe = await rowOf("MagSafe");
    const readsBefore = listReads;
    await userEvent.click(
      within(magsafe).getByRole("button", {
        name: d.rowActionsAria("MagSafe"),
      }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: d.moveUp }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(d.toastReorderStale),
    );
    await waitFor(() => expect(listReads).toBeGreaterThan(readsBefore));
    await waitFor(() =>
      expect(
        screen.getAllByRole("listitem").map((li) => li.textContent ?? ""),
      ).toEqual([
        expect.stringContaining("Вага"),
        expect.stringContaining("Колір"),
        expect.stringContaining("MagSafe"),
        expect.stringContaining("Захист"),
      ]),
    );
  });

  it("«Редагувати» opens the dialog with the definition", async () => {
    arrange();
    renderWithProviders(<AttributeDefinitionEditor categoryId={CATEGORY_ID} />);

    const colour = await rowOf("Колір");
    await userEvent.click(
      within(colour).getByRole("button", { name: d.rowActionsAria("Колір") }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: d.edit }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(d.editTitle)).toBeInTheDocument();
    expect(within(dialog).getByLabelText(d.label)).toHaveValue("Колір");
  });

  it("deletes only after an AlertDialog — never window.confirm", async () => {
    const calls = arrange();
    const confirmSpy = jest.spyOn(window, "confirm");
    renderWithProviders(<AttributeDefinitionEditor categoryId={CATEGORY_ID} />);

    const protection = await rowOf("Захист");
    await userEvent.click(
      within(protection).getByRole("button", {
        name: d.rowActionsAria("Захист"),
      }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: d.removeMenu }),
    );

    const alert = await screen.findByRole("alertdialog");
    expect(alert).toHaveTextContent(d.removeTitle("Захист"));
    expect(alert).toHaveTextContent(d.confirmRemove);
    expect(calls.deleted).toEqual([]);

    await userEvent.click(
      within(alert).getByRole("button", { name: d.remove }),
    );
    await waitFor(() => expect(calls.deleted).toEqual(["d3"]));
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });
});
