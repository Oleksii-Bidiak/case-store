import { http, HttpResponse, delay } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { DeliverySettingsView } from "./delivery-settings-view";

const t = dict.deliverySettings;
const f = dict.deliverySettingsForm;
const c = dict.canon;

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: mockPush }),
  usePathname: () => "/settings/delivery",
}));

const toastError = jest.fn();
jest.mock("@/shared/ui/toast", () => ({
  toast: {
    success: jest.fn(),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

function settingsResponse() {
  return {
    data: {
      senderCityRef: null,
      senderCityName: null,
      senderWarehouseRef: null,
      defaultWeightKg: 0.5,
      npEnabled: true,
      pickupEnabled: true,
      courierEnabled: false,
      otherEnabled: true,
      courierCityName: null,
      courierPrice: "0.00",
      courierFreeFrom: null,
      updatedAt: "2026-10-01T00:00:00.000Z",
    },
  };
}

function point(id: string, isActive: boolean) {
  return {
    id,
    name: `Точка ${id}`,
    city: "Київ",
    address: "вул. Хрещатик, 1",
    phone: null,
    workingHours: null,
    mapUrl: null,
    isActive,
    sortOrder: 0,
    ordersCount: 0,
    updatedAt: "2026-06-01T09:00:00.000Z",
  };
}

const ADMIN = { auth: { isOwner: true } };

describe("DeliverySettingsView (TASK-644)", () => {
  it("refuses a session without settings:delivery and asks for nothing (ДН-1.10)", () => {
    let requests = 0;
    server.use(
      http.get("*/api/admin/delivery-settings", () => {
        requests += 1;
        return HttpResponse.json(settingsResponse());
      }),
      http.get("*/api/admin/pickup-points", () => {
        requests += 1;
        return HttpResponse.json({ data: [] });
      }),
    );

    renderWithProviders(<DeliverySettingsView />, {
      auth: { permissions: ["settings:search"] },
    });

    expect(
      screen.getByRole("heading", { level: 2, name: t.heading }),
    ).toBeInTheDocument();
    const refusal = screen.getByRole("alert");
    expect(refusal).toHaveTextContent(t.noAccessTitle);
    expect(refusal).toHaveTextContent(t.noAccessHint);
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(requests).toBe(0);
  });

  it("shows the skeleton while the settings load (ДН-1.9)", () => {
    server.use(
      http.get("*/api/admin/delivery-settings", async () => {
        await delay("infinite");
        return HttpResponse.json(settingsResponse());
      }),
      http.get("*/api/admin/pickup-points", () =>
        HttpResponse.json({ data: [] }),
      ),
    );

    renderWithProviders(<DeliverySettingsView />, ADMIN);

    expect(screen.getByText(t.subheading)).toBeInTheDocument();
    expect(
      screen.getByTestId("delivery-settings-skeleton"),
    ).toBeInTheDocument();
  });

  it("renders the form for a manager holding settings:delivery, with the active points counted", async () => {
    server.use(
      http.get("*/api/admin/delivery-settings", () =>
        HttpResponse.json(settingsResponse()),
      ),
      http.get("*/api/admin/pickup-points", () =>
        HttpResponse.json({
          data: [point("a", true), point("b", false), point("c", true)],
        }),
      ),
    );

    renderWithProviders(<DeliverySettingsView />, {
      auth: { permissions: ["settings:delivery"] },
    });

    expect(
      await screen.findByRole("switch", { name: f.npTitle }),
    ).toBeChecked();
    expect(await screen.findByText(f.previewPickup(2))).toBeInTheDocument();
  });

  it("warns when pickup is on but no point is active, and drops pickup from the preview (ДН-1.7, TASK-645)", async () => {
    let points = [point("a", true), point("b", false)];
    server.use(
      http.get("*/api/admin/delivery-settings", () =>
        HttpResponse.json(settingsResponse()),
      ),
      http.get("*/api/admin/pickup-points", () =>
        HttpResponse.json({ data: points }),
      ),
      http.put("*/api/admin/pickup-points/:id", async ({ request, params }) => {
        const body = (await request.json()) as { isActive: boolean };
        points = points.map((p) =>
          p.id === params.id ? { ...p, isActive: body.isActive } : p,
        );
        return HttpResponse.json({
          data: points.find((p) => p.id === params.id),
        });
      }),
    );

    renderWithProviders(<DeliverySettingsView />, ADMIN);

    const preview = await screen.findByTestId("delivery-preview");
    expect(await within(preview).findByText(f.pickupTitle)).toBeInTheDocument();
    expect(screen.queryByText(f.pickupNoActive)).not.toBeInTheDocument();

    // Deactivate the only active point from its «⋯» menu.
    const pt = dict.pickupPoints;
    await userEvent.click(
      await screen.findByRole("button", { name: pt.rowActionsAria("Точка a") }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: pt.deactivate }),
    );

    // The list is refetched; the warning and the preview follow it.
    expect(await screen.findByText(f.pickupNoActive)).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(preview).queryByText(f.pickupTitle),
      ).not.toBeInTheDocument(),
    );
  });

  it("offers «Повторити» when the settings fail to load, and refetches", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/admin/delivery-settings", () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ message: "boom" }, { status: 500 })
          : HttpResponse.json(settingsResponse());
      }),
      http.get("*/api/admin/pickup-points", () =>
        HttpResponse.json({ data: [] }),
      ),
    );

    renderWithProviders(<DeliverySettingsView />, ADMIN);

    expect(await screen.findByRole("alert")).toHaveTextContent(t.loadError);
    await userEvent.click(
      screen.getByRole("button", { name: dict.canon.retry }),
    );

    expect(
      await screen.findByRole("switch", { name: f.npTitle }),
    ).toBeInTheDocument();
  });
});

