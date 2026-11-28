import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { CategoryAddonTemplatePicker } from "./category-addon-template-picker";
import { useCategoryAddonTemplate } from "../model/use-category-addon-template";

const d = dict.categories.addonTemplate;
const c = dict.canon;

/** The own template's version the GET serves unless a test says otherwise. */
const V1 = "1".repeat(64);

const services = [
  {
    id: "svc-warranty",
    name: "Гарантія",
    description: null,
    price: "499.00",
    isActive: true,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  },
  {
    id: "svc-insurance",
    name: "Страхування",
    description: null,
    price: "899.00",
    isActive: true,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  },
];

/**
 * Arrange the three reads the picker makes: the active catalog, the category's
 * OWN template (the checkbox state), and the RESOLVED template (the inheritance
 * note).
 */
function arrange(options: {
  ownIds?: string[];
  source?: "own" | "inherited" | "none";
  sourceCategoryName?: string | null;
}) {
  const { ownIds = [], source = "none", sourceCategoryName = null } = options;

  server.use(
    http.get("*/api/addon-services/admin/active", () =>
      HttpResponse.json({ data: services }),
    ),
    http.get("*/api/addon-services/templates/category/:categoryId", () =>
      HttpResponse.json({
        data: { addonServiceIds: ownIds, templateVersion: V1 },
      }),
    ),
    http.get(
      "*/api/addon-services/templates/category/:categoryId/resolved",
      () =>
        HttpResponse.json({
          data: {
            source,
            sourceCategoryId: sourceCategoryName ? "cat-root" : null,
            sourceCategoryName,
            addons: [],
          },
        }),
    ),
  );
}

/**
 * Wave 198 (КТ5): the picker is a SECTION of the category form now — it has
 * no button of its own; the form's one «Зберегти» calls `template.save()`.
 * The harness stands in for that bar.
 */
function Harness({ onSaved }: { onSaved?: (ok: boolean) => void }) {
  const template = useCategoryAddonTemplate("cat-1");
  return (
    <>
      <CategoryAddonTemplatePicker template={template} id="addons" />
      <span data-testid="dirty">{String(template.isDirty)}</span>
      <button
        type="button"
        onClick={() =>
          void template.save().then(
            () => onSaved?.(true),
            () => onSaved?.(false),
          )
        }
      >
        save-all
      </button>
      <button type="button" onClick={template.discard}>
        discard-all
      </button>
    </>
  );
}

