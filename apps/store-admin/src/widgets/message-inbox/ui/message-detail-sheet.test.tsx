import { http, HttpResponse } from "msw";
import {
  renderWithProviders,
  screen,
  waitFor,
  userEvent,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { WithAuth } from "@/entities/session/model/auth-context.fixture";
import { PERM } from "@/entities/permission";
import { dict } from "@/shared/config";
import type { ContactMessageEntity } from "@/entities/contact";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { toast } from "@/shared/ui/toast";
import { MessageDetailSheet } from "./message-detail-sheet";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  usePathname: () => "/messages",
}));

jest.mock("@/shared/ui/toast", () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

beforeEach(() => (toast.error as jest.Mock).mockClear());

const d = dict.messages;

function makeMessage(
  overrides: Partial<ContactMessageEntity> = {},
): ContactMessageEntity {
  return {
    id: "msg-uuid-1",
    name: "Ivan Petrenko",
    phone: "+380671234567",
    email: "ivan@example.com",
    topic: "warranty",
    orderRef: "ORD-10231",
    message: "Доброго дня! Питання по замовленню.",
    status: "NEW",
    adminNote: null,
    matchedUserId: null,
    createdAt: "2026-07-05T10:00:00.000Z",
    updatedAt: "2026-07-05T10:00:00.000Z",
    ...overrides,
  } as ContactMessageEntity;
}

function renderSheet(
  message: ContactMessageEntity,
  permissions: string[] = [PERM.messagesRead, PERM.messagesWrite],
  onOpenChange: (open: boolean) => void = jest.fn(),
) {
  return renderWithProviders(
    <WithAuth permissions={permissions}>
      <MessageDetailSheet message={message} open onOpenChange={onOpenChange} />
    </WithAuth>,
  );
}

const STATUS_ITEMS = [
  d.markInProgress,
  d.markRead,
  d.markArchived,
  d.markNew,
] as const;

const statusLabelOf: Record<string, string> = {
  NEW: d.statusNew,
  IN_PROGRESS: d.statusInProgress,
  READ: d.statusRead,
  ARCHIVED: d.statusArchived,
  SPAM: d.statusSpam,
};

async function openStatusMenu(status: string) {
  await userEvent.click(
    screen.getByRole("button", { name: d.statusMenu(statusLabelOf[status]) }),
  );
}

describe("MessageDetailSheet — the panel (MessagesProposal З5)", () => {
  it("heads with the topic and status, the sender's contacts as links, and the source", () => {
    renderSheet(makeMessage());

    const panel = screen.getByRole("dialog");
    expect(
      within(panel).getByRole("heading", { name: new RegExp(d.topicWarranty) }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("link", { name: "+380 67 123 4567" }),
    ).toHaveAttribute("href", "tel:+380671234567");
    expect(
      within(panel).getByRole("link", { name: "ivan@example.com" }),
    ).toHaveAttribute("href", "mailto:ivan@example.com");
    expect(within(panel).getByText(d.sourceForm)).toBeInTheDocument();
    expect(
      within(panel).getByText("Доброго дня! Питання по замовленню."),
    ).toBeInTheDocument();
    expect(within(panel).getByText("ORD-10231")).toBeInTheDocument();
  });

  // TASK-2051: the number the buyer copies from the letter since «#10045».
  it.each([["#10045"], ["10045"]])(
    "links the human order number %s to the order search",
    (orderRef) => {
      renderSheet(makeMessage({ orderRef }), [
        PERM.messagesRead,
        PERM.ordersRead,
      ]);

      const link = screen.getByRole("link", {
        name: d.orderLinkAria("#10045"),
      });
      expect(link).toHaveAttribute("href", "/orders?search=10045");
      expect(link).toHaveTextContent("#10045");
    },
  );

  it("still links the 8-character number of an older letter", () => {
    renderSheet(makeMessage({ orderRef: "#7c1e9a42" }), [
      PERM.messagesRead,
      PERM.ordersRead,
    ]);

    expect(
      screen.getByRole("link", { name: d.orderLinkAria("#7C1E9A42") }),
    ).toHaveAttribute("href", "/orders?search=7C1E9A42");
  });
});

describe("MessageDetailSheet — status menu (was four buttons)", () => {
  const cases: Array<[string, string]> = [
    ["NEW", d.markNew],
    ["IN_PROGRESS", d.markInProgress],
    ["READ", d.markRead],
    ["ARCHIVED", d.markArchived],
  ];

  it.each(cases)(
    "for a %s message hides its own action and offers the other three",
    async (status, hiddenLabel) => {
      renderSheet(makeMessage({ status } as Partial<ContactMessageEntity>));

      await openStatusMenu(status);
      await screen.findByRole("menu");
      expect(
        screen.queryByRole("menuitem", { name: hiddenLabel }),
      ).not.toBeInTheDocument();
      for (const label of STATUS_ITEMS.filter((l) => l !== hiddenLabel)) {
        expect(
          screen.getByRole("menuitem", { name: label }),
        ).toBeInTheDocument();
      }
    },
  );

  // TASK-761: a false positive is put back with «Повернути в нові».
  it("offers «Повернути в нові» on a spam message", async () => {
    renderSheet(
      makeMessage({ status: "SPAM" } as Partial<ContactMessageEntity>),
    );

    await openStatusMenu("SPAM");
    expect(
      await screen.findByRole("menuitem", { name: d.markNew }),
    ).toBeInTheDocument();
  });

  it("PATCHes { status: IN_PROGRESS } for «Взяти в роботу» and closes (TASK-256)", async () => {
    let patched: { id?: string; body?: unknown } = {};
    const onOpenChange = jest.fn();
    server.use(
      http.patch("*/api/contact/admin/:id", async ({ params, request }) => {
        patched = { id: params.id as string, body: await request.json() };
        return HttpResponse.json({
          data: makeMessage({ status: "IN_PROGRESS" }),
        });
      }),
    );
    renderSheet(makeMessage(), undefined, onOpenChange);

    await openStatusMenu("NEW");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: d.markInProgress }),
    );

    await waitFor(() => expect(patched.id).toBe("msg-uuid-1"));
    expect(patched.body).toEqual({
      status: "IN_PROGRESS",
      expectedUpdatedAt: "2026-07-05T10:00:00.000Z",
    });
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});

describe("MessageDetailSheet — internal note", () => {
  it("saves the note through the update mutation", async () => {
    let patched: unknown = null;
    server.use(
      http.patch("*/api/contact/admin/:id", async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json({
          data: makeMessage({ adminNote: "Called back" }),
        });
      }),
    );
    renderSheet(makeMessage());

    const note = screen.getByLabelText(d.fieldAdminNote);
    expect(note).toHaveAccessibleDescription(d.noteHint);
    await userEvent.type(note, "Called back");
    await userEvent.click(screen.getByRole("button", { name: d.saveNote }));

    await waitFor(() =>
      expect(patched).toEqual({
        adminNote: "Called back",
        expectedUpdatedAt: "2026-07-05T10:00:00.000Z",
      }),
    );
  });

  // TASK-1984 (Rule 5d): the DTO's 2000 cap, on the textarea itself.
  it("caps the note at the DTO's 2000 characters", () => {
    renderSheet(makeMessage());

    expect(screen.getByLabelText(d.fieldAdminNote)).toHaveAttribute(
      "maxLength",
      "2000",
    );
  });

  // TASK-1984 Rule 6b: a server 400 on the note is said under it.
  it("puts a refused note under the field", async () => {
    server.use(
      http.patch("*/api/contact/admin/:id", () =>
        HttpResponse.json(
          {
            statusCode: 400,
            error: "Bad Request",
            message: "Admin note must be at most 2000 characters",
            fieldErrors: [{ field: "adminNote", constraint: "maxLength" }],
          },
          { status: 400 },
        ),
      ),
    );
    renderSheet(makeMessage());

    const note = screen.getByLabelText(d.fieldAdminNote);
    await userEvent.type(note, "Called back");
    await userEvent.click(screen.getByRole("button", { name: d.saveNote }));

    expect(await screen.findByText(dict.forms.tooLong)).toBeInTheDocument();
    expect(note).toHaveAttribute("aria-invalid", "true");
  });

  it("opens the saved note for editing", () => {
    renderSheet(makeMessage({ adminNote: "Передзвонити після 15:00" }));

    expect(screen.getByLabelText(d.fieldAdminNote)).toHaveValue(
      "Передзвонити після 15:00",
    );
  });
});