describe("DeliverySettingsView — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const OPENED_AT = "2026-10-01T00:00:00.000Z";
  const FRESH_AT = "2026-10-02T12:00:00.000Z";
  const SAVED_AT = "2026-10-03T08:00:00.000Z";

  beforeEach(() => {
    toastError.mockReset();
    mockPush.mockReset();
  });

  /**
   * GET serves `served.current`. With `stale`, the first PUT is refused and
   * the row becomes the colleague's: pickup switched off, a new version.
   */
  function stubSettings({ stale }: { stale: boolean }) {
    const served = { current: settingsResponse().data };
    const putCalls: Record<string, unknown>[] = [];
    server.use(
      http.get("*/api/admin/delivery-settings", () =>
        HttpResponse.json({ data: served.current }),
      ),
      http.get("*/api/admin/pickup-points", () =>
        HttpResponse.json({ data: [point("a", true)] }),
      ),
      http.put("*/api/admin/delivery-settings", async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        putCalls.push(body);
        if (stale && putCalls.length === 1) {
          served.current = {
            ...served.current,
            pickupEnabled: false,
            updatedAt: FRESH_AT,
          };
          return HttpResponse.json(
            { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
            { status: 409 },
          );
        }
        served.current = {
          ...served.current,
          npEnabled: body.npEnabled as boolean,
          pickupEnabled: body.pickupEnabled as boolean,
          courierEnabled: body.courierEnabled as boolean,
          otherEnabled: body.otherEnabled as boolean,
          updatedAt: SAVED_AT,
        };
        return HttpResponse.json({ data: served.current });
      }),
    );
    return { putCalls };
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
        <DeliverySettingsView />
      </UnsavedChangesProvider>,
      ADMIN,
    );
  }

  const methodSwitch = (title: string) =>
    screen.getByRole("switch", { name: title });

  /** The operator switches «Інше» off and saves. */
  async function editAndSave(user: ReturnType<typeof userEvent.setup>) {
    await waitFor(() => expect(methodSwitch(f.otherTitle)).toBeChecked());
    await user.click(methodSwitch(f.otherTitle));
    await user.click(screen.getByRole("button", { name: f.submit }));
  }

  it("shows the panel instead of a toast and keeps what was switched", async () => {
    const user = userEvent.setup();
    const { putCalls } = stubSettings({ stale: true });
    renderGuarded();

    await editAndSave(user);

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(putCalls[0]).toMatchObject({ expectedUpdatedAt: OPENED_AT });
    expect(methodSwitch(f.otherTitle)).not.toBeChecked();
    expect(toastError).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: f.submit })).toBeDisabled();
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const user = userEvent.setup();
    stubSettings({ stale: true });
    renderGuarded();
    await editAndSave(user);

    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(methodSwitch(f.pickupTitle)).not.toBeChecked());
    expect(methodSwitch(f.otherTitle)).toBeChecked();
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched switch", async () => {
    const user = userEvent.setup();
    const { putCalls } = stubSettings({ stale: true });
    renderGuarded();
    await editAndSave(user);

    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(methodSwitch(f.otherTitle)).not.toBeChecked();
    await waitFor(() => expect(methodSwitch(f.pickupTitle)).not.toBeChecked());

    await user.click(screen.getByRole("button", { name: f.submit }));

    await waitFor(() => expect(putCalls).toHaveLength(2));
    expect(putCalls[1]).toMatchObject({
      expectedUpdatedAt: FRESH_AT,
      otherEnabled: false,
      pickupEnabled: false,
    });
  });

  it("asks before a menu link drops a draft, and lets a clean form go", async () => {
    const user = userEvent.setup();
    stubSettings({ stale: false });
    renderGuarded();
    await waitFor(() => expect(methodSwitch(f.otherTitle)).toBeChecked());

    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();

    await user.click(methodSwitch(f.otherTitle));
    await user.click(screen.getByRole("link", { name: "Замовлення" }));

    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("lets a just-saved form go, and the next save sends the saved version", async () => {
    const user = userEvent.setup();
    const { putCalls } = stubSettings({ stale: false });
    renderGuarded();
    await editAndSave(user);
    await waitFor(() => expect(putCalls).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByText(/Незбережені зміни/)).not.toBeInTheDocument(),
    );

    await user.click(screen.getByRole("link", { name: "Замовлення" }));
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();

    await user.click(methodSwitch(f.otherTitle));
    await user.click(screen.getByRole("button", { name: f.submit }));
    await waitFor(() => expect(putCalls).toHaveLength(2));
    expect(putCalls[1]).toMatchObject({ expectedUpdatedAt: SAVED_AT });
  });
});