describe("CategoryAddonTemplatePicker (TASK-174)", () => {
  it("lists the active catalog services with their prices in hryvnia", async () => {
    arrange({});

    renderWithProviders(<Harness />);

    expect(await screen.findByLabelText("Гарантія")).toBeInTheDocument();
    expect(screen.getByLabelText("Страхування")).toBeInTheDocument();
    // Money through the admin formatter (TASK-801), not the raw decimal.
    expect(screen.getByText("499 ₴")).toBeInTheDocument();
  });

  it("is a titled section the form index can jump to, with no save button of its own", async () => {
    arrange({});

    renderWithProviders(<Harness />);

    const section = await screen.findByRole("region", {
      name: dict.categoryForm.sectionAddons,
    });
    expect(section).toHaveAttribute("id", "addons");
    expect(
      screen.queryByRole("button", { name: /Зберегти/ }),
    ).not.toBeInTheDocument();
  });

  it("seeds the checkboxes from the category's OWN template", async () => {
    arrange({ ownIds: ["svc-insurance"], source: "own" });

    renderWithProviders(<Harness />);

    await waitFor(() =>
      expect(screen.getByLabelText("Страхування")).toBeChecked(),
    );
    expect(screen.getByLabelText("Гарантія")).not.toBeChecked();
    expect(screen.getByTestId("dirty")).toHaveTextContent("false");
  });

  it("shows the inheritance note when the category has no own template", async () => {
    arrange({ source: "inherited", sourceCategoryName: "Смартфони" });

    renderWithProviders(<Harness />);

    expect(
      await screen.findByText(d.inheritedFrom("Смартфони")),
    ).toBeInTheDocument();
  });

  it("shows the 'nobody in the chain offers anything' note", async () => {
    arrange({ source: "none" });

    renderWithProviders(<Harness />);

    expect(await screen.findByText(d.noneAnywhere)).toBeInTheDocument();
  });

  it("is dirty after a tick, clean again after «Скасувати зміни»", async () => {
    arrange({ ownIds: ["svc-warranty"], source: "own" });

    renderWithProviders(<Harness />);

    await waitFor(() =>
      expect(screen.getByLabelText("Гарантія")).toBeChecked(),
    );
    await userEvent.click(screen.getByLabelText("Страхування"));
    expect(screen.getByTestId("dirty")).toHaveTextContent("true");

    await userEvent.click(screen.getByRole("button", { name: "discard-all" }));
    expect(screen.getByTestId("dirty")).toHaveTextContent("false");
    expect(screen.getByLabelText("Страхування")).not.toBeChecked();
  });

  it("PATCHes the full replacement set when the form saves, and is clean after", async () => {
    arrange({ ownIds: ["svc-warranty"], source: "own" });
    let body: { addonServiceIds: string[] } | null = null;
    server.use(
      http.patch(
        "*/api/addon-services/templates/category/:categoryId",
        async ({ request }) => {
          body = (await request.json()) as { addonServiceIds: string[] };
          return HttpResponse.json({
            data: {
              addonServiceIds: body.addonServiceIds,
              templateVersion: "2".repeat(64),
            },
          });
        },
      ),
    );
    const onSaved = jest.fn();

    renderWithProviders(<Harness onSaved={onSaved} />);

    await waitFor(() =>
      expect(screen.getByLabelText("Гарантія")).toBeChecked(),
    );
    await userEvent.click(screen.getByLabelText("Страхування"));
    await userEvent.click(screen.getByRole("button", { name: "save-all" }));

    await waitFor(() =>
      expect(body).toEqual({
        addonServiceIds: ["svc-warranty", "svc-insurance"],
        expectedVersion: V1,
      }),
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(true));
    expect(screen.getByTestId("dirty")).toHaveTextContent("false");
    expect(screen.getByLabelText("Страхування")).toBeChecked();
  });

  it("saving with nothing checked clears the own template (empty array is a real payload)", async () => {
    arrange({ ownIds: ["svc-warranty"], source: "own" });
    let body: { addonServiceIds: string[] } | null = null;
    server.use(
      http.patch(
        "*/api/addon-services/templates/category/:categoryId",
        async ({ request }) => {
          body = (await request.json()) as { addonServiceIds: string[] };
          return HttpResponse.json({
            data: { addonServiceIds: [], templateVersion: "2".repeat(64) },
          });
        },
      ),
    );

    renderWithProviders(<Harness />);

    await waitFor(() =>
      expect(screen.getByLabelText("Гарантія")).toBeChecked(),
    );
    await userEvent.click(screen.getByLabelText("Гарантія"));

    expect(await screen.findByText(d.clearedNote)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "save-all" }));

    await waitFor(() =>
      expect(body).toEqual({ addonServiceIds: [], expectedVersion: V1 }),
    );
  });

  it("a failed save REJECTS (so the form can stop and say so) and stays dirty", async () => {
    arrange({ ownIds: [], source: "none" });
    server.use(
      http.patch("*/api/addon-services/templates/category/:categoryId", () =>
        HttpResponse.json({ message: "boom" }, { status: 500 }),
      ),
    );
    const onSaved = jest.fn();

    renderWithProviders(<Harness onSaved={onSaved} />);

    await userEvent.click(await screen.findByLabelText("Гарантія"));
    await userEvent.click(screen.getByRole("button", { name: "save-all" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(false));
    expect(screen.getByTestId("dirty")).toHaveTextContent("true");
  });
});

