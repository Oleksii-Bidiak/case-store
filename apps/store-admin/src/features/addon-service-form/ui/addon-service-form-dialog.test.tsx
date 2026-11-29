/**
 * `AddonServiceFormDialog` — a colleague saved the service first (TASK-2537)
 * and the dialog's unsaved-edit close guard (TASK-2538).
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
import { dict } from "@/shared/config";
import { toast } from "@/shared/ui/toast";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { AddonServiceFormDialog } from "./addon-service-form-dialog";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => "/addon-services",
}));

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

const f = dict.addonServiceForm;
const c = dict.canon;

const LOADED_AT = "2026-07-01T00:00:00.000Z";
const FRESH_AT = "2026-07-02T12:00:00.000Z";

const WARRANTY = {
  id: "svc-warranty",
  name: "Гарантія",
  description: "Рік гарантії",
  price: "499.00",
  isActive: true,
  createdAt: "2026-06-01T00:00:00.000Z",
  updatedAt: LOADED_AT,
};

beforeEach(() => (toast.error as jest.Mock).mockClear());

/**
 * The list's row stays the one the dialog opened with (`WARRANTY`); the
 * server moved on. GET serves `served.current`; a PATCH with an old token is
 * a 409.
 */
function enforcingServer() {
  const served = { current: WARRANTY as typeof WARRANTY };
  const patches: Record<string, unknown>[] = [];
  server.use(
    http.get(`*/api/addon-services/admin/${WARRANTY.id}`, () =>
      HttpResponse.json({ data: served.current }),
    ),
    http.patch(`*/api/addon-services/${WARRANTY.id}`, async ({ request }) => {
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
    // The colleague raised the price in another tab.
    colleague: () => {
      served.current = { ...WARRANTY, price: "599.00", updatedAt: FRESH_AT };
    },
  };
}

function renderGuarded(onOpenChange = jest.fn()) {
  renderWithProviders(
    <UnsavedChangesProvider>
      <AddonServiceFormDialog
        open
        onOpenChange={onOpenChange}
        service={WARRANTY}
      />
    </UnsavedChangesProvider>,
  );
  return onOpenChange;
}

const nameInput = () => screen.getByRole("textbox", { name: f.name });
const priceInput = () => screen.getByRole("textbox", { name: f.price });

async function typeAndSave(user: ReturnType<typeof userEvent.setup>) {
  await user.type(nameInput(), " +");
  await user.click(screen.getByRole("button", { name: f.submit }));
}

describe("AddonServiceFormDialog — a colleague saved first (TASK-2537, TASK-2538)", () => {
  it("sends the loaded version with an edit", async () => {
    const user = userEvent.setup();
    const { patches } = enforcingServer();
    const onOpenChange = renderGuarded();
    await typeAndSave(user);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(patches[0]).toMatchObject({
      name: "Гарантія +",
      expectedUpdatedAt: LOADED_AT,
    });
  });

  it("shows the panel in the dialog, keeps what was typed, and stays open", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer();
    const onOpenChange = renderGuarded();
    colleague();
    await typeAndSave(user);

    const dialog = screen.getByRole("dialog");
    expect(
      await within(dialog).findByText(c.staleWriteTitle),
    ).toBeInTheDocument();
    expect(nameInput()).toHaveValue("Гарантія +");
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

    await waitFor(() => expect(nameInput()).toHaveValue("Гарантія"));
    expect(priceInput()).toHaveValue("599");
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched price", async () => {
    const user = userEvent.setup();
    const { patches, colleague } = enforcingServer();
    const onOpenChange = renderGuarded();
    colleague();
    await typeAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(nameInput()).toHaveValue("Гарантія +");
    await waitFor(() => expect(priceInput()).toHaveValue("599"));

    await user.click(screen.getByRole("button", { name: f.submit }));

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(patches[1]).toMatchObject({
      expectedUpdatedAt: FRESH_AT,
      name: "Гарантія +",
      price: 599,
    });
  });

  it("closing with an unsaved edit asks first; a clean dialog closes at once", async () => {
    const user = userEvent.setup();
    enforcingServer();
    const onOpenChange = renderGuarded();

    await user.click(screen.getByRole("button", { name: dict.common.cancel }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();

    await user.type(nameInput(), " +");
    await user.keyboard("{Escape}");
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: c.unsavedLeaveStay }));
    await waitFor(() =>
      expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument(),
    );
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(nameInput()).toHaveValue("Гарантія +");
  });
});
