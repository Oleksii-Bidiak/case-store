import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { WithAuth } from "@/entities/session/model/auth-context.fixture";
import { dict } from "@/shared/config";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { PermissionTemplateDialog } from "./PermissionTemplateDialog";

// The unsaved-changes guard (TASK-2538) navigates through the App Router.
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  usePathname: () => "/staff/templates",
}));

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));
const { toast } = jest.requireMock("@/shared/ui/toast") as {
  toast: { error: jest.Mock };
};

function stubCatalogue() {
  server.use(
    http.get("*/api/admin/staff/:id/permissions", () =>
      HttpResponse.json({
        data: {
          userId: "admin-1",
          email: "owner@example.com",
          role: "ADMIN",
          level: 3,
          holdsEverythingByLevel: true,
          permissions: [],
          version: "a".repeat(64),
          catalogue: [
            {
              key: "orders:read",
              zone: "orders",
              label: "Переглядати замовлення",
            },
          ],
          zones: [{ zone: "orders", label: "Замовлення" }],
        },
      }),
    ),
  );
}

const TEMPLATE = {
  id: "t1",
  name: "Оператор замовлень",
  description: "Приймає й веде замовлення",
  permissions: ["orders:read"],
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-01T00:00:00.000Z",
};

/**
 * «Редагування шаблону НЕ змінює прав тих, хто вже працює» is the single most
 * likely misunderstanding of the whole access model, and this dialog is where it
 * bites: an owner who believes a template is a live link will edit «Оператор
 * замовлень» and think three people just lost the order queue. The sentence has
 * to be where the mistaken action happens, not in a help page.
 */
describe("PermissionTemplateDialog", () => {
  it("states the copy rule while editing an existing template", async () => {
    stubCatalogue();
    renderWithProviders(
      <WithAuth isOwner>
        <PermissionTemplateDialog
          template={TEMPLATE}
          open
          onOpenChange={() => {}}
        />
      </WithAuth>,
    );

    expect(
      await screen.findByText(dict.staff.templatesCopyRule),
    ).toBeInTheDocument();
    expect(
      screen.getByText(dict.staff.templateEditHeading),
    ).toBeInTheDocument();
  });

  it("seeds the form from the template it was opened on", async () => {
    stubCatalogue();
    renderWithProviders(
      <WithAuth isOwner>
        <PermissionTemplateDialog
          template={TEMPLATE}
          open
          onOpenChange={() => {}}
        />
      </WithAuth>,
    );

    expect(await screen.findByLabelText(dict.staff.templateName)).toHaveValue(
      "Оператор замовлень",
    );
    expect(
      screen.getByText(dict.staff.permissionsCount(1)),
    ).toBeInTheDocument();
  });

  it("opens empty when creating", async () => {
    stubCatalogue();
    renderWithProviders(
      <WithAuth isOwner>
        <PermissionTemplateDialog
          template={null}
          open
          onOpenChange={() => {}}
        />
      </WithAuth>,
    );

    expect(
      await screen.findByText(dict.staff.templateCreateHeading),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(dict.staff.templateName)).toHaveValue("");
  });

  it("opens empty AGAIN after an abandoned draft — the state does not survive a close", async () => {
    // The component lives for the whole life of the page (Radix unmounts only the
    // content), so before `open` joined the resync signature the create case had
    // a constant signature and nothing ever reset. Reopening «Створити шаблон»
    // then showed the previous draft, and renaming it produced a template
    // carrying a set nobody chose for that job — which is then COPIED onto the
    // next hire, where it stops being a UI slip.
    stubCatalogue();
    const ui = (open: boolean) => (
      <WithAuth isOwner>
        <PermissionTemplateDialog
          template={null}
          open={open}
          onOpenChange={() => {}}
        />
      </WithAuth>
    );

    const { rerender } = renderWithProviders(ui(true));

    await userEvent.type(
      await screen.findByLabelText(dict.staff.templateName),
      "Продавець",
    );
    expect(screen.getByLabelText(dict.staff.templateName)).toHaveValue(
      "Продавець",
    );

    rerender(ui(false));
    rerender(ui(true));

    expect(await screen.findByLabelText(dict.staff.templateName)).toHaveValue(
      "",
    );
  });

  it("re-seeds from the template after an abandoned edit of the same row", async () => {
    // `updatedAt` is byte-identical when nothing was saved, so the id-plus-version
    // signature alone could not tell "reopened" from "still open" — and the owner
    // read their own abandoned draft as the template's current contents.
    stubCatalogue();
    const ui = (open: boolean) => (
      <WithAuth isOwner>
        <PermissionTemplateDialog
          template={TEMPLATE}
          open={open}
          onOpenChange={() => {}}
        />
      </WithAuth>
    );

    const { rerender } = renderWithProviders(ui(true));

    const field = await screen.findByLabelText(dict.staff.templateName);
    await userEvent.clear(field);
    await userEvent.type(field, "Не зберігав");

    rerender(ui(false));
    rerender(ui(true));

    expect(await screen.findByLabelText(dict.staff.templateName)).toHaveValue(
      "Оператор замовлень",
    );
  });

  it("reads the catalogue through the signed-in user's own id (TASK-640)", async () => {
    // The feature — not the staff entity — now supplies the session id to
    // `useGrantableCatalogue`; the request must still target the caller.
    const requestedIds: string[] = [];
    server.use(
      http.get("*/api/admin/staff/:id/permissions", ({ params }) => {
        requestedIds.push(String(params.id));
        return HttpResponse.json({
          data: {
            userId: String(params.id),
            email: "owner@example.com",
            role: "ADMIN",
            level: 3,
            holdsEverythingByLevel: true,
            permissions: [],
            version: "a".repeat(64),
            catalogue: [
              {
                key: "orders:read",
                zone: "orders",
                label: "Переглядати замовлення",
              },
            ],
            zones: [{ zone: "orders", label: "Замовлення" }],
          },
        });
      }),
    );

    renderWithProviders(
      <WithAuth isOwner userId="owner-42">
        <PermissionTemplateDialog
          template={null}
          open
          onOpenChange={() => {}}
        />
      </WithAuth>,
    );

    expect(await screen.findByText("Замовлення")).toBeInTheDocument();
    expect(requestedIds).toEqual(["owner-42"]);
  });

  it("does not fetch the catalogue while the dialog is closed", () => {
    const requested = jest.fn();
    server.use(
      http.get("*/api/admin/staff/:id/permissions", () => {
        requested();
        return HttpResponse.json({ data: {} });
      }),
    );

    renderWithProviders(
      <WithAuth isOwner>
        <PermissionTemplateDialog
          template={null}
          open={false}
          onOpenChange={() => {}}
        />
      </WithAuth>,
    );

    expect(requested).not.toHaveBeenCalled();
  });
});

