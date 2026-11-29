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
import { DeviceBrandFormDialog } from "./device-brand-form-dialog";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => "/devices/brands",
}));

const d = dict.devices;
const f = dict.deviceBrandForm;

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

beforeEach(() => (toast.error as jest.Mock).mockClear());

const APPLE = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Apple",
  slug: "apple",
  isActive: true,
  sortOrder: 0,
  modelCount: 28,
  updatedAt: "2026-06-01T09:00:00.000Z",
};

describe("DeviceBrandFormDialog (ПР6)", () => {
  it("edits a brand in a dialog: title, required name, slug hint, switch, models link", () => {
    renderWithProviders(
      <DeviceBrandFormDialog open onOpenChange={() => {}} brand={APPLE} />,
    );

    const dialog = screen.getByRole("dialog", {
      name: d.brandDialogTitle("Apple"),
    });
    const name = within(dialog).getByRole("textbox", { name: f.name });
    expect(name).toHaveValue("Apple");
    expect(name).toHaveAttribute("aria-required", "true");
    expect(within(dialog).getByText(f.slugHint)).toBeInTheDocument();
    expect(
      within(dialog).getByRole("switch", { name: f.active }),
    ).toBeChecked();
    expect(
      within(dialog).getByText(d.brandDialogModels(28)),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("link", { name: d.brandDialogGoModels }),
    ).toHaveAttribute("href", `/devices/models?deviceBrandId=${APPLE.id}`);
    expect(
      within(dialog).getByRole("button", { name: dict.common.cancel }),
    ).toBeInTheDocument();
  });

  it("saves through PUT and closes", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.put(
        `*/api/admin/devices/brands/${APPLE.id}`,
        async ({ request }) => {
          bodies.push(await request.json());
          return HttpResponse.json({ data: APPLE });
        },
      ),
    );
    const onOpenChange = jest.fn();
    renderWithProviders(
      <DeviceBrandFormDialog open onOpenChange={onOpenChange} brand={APPLE} />,
    );

    await userEvent.click(screen.getByRole("switch", { name: f.active }));
    await userEvent.click(screen.getByRole("button", { name: f.submit }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({
      name: "Apple",
      isActive: false,
      expectedUpdatedAt: APPLE.updatedAt,
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("creates a new brand and shows the error under an empty name", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post("*/api/admin/devices/brands", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ data: APPLE }, { status: 201 });
      }),
    );
    renderWithProviders(<DeviceBrandFormDialog open onOpenChange={() => {}} />);

    const dialog = screen.getByRole("dialog", { name: d.createBrandHeading });
    await userEvent.click(
      within(dialog).getByRole("button", { name: f.createSubmit }),
    );
    const name = within(dialog).getByRole("textbox", { name: f.name });
    expect(
      await within(dialog).findByText(f.errors.nameRequired),
    ).toBeInTheDocument();
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(bodies).toHaveLength(0);

    await userEvent.type(name, "Google");
    await userEvent.click(
      within(dialog).getByRole("button", { name: f.createSubmit }),
    );
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ name: "Google" });
  });

  // TASK-1984 Rule 6b: one refusal, said once, under its field.
  it("puts a 409 slug conflict under the slug and stays open", async () => {
    server.use(
      http.put(`*/api/admin/devices/brands/${APPLE.id}`, () =>
        HttpResponse.json(
          {
            statusCode: 409,
            error: "DEVICE_BRAND_SLUG_CONFLICT",
            message: "A device brand with this slug already exists",
          },
          { status: 409 },
        ),
      ),
    );
    const onOpenChange = jest.fn();
    renderWithProviders(
      <DeviceBrandFormDialog open onOpenChange={onOpenChange} brand={APPLE} />,
    );

    await userEvent.click(screen.getByRole("button", { name: f.submit }));

    const slug = screen.getByRole("textbox", { name: f.slug });
    await waitFor(() => expect(slug).toHaveAttribute("aria-invalid", "true"));
    expect(screen.getByText(f.errors.slugTaken)).toHaveAttribute(
      "role",
      "alert",
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("shows a refusal no field takes in the server's own words", async () => {
    server.use(
      http.put(`*/api/admin/devices/brands/${APPLE.id}`, () =>
        HttpResponse.json(
          {
            statusCode: 409,
            error: "UNIQUE_CONSTRAINT_VIOLATION",
            message: "Такий запис уже існує",
          },
          { status: 409 },
        ),
      ),
    );
    renderWithProviders(
      <DeviceBrandFormDialog open onOpenChange={() => {}} brand={APPLE} />,
    );

    await userEvent.click(screen.getByRole("button", { name: f.submit }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Такий запис уже існує"),
    );
  });

  it("view-only: the values as text and nothing to save", () => {
    renderWithProviders(
      <DeviceBrandFormDialog
        open
        onOpenChange={() => {}}
        brand={APPLE}
        readOnly
      />,
    );
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText(dict.readOnlyView.notices.devices),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: f.submit }),
    ).not.toBeInTheDocument();
    // TASK-667: values as text — no disabled switch.
    expect(within(dialog).queryByRole("switch")).not.toBeInTheDocument();
    expect(
      within(dialog).getByText(dict.devices.statusActive),
    ).toBeInTheDocument();
    expect(
      within(dialog).getAllByRole("button", { name: dict.common.close }),
    ).not.toHaveLength(0);
  });
});

