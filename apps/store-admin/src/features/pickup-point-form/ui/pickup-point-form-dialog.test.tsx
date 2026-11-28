import { useState } from "react";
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
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import type { AdminPickupPointDto } from "@/entities/delivery";
import { PickupPointFormDialog } from "./pickup-point-form-dialog";

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => "/settings/delivery",
}));

const t = dict.pickupPointForm;

const OBOLON: AdminPickupPointDto = {
  id: "p-obolon",
  name: "Магазин на Оболоні",
  city: "Київ",
  address: "просп. Оболонський, 1",
  phone: "+380 44 765 43 21",
  workingHours: "Щодня 10:00–21:00",
  mapUrl: null,
  isActive: true,
  sortOrder: 1,
  ordersCount: 12,
  updatedAt: "2026-06-01T09:00:00.000Z",
};

/**
 * The dialog as the settings page mounts it: INSIDE another `<form>`, whose
 * submit must never fire for a point saved here.
 */
function Harness({
  point,
  onOuterSubmit,
}: {
  point: AdminPickupPointDto | null;
  onOuterSubmit: () => void;
}) {
  const [open, setOpen] = useState(true);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onOuterSubmit();
      }}
    >
      <PickupPointFormDialog open={open} onOpenChange={setOpen} point={point} />
    </form>
  );
}

function renderDialog(point: AdminPickupPointDto | null = null) {
  const onOuterSubmit = jest.fn();
  const result = renderWithProviders(
    <Harness point={point} onOuterSubmit={onOuterSubmit} />,
  );
  return { ...result, onOuterSubmit };
}

const field = (name: string | RegExp) =>
  within(screen.getByRole("dialog")).getByRole("textbox", { name });