describe("PermissionTemplateDialog — field standard (TASK-1984)", () => {
  const d = dict.staff;
  const nameField = () => screen.getByLabelText(d.templateName);
  const save = () =>
    userEvent.click(screen.getByRole("button", { name: dict.common.save }));

  function renderCreate() {
    stubCatalogue();
    renderWithProviders(
      <WithAuth isOwner>
        <PermissionTemplateDialog
          template={null}
          open
          onOpenChange={() => {}}
        />
      </WithAuth>,
    );
  }

  beforeEach(() => toast.error.mockClear());

  it("says «required» under the name, with aria, and sends nothing", async () => {
    const posted = jest.fn();
    server.use(
      http.post("*/api/admin/permission-templates", () => {
        posted();
        return HttpResponse.json({ data: TEMPLATE });
      }),
    );
    renderCreate();

    await save();

    expect(nameField()).toHaveAttribute("aria-invalid", "true");
    expect(nameField()).toHaveAccessibleDescription(d.templateNameRequired);
    expect(posted).not.toHaveBeenCalled();
  });

  it("refuses a one-character name like the DTO's @MinLength(2)", async () => {
    renderCreate();

    await userEvent.type(nameField(), "А");
    await save();

    expect(nameField()).toHaveAccessibleDescription(d.templateNameLength);
    expect(nameField()).toHaveAttribute("maxlength", "100");
    expect(screen.getByLabelText(d.templateDescription)).toHaveAttribute(
      "maxlength",
      "500",
    );
  });

  it("puts a taken name (409) under the name, with no toast", async () => {
    server.use(
      http.post("*/api/admin/permission-templates", () =>
        HttpResponse.json(
          {
            statusCode: 409,
            message: "A permission template with this name already exists",
          },
          { status: 409 },
        ),
      ),
    );
    renderCreate();

    await userEvent.type(nameField(), "Оператор");
    await save();

    expect(await screen.findByText(d.templateNameTaken)).toBeInTheDocument();
    expect(nameField()).toHaveAttribute("aria-invalid", "true");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows a field-less failure once, as the form's line — no toast", async () => {
    server.use(
      http.post("*/api/admin/permission-templates", () =>
        HttpResponse.json(
          { statusCode: 400, message: "staff:write cannot be granted" },
          { status: 400 },
        ),
      ),
    );
    renderCreate();

    await userEvent.type(nameField(), "Оператор");
    await save();

    expect(
      await screen.findByText("staff:write cannot be granted"),
    ).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

/**
 * A template edited in two tabs (TASK-2537) and a dialog closed over a draft
 * (TASK-2538): the edit sends the `updatedAt` it was opened on, a 409
 * STALE_WRITE opens the panel inside the dialog, and closing a dirty dialog
 * asks first.
 */
describe("PermissionTemplateDialog — a colleague saved the template first", () => {
  const d = dict.staff;
  const c = dict.canon;
  const FRESH_AT = "2026-09-02T00:00:00.000Z";
  const COLLEAGUES = {
    ...TEMPLATE,
    description: "Змінив колега",
    updatedAt: FRESH_AT,
  };
  const nameField = () => screen.getByLabelText(d.templateName);
  const save = () =>
    userEvent.click(screen.getByRole("button", { name: dict.common.save }));

  /** PATCH: stale on the first call; GET one: the colleague's version. */
  function stubStale() {
    const patches: Array<Record<string, unknown>> = [];
    server.use(
      http.patch(
        "*/api/admin/permission-templates/:id",
        async ({ request }) => {
          patches.push((await request.json()) as Record<string, unknown>);
          if (patches.length === 1) {
            return HttpResponse.json(
              { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
              { status: 409 },
            );
          }
          return HttpResponse.json({ data: COLLEAGUES });
        },
      ),
      http.get("*/api/admin/permission-templates/:id", () =>
        HttpResponse.json({ data: COLLEAGUES }),
      ),
    );
    return patches;
  }

  function renderEdit(onOpenChange: (open: boolean) => void = () => {}) {
    stubCatalogue();
    return renderWithProviders(
      <UnsavedChangesProvider>
        <WithAuth isOwner>
          <PermissionTemplateDialog
            template={TEMPLATE}
            open
            onOpenChange={onOpenChange}
          />
        </WithAuth>
      </UnsavedChangesProvider>,
    );
  }

  async function renameAndSave() {
    const field = await screen.findByLabelText(d.templateName);
    await userEvent.clear(field);
    await userEvent.type(field, "Оператор черги");
    await save();
  }

  it("shows the panel in the dialog, keeps the typed name, sends the opened version", async () => {
    const patches = stubStale();
    renderEdit();

    await renameAndSave();

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(patches[0]).toMatchObject({ expectedUpdatedAt: TEMPLATE.updatedAt });
    expect(nameField()).toHaveValue("Оператор черги");
    expect(screen.queryByText(d.templateNameTaken)).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: dict.common.save }),
    ).toBeDisabled();
  });

  it("«Перечитати» shows the colleague's version", async () => {
    stubStale();
    renderEdit();
    await renameAndSave();

    await userEvent.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(nameField()).toHaveValue(TEMPLATE.name));
    expect(screen.getByLabelText(d.templateDescription)).toHaveValue(
      "Змінив колега",
    );
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» keeps the name; the next save sends the fresh version and the colleague's description", async () => {
    const patches = stubStale();
    const onOpenChange = jest.fn();
    renderEdit(onOpenChange);
    await renameAndSave();

    await userEvent.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(nameField()).toHaveValue("Оператор черги");
    expect(screen.getByLabelText(d.templateDescription)).toHaveValue(
      "Змінив колега",
    );

    await save();

    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toMatchObject({
      name: "Оператор черги",
      description: "Змінив колега",
      expectedUpdatedAt: FRESH_AT,
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("asks before «Скасувати» drops a draft, and closes a clean one at once", async () => {
    const onOpenChange = jest.fn();
    renderEdit(onOpenChange);

    await userEvent.click(
      await screen.findByRole("button", { name: dict.common.cancel }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();
    onOpenChange.mockClear();

    await userEvent.type(nameField(), " 2");
    await userEvent.click(
      screen.getByRole("button", { name: dict.common.cancel }),
    );

    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole("button", { name: c.unsavedLeaveConfirm }),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