/** TASK-1011 / З8 — without `messages:write` the panel is for reading. */
describe("MessageDetailSheet — view only", () => {
  it("has no status menu and no note editor, says why, and shows the saved note", () => {
    renderSheet(makeMessage({ adminNote: "Передзвонити після 15:00" }), [
      PERM.messagesRead,
    ]);

    expect(
      screen.queryByRole("button", { name: d.statusMenu(d.statusNew) }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: d.saveNote }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(d.readOnly)).toBeInTheDocument();
    expect(screen.getByText("Передзвонити після 15:00")).toBeInTheDocument();
    expect(
      screen.getByText(d.noteHidden, { exact: false }),
    ).toBeInTheDocument();
  });
});

describe("MessageDetailSheet — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const c = dict.canon;
  const LOADED = makeMessage({ adminNote: "Стара" });
  const FRESH_AT = "2026-07-06T12:00:00.000Z";

  /** GET serves `served.current`; a PATCH with an old token is a 409. */
  function enforcingServer() {
    const served = { current: LOADED };
    const patches: Record<string, unknown>[] = [];
    let clock = 0;
    server.use(
      http.get("*/api/contact/admin/:id", () =>
        HttpResponse.json({ data: served.current }),
      ),
      http.patch("*/api/contact/admin/:id", async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        patches.push(body);
        if (body.expectedUpdatedAt !== served.current.updatedAt) {
          return HttpResponse.json(
            { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
            { status: 409 },
          );
        }
        const { expectedUpdatedAt: _token, ...change } = body;
        void _token;
        served.current = {
          ...served.current,
          ...(change as Partial<ContactMessageEntity>),
          updatedAt: new Date(
            Date.UTC(2026, 6, 7, 0, 0, ++clock),
          ).toISOString(),
        };
        return HttpResponse.json({ data: served.current });
      }),
    );
    return {
      patches,
      served,
      // The colleague took it into work in another tab.
      colleague: () => {
        served.current = {
          ...LOADED,
          status: "IN_PROGRESS",
          updatedAt: FRESH_AT,
        } as ContactMessageEntity;
      },
    };
  }

  function renderGuarded(onOpenChange = jest.fn()) {
    renderWithProviders(
      <UnsavedChangesProvider>
        <WithAuth permissions={[PERM.messagesRead, PERM.messagesWrite]}>
          <MessageDetailSheet
            message={LOADED}
            open
            onOpenChange={onOpenChange}
          />
        </WithAuth>
      </UnsavedChangesProvider>,
    );
    return onOpenChange;
  }

  const note = () => screen.getByLabelText(d.fieldAdminNote);

  async function typeAndSave(user: ReturnType<typeof userEvent.setup>) {
    await user.type(note(), " — передзвонити");
    await user.click(screen.getByRole("button", { name: d.saveNote }));
  }

  it("shows the panel in the sheet and keeps the typed note", async () => {
    const user = userEvent.setup();
    const { patches, colleague } = enforcingServer();
    renderGuarded();
    colleague();
    await typeAndSave(user);

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(patches[0]).toMatchObject({ expectedUpdatedAt: LOADED.updatedAt });
    expect(note()).toHaveValue("Стара — передзвонити");
    expect(screen.getByRole("button", { name: d.saveNote })).toBeDisabled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("«Перечитати» drops the draft and shows the saved note", async () => {
    const user = userEvent.setup();
    const { colleague, served } = enforcingServer();
    renderGuarded();
    colleague();
    served.current = { ...served.current, adminNote: "Колега" };
    await typeAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(note()).toHaveValue("Колега"));
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the note against the fresh version", async () => {
    const user = userEvent.setup();
    const { patches, colleague, served } = enforcingServer();
    renderGuarded();
    colleague();
    await typeAndSave(user);
    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(note()).toHaveValue("Стара — передзвонити");

    await user.click(screen.getByRole("button", { name: d.saveNote }));

    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toEqual({
      adminNote: "Стара — передзвонити",
      expectedUpdatedAt: FRESH_AT,
    });
    // Only the note travelled: the colleague's status stays.
    await waitFor(() =>
      expect(served.current).toMatchObject({
        status: "IN_PROGRESS",
        adminNote: "Стара — передзвонити",
      }),
    );
  });

  it("a second save of the note after the first does not refuse itself", async () => {
    const user = userEvent.setup();
    const { patches } = enforcingServer();
    renderGuarded();

    await typeAndSave(user);
    await waitFor(() => expect(patches).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: d.saveNote })).toBeDisabled(),
    );
    await user.type(note(), "!");
    await user.click(screen.getByRole("button", { name: d.saveNote }));

    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1].expectedUpdatedAt).not.toBe(LOADED.updatedAt);
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("a status change refused as stale re-reads the list with a toast", async () => {
    const { colleague } = enforcingServer();
    const onOpenChange = renderGuarded();
    colleague();

    await openStatusMenu("NEW");
    await userEvent.click(
      await screen.findByRole("menuitem", { name: d.markRead }),
    );

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(d.rowStatusStale),
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("closing over an unsaved note asks; a clean sheet closes at once", async () => {
    const user = userEvent.setup();
    enforcingServer();
    const onOpenChange = renderGuarded();

    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();

    await user.type(note(), "!");
    await user.keyboard("{Escape}");
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("MessageDetailSheet — customer profile link (TASK-256)", () => {
  it("links to /users/{matchedUserId} when the sender matches a registered user", () => {
    renderSheet(makeMessage({ matchedUserId: "user-uuid-1" }));

    expect(screen.getByRole("link", { name: d.viewProfile })).toHaveAttribute(
      "href",
      "/users/user-uuid-1",
    );
  });

  it("renders no profile link when matchedUserId is null", () => {
    renderSheet(makeMessage({ matchedUserId: null }));

    expect(
      screen.queryByRole("link", { name: d.viewProfile }),
    ).not.toBeInTheDocument();
  });
});