describe("CategoryAddonTemplatePicker — a colleague saved first (TASK-2537)", () => {
  /**
   * A server that ENFORCES the template's token: a PATCH whose
   * `expectedVersion` is not the current one is a 409 STALE_WRITE, a good one
   * moves the version and echoes it. `colleague` saves from another tab.
   */
  function enforcingServer(ownIds: string[]) {
    const state = { ids: ownIds, version: 1 };
    const bodies: { addonServiceIds: string[]; expectedVersion: string }[] = [];
    const ver = () => String(state.version).repeat(64).slice(0, 64);
    arrange({ ownIds, source: "own" });
    server.use(
      http.get("*/api/addon-services/templates/category/:categoryId", () =>
        HttpResponse.json({
          data: { addonServiceIds: state.ids, templateVersion: ver() },
        }),
      ),
      http.patch(
        "*/api/addon-services/templates/category/:categoryId",
        async ({ request }) => {
          const body = (await request.json()) as (typeof bodies)[number];
          bodies.push(body);
          if (body.expectedVersion !== ver()) {
            return HttpResponse.json(
              { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
              { status: 409 },
            );
          }
          state.ids = body.addonServiceIds;
          state.version += 1;
          return HttpResponse.json({
            data: { addonServiceIds: state.ids, templateVersion: ver() },
          });
        },
      ),
    );
    return {
      bodies,
      ver,
      colleague: (ids: string[]) => {
        state.ids = ids;
        state.version += 1;
      },
    };
  }

  const warranty = () => screen.getByLabelText("Гарантія");
  const insurance = () => screen.getByLabelText("Страхування");

  it("two saves in a row from one load: the second sends the echoed version, never a 409", async () => {
    const user = userEvent.setup();
    const { bodies } = enforcingServer([]);
    const onSaved = jest.fn();
    renderWithProviders(<Harness onSaved={onSaved} />);

    await user.click(await screen.findByLabelText("Гарантія"));
    await user.click(screen.getByRole("button", { name: "save-all" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(true));

    await user.click(insurance());
    await user.click(screen.getByRole("button", { name: "save-all" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));

    expect(onSaved).toHaveBeenLastCalledWith(true);
    expect(bodies[1]).toMatchObject({ expectedVersion: "2".repeat(64) });
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("a stale save opens the panel IN the section and keeps the ticks", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer(["svc-warranty"]);
    const onSaved = jest.fn();
    renderWithProviders(<Harness onSaved={onSaved} />);
    await waitFor(() => expect(warranty()).toBeChecked());

    colleague([]);
    await user.click(insurance());
    await user.click(screen.getByRole("button", { name: "save-all" }));

    const section = screen.getByRole("region", {
      name: dict.categoryForm.sectionAddons,
    });
    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(section).toContainElement(screen.getByText(c.staleWriteTitle));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(false));
    expect(insurance()).toBeChecked();
    expect(warranty()).toBeChecked();
  });

  it("«Перечитати» drops the draft and shows the colleague's set", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer(["svc-warranty"]);
    renderWithProviders(<Harness />);
    await waitFor(() => expect(warranty()).toBeChecked());

    colleague([]);
    await user.click(insurance());
    await user.click(screen.getByRole("button", { name: "save-all" }));
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(warranty()).not.toBeChecked());
    expect(insurance()).not.toBeChecked();
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
    expect(screen.getByTestId("dirty")).toHaveTextContent("false");
  });

  it("«Залишити мої зміни» keeps the operator's tick, follows the colleague's untouched one, and saves against the fresh version", async () => {
    const user = userEvent.setup();
    const { bodies, colleague } = enforcingServer(["svc-warranty"]);
    const onSaved = jest.fn();
    renderWithProviders(<Harness onSaved={onSaved} />);
    await waitFor(() => expect(warranty()).toBeChecked());

    // The colleague took «Гарантія» off; this operator ticked «Страхування».
    colleague([]);
    await user.click(insurance());
    await user.click(screen.getByRole("button", { name: "save-all" }));
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );

    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(insurance()).toBeChecked();
    await waitFor(() => expect(warranty()).not.toBeChecked());

    await user.click(screen.getByRole("button", { name: "save-all" }));
    await waitFor(() => expect(onSaved).toHaveBeenLastCalledWith(true));
    expect(bodies[1]).toEqual({
      addonServiceIds: ["svc-insurance"],
      expectedVersion: "2".repeat(64),
    });
  });
});