describe("PickupPointFormDialog (TASK-645)", () => {
  it("creates a point with the typed values, blank optional fields as null", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post("*/api/admin/pickup-points", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ data: { ...OBOLON, id: "new" } });
      }),
    );
    const { onOuterSubmit } = renderDialog();

    expect(
      screen.getByRole("dialog", { name: t.createTitle }),
    ).toBeInTheDocument();
    await userEvent.type(field(t.name), "Склад на Лівому березі");
    await userEvent.type(field(t.city), "Київ");
    await userEvent.type(field(t.address), "вул. Причальна, 11");
    await userEvent.type(field(t.workingHours), "Пн–Пт 9:00–18:00");
    await userEvent.click(screen.getByRole("button", { name: t.submit }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({
      name: "Склад на Лівому березі",
      city: "Київ",
      address: "вул. Причальна, 11",
      phone: null,
      workingHours: "Пн–Пт 9:00–18:00",
      mapUrl: null,
      isActive: true,
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(onOuterSubmit).not.toHaveBeenCalled();
  });

  it("edits the point it was opened for and PUTs every field", async () => {
    const calls: { id: string; body: unknown }[] = [];
    server.use(
      http.put("*/api/admin/pickup-points/:id", async ({ request, params }) => {
        calls.push({ id: String(params.id), body: await request.json() });
        return HttpResponse.json({ data: OBOLON });
      }),
    );
    const { onOuterSubmit } = renderDialog(OBOLON);

    expect(
      screen.getByRole("dialog", { name: t.editTitle }),
    ).toBeInTheDocument();
    // Seeded by reset() on open, not by defaultValues.
    await waitFor(() => expect(field(t.name)).toHaveValue(OBOLON.name));
    expect(field(t.phone)).toHaveValue(OBOLON.phone);

    await userEvent.clear(field(t.phone));
    await userEvent.type(field(t.mapUrl), "https://maps.app.goo.gl/Obolon1");
    await userEvent.click(screen.getByRole("switch", { name: t.isActive }));
    await userEvent.click(screen.getByRole("button", { name: t.submit }));

    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      id: OBOLON.id,
      body: {
        name: OBOLON.name,
        city: OBOLON.city,
        address: OBOLON.address,
        phone: null,
        workingHours: OBOLON.workingHours,
        mapUrl: "https://maps.app.goo.gl/Obolon1",
        isActive: false,
        expectedUpdatedAt: OBOLON.updatedAt,
      },
    });
    expect(onOuterSubmit).not.toHaveBeenCalled();
  });

  it("blocks an incomplete point: says why, focuses the first field, sends nothing", async () => {
    let posts = 0;
    server.use(
      http.post("*/api/admin/pickup-points", () => {
        posts += 1;
        return HttpResponse.json({ data: OBOLON });
      }),
    );
    const { onOuterSubmit } = renderDialog();

    await userEvent.type(field(t.mapUrl), "maps.app.goo.gl/x");
    await userEvent.click(screen.getByRole("button", { name: t.submit }));

    expect(await screen.findByText(t.errors.nameRequired)).toBeInTheDocument();
    expect(screen.getByText(t.errors.cityRequired)).toBeInTheDocument();
    expect(screen.getByText(t.errors.addressRequired)).toBeInTheDocument();
    expect(screen.getByText(t.errors.mapUrlInvalid)).toBeInTheDocument();
    expect(field(t.name)).toHaveFocus();
    expect(field(t.name)).toHaveAttribute("aria-invalid", "true");
    expect(posts).toBe(0);
    expect(onOuterSubmit).not.toHaveBeenCalled();

    // Fixed → its message goes as it is typed (reValidateMode onChange).
    await userEvent.type(field(t.name), "Склад");
    expect(screen.queryByText(t.errors.nameRequired)).not.toBeInTheDocument();
  });

  it("keeps the dialog open when the save is refused", async () => {
    const { toast } = jest.requireMock("@/shared/ui/toast") as {
      toast: { error: jest.Mock };
    };
    server.use(
      http.put("*/api/admin/pickup-points/:id", () =>
        HttpResponse.json({ message: "boom" }, { status: 500 }),
      ),
    );
    renderDialog(OBOLON);
    await waitFor(() => expect(field(t.name)).toHaveValue(OBOLON.name));

    await userEvent.click(screen.getByRole("button", { name: t.submit }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(t.toastSaveFailed),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("PickupPointFormDialog — field standard (TASK-1984)", () => {
  const { toast } = jest.requireMock("@/shared/ui/toast") as {
    toast: { error: jest.Mock };
  };
  beforeEach(() => toast.error.mockClear());

  it("refuses a stored phone with letters under the field, sending nothing", async () => {
    let puts = 0;
    server.use(
      http.put("*/api/admin/pickup-points/:id", () => {
        puts += 1;
        return HttpResponse.json({ data: OBOLON });
      }),
    );
    renderDialog({ ...OBOLON, phone: "222фіфів" });
    await waitFor(() => expect(field(t.phone)).toHaveValue("222фіфів"));

    await userEvent.click(screen.getByRole("button", { name: t.submit }));

    expect(
      await screen.findByText(dict.forms.phoneInvalid),
    ).toBeInTheDocument();
    expect(field(t.phone)).toHaveAttribute("aria-invalid", "true");
    expect(puts).toBe(0);
  });

  it("keeps a 0 800 line as typed and caps the inputs at the DTO lengths", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.put("*/api/admin/pickup-points/:id", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ data: OBOLON });
      }),
    );
    renderDialog(OBOLON);
    await waitFor(() => expect(field(t.name)).toHaveValue(OBOLON.name));
    expect(field(t.phone)).toHaveAttribute("maxlength", "50");
    expect(field(t.address)).toHaveAttribute("maxlength", "500");

    await userEvent.clear(field(t.phone));
    await userEvent.type(field(t.phone), "0 800 123 456");
    await userEvent.click(screen.getByRole("button", { name: t.submit }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ phone: "0 800 123 456" });
  });

  it("puts a server 400 under the field it names, with no toast", async () => {
    server.use(
      http.put("*/api/admin/pickup-points/:id", () =>
        HttpResponse.json(
          {
            statusCode: 400,
            message: "A valid phone number is required",
            fieldErrors: [
              { field: "phone", constraint: "isInternationalPhone" },
            ],
          },
          { status: 400 },
        ),
      ),
    );
    renderDialog(OBOLON);
    await waitFor(() => expect(field(t.name)).toHaveValue(OBOLON.name));

    await userEvent.click(screen.getByRole("button", { name: t.submit }));

    expect(
      await screen.findByText(dict.forms.phoneInvalid),
    ).toBeInTheDocument();
    expect(field(t.phone)).toHaveAttribute("aria-invalid", "true");
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

describe("PickupPointFormDialog — unsaved changes (TASK-2538)", () => {
  function renderGuarded(point: AdminPickupPointDto | null = null) {
    return renderWithProviders(
      <UnsavedChangesProvider>
        <Harness point={point} onOuterSubmit={jest.fn()} />
      </UnsavedChangesProvider>,
    );
  }

  it("closes a clean dialog at once", async () => {
    renderGuarded(OBOLON);
    await waitFor(() => expect(field(t.name)).toHaveValue(OBOLON.name));

    await userEvent.click(
      screen.getByRole("button", { name: dict.common.cancel }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByText(dict.canon.unsavedLeaveTitle),
    ).not.toBeInTheDocument();
  });

  it("asks before «Скасувати» or Esc drops a typed point, and stays on «Залишитися»", async () => {
    renderGuarded(OBOLON);
    await waitFor(() => expect(field(t.name)).toHaveValue(OBOLON.name));
    await userEvent.type(field(t.name), " 2");

    await userEvent.click(
      screen.getByRole("button", { name: dict.common.cancel }),
    );
    expect(
      await screen.findByText(dict.canon.unsavedLeaveTitle),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: dict.canon.unsavedLeaveStay }),
    );

    await waitFor(() =>
      expect(
        screen.queryByText(dict.canon.unsavedLeaveTitle),
      ).not.toBeInTheDocument(),
    );
    expect(field(t.name)).toHaveValue(`${OBOLON.name} 2`);
  });
});

describe("PickupPointFormDialog — a colleague saved first (TASK-2537)", () => {
  const c = dict.canon;
  const FRESH_AT = "2026-06-02T12:00:00.000Z";
  const { toast } = jest.requireMock("@/shared/ui/toast") as {
    toast: { error: jest.Mock };
  };
  beforeEach(() => toast.error.mockClear());

  /**
   * The list the dialog was opened from stays `OBOLON`; the server moved on.
   * The list GET serves `served.current`; a PUT with an old token is a 409.
   */
  function enforcingServer() {
    const served = { current: OBOLON };
    const puts: Record<string, unknown>[] = [];
    server.use(
      http.get("*/api/admin/pickup-points", () =>
        HttpResponse.json({ data: [served.current] }),
      ),
      http.put("*/api/admin/pickup-points/:id", async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        puts.push(body);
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
      puts,
      // The colleague changed the hours in another tab.
      colleague: () => {
        served.current = {
          ...OBOLON,
          workingHours: "Щодня 09:00–22:00",
          updatedAt: FRESH_AT,
        };
      },
    };
  }

  async function typeAndSave(
    user: ReturnType<typeof userEvent.setup>,
    colleague: () => void,
  ) {
    await waitFor(() => expect(field(t.name)).toHaveValue(OBOLON.name));
    colleague();
    await user.type(field(t.name), " 2");
    await user.click(screen.getByRole("button", { name: t.submit }));
  }

  it("shows the panel in the dialog, keeps what was typed, and stays open", async () => {
    const user = userEvent.setup();
    const { puts, colleague } = enforcingServer();
    renderDialog(OBOLON);
    await typeAndSave(user, colleague);

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(puts[0]).toMatchObject({ expectedUpdatedAt: OBOLON.updatedAt });
    expect(field(t.name)).toHaveValue(`${OBOLON.name} 2`);
    expect(screen.getByRole("button", { name: t.submit })).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const user = userEvent.setup();
    const { colleague } = enforcingServer();
    renderDialog(OBOLON);
    await typeAndSave(user, colleague);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(field(t.name)).toHaveValue(OBOLON.name));
    expect(field(t.workingHours)).toHaveValue("Щодня 09:00–22:00");
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched hours", async () => {
    const user = userEvent.setup();
    const { puts, colleague } = enforcingServer();
    renderDialog(OBOLON);
    await typeAndSave(user, colleague);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(field(t.workingHours)).toHaveValue("Щодня 09:00–22:00"),
    );
    expect(field(t.name)).toHaveValue(`${OBOLON.name} 2`);

    await user.click(screen.getByRole("button", { name: t.submit }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(puts[1]).toMatchObject({
      expectedUpdatedAt: FRESH_AT,
      name: `${OBOLON.name} 2`,
      workingHours: "Щодня 09:00–22:00",
    });
  });
});