describe("DeviceBrandFormDialog — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const c = dict.canon;
  const FRESH_AT = "2026-06-02T12:00:00.000Z";

  /**
   * The grid's row stays the one the dialog opened with (`APPLE`); the
   * server moved on. GET serves `served.current`; a PUT with an old token is
   * a 409.
   */
  function enforcingServer() {
    const served = { current: APPLE as typeof APPLE };
    const puts: Record<string, unknown>[] = [];
    server.use(
      http.get(`*/api/admin/devices/brands/${APPLE.id}`, () =>
        HttpResponse.json({ data: served.current }),
      ),
      http.put(
        `*/api/admin/devices/brands/${APPLE.id}`,
        async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          puts.push(body);
          if (body.expectedUpdatedAt !== served.current.updatedAt) {
            return HttpResponse.json(
              { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
              { status: 409 },
            );
          }
          return HttpResponse.json({ data: served.current });
        },
      ),
    );
    return {
      puts,
      // The colleague switched the brand off in another tab.
      colleague: () => {
        served.current = { ...APPLE, isActive: false, updatedAt: FRESH_AT };
      },
    };
  }

  function renderGuarded(onOpenChange = jest.fn(), brand = APPLE) {
    renderWithProviders(
      <UnsavedChangesProvider>
        <DeviceBrandFormDialog open onOpenChange={onOpenChange} brand={brand} />
      </UnsavedChangesProvider>,
    );
    return onOpenChange;
  }

  const nameInput = () => screen.getByRole("textbox", { name: f.name });
  const activeSwitch = () => screen.getByRole("switch", { name: f.active });

  async function typeAndSave(user: ReturnType<typeof userEvent.setup>) {
    await user.type(nameInput(), " Inc");
    await user.click(screen.getByRole("button", { name: f.submit }));
  }

  it("shows the panel in the dialog, keeps what was typed, and stays open", async () => {
    const user = userEvent.setup();
    const { puts, colleague } = enforcingServer();
    const onOpenChange = renderGuarded();
    colleague();
    await typeAndSave(user);

    const dialog = screen.getByRole("dialog");
    expect(
      await within(dialog).findByText(c.staleWriteTitle),
    ).toBeInTheDocument();
    expect(puts[0]).toMatchObject({ expectedUpdatedAt: APPLE.updatedAt });
    expect(nameInput()).toHaveValue("Apple Inc");
    expect(screen.getByRole("button", { name: f.submit })).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer();
    renderGuarded();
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
    const { puts, colleague } = enforcingServer();
    const onOpenChange = renderGuarded();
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

    await user.click(screen.getByRole("button", { name: f.submit }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(puts[1]).toMatchObject({
      expectedUpdatedAt: FRESH_AT,
      name: "Apple Inc",
      isActive: false,
    });
  });

  it("closing with an unsaved edit asks first; a clean dialog closes at once", async () => {
    const user = userEvent.setup();
    enforcingServer();
    const onOpenChange = renderGuarded();

    await user.type(nameInput(), " Inc");
    await user.click(screen.getByRole("button", { name: dict.common.cancel }));
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: c.unsavedLeaveConfirm }),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("a clean dialog closes without asking", async () => {
    const user = userEvent.setup();
    enforcingServer();
    const onOpenChange = renderGuarded();

    await user.click(screen.getByRole("button", { name: dict.common.cancel }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();
  });
});
