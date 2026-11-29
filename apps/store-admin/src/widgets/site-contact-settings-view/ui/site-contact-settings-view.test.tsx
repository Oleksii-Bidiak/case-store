import { http, HttpResponse, delay } from "msw";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { dict } from "@/shared/config";
import { UnsavedChangesProvider } from "@/shared/lib/unsaved-changes";
import { SiteContactSettingsView } from "./site-contact-settings-view";

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: mockPush }),
  usePathname: () => "/settings/contacts",
}));

const toastError = jest.fn();
jest.mock("@/shared/ui/toast", () => ({
  toast: {
    success: jest.fn(),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

const SINGLETON_ID = "00000000-0000-0000-0000-000000000001";

function siteContactResponse() {
  return {
    data: {
      id: SINGLETON_ID,
      email: "test@store.ua",
      phone: "+380 50 000 0000",
      workingHours: "Пн–Нд 9–20",
      viberLink: null,
      telegramLink: null,
      instagramLink: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  };
}

describe("SiteContactSettingsView (TASK-154)", () => {
  it("populates the form inputs from the fetched settings", async () => {
    server.use(
      http.get("*/api/site-contact", () =>
        HttpResponse.json(siteContactResponse()),
      ),
    );

    renderWithProviders(<SiteContactSettingsView />);

    expect(
      await screen.findByDisplayValue("test@store.ua"),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("+380 50 000 0000")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: dict.siteContactForm.submit }),
    ).toBeInTheDocument();
  });

  it("shows the loading state while the query is pending", () => {
    // Keep the request pending so the view stays in its loading branch.
    server.use(
      http.get("*/api/site-contact", async () => {
        await delay("infinite");
        return HttpResponse.json(siteContactResponse());
      }),
    );

    renderWithProviders(<SiteContactSettingsView />);

    // The submit button is absent until data arrives; the heading is always shown.
    expect(screen.getByText(dict.siteContact.heading)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: dict.siteContactForm.submit }),
    ).not.toBeInTheDocument();
  });
});

describe("SiteContactSettingsView — by mockup Н1 (TASK-1053)", () => {
  it("is titled «Контакти» and says where the contacts show up", () => {
    server.use(
      http.get("*/api/site-contact", async () => {
        await delay("infinite");
        return HttpResponse.json(siteContactResponse());
      }),
    );

    renderWithProviders(<SiteContactSettingsView />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Контакти" }),
    ).toBeInTheDocument();
    expect(screen.getByText(dict.siteContact.subheading)).toBeInTheDocument();
  });

  it("offers «Повторити» when the settings fail to load, and refetches", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/site-contact", () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ message: "boom" }, { status: 500 })
          : HttpResponse.json(siteContactResponse());
      }),
    );

    renderWithProviders(<SiteContactSettingsView />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(dict.siteContact.loadError);
    await userEvent.click(
      screen.getByRole("button", { name: dict.canon.retry }),
    );

    expect(
      await screen.findByDisplayValue("test@store.ua"),
    ).toBeInTheDocument();
  });
});

describe("SiteContactSettingsView — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const t = dict.siteContactForm;
  const c = dict.canon;
  const OPENED_AT = "2026-01-01T00:00:00.000Z";
  const FRESH_AT = "2026-01-02T12:00:00.000Z";
  const SAVED_AT = "2026-01-03T08:00:00.000Z";
  const COLLEAGUE_TELEGRAM = "https://t.me/casestore";

  beforeEach(() => {
    toastError.mockReset();
    mockPush.mockReset();
  });

  /**
   * A server that holds the row and enforces the lock: a PUT whose
   * `expectedUpdatedAt` is not the row's version is a 409 STALE_WRITE.
   */
  function stubServer() {
    const served: { current: Record<string, unknown> } = {
      current: siteContactResponse().data,
    };
    const putCalls: Record<string, unknown>[] = [];
    const colleagueSaves = (patch: Record<string, unknown>) => {
      served.current = { ...served.current, ...patch, updatedAt: FRESH_AT };
    };
    server.use(
      http.get("*/api/site-contact", () =>
        HttpResponse.json({ data: served.current }),
      ),
      http.put("*/api/admin/site-contact", async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        putCalls.push(body);
        if (body.expectedUpdatedAt !== served.current.updatedAt) {
          return HttpResponse.json(
            { statusCode: 409, error: "STALE_WRITE", message: "Changed" },
            { status: 409 },
          );
        }
        served.current = { ...served.current, ...body, updatedAt: SAVED_AT };
        delete served.current.expectedUpdatedAt;
        return HttpResponse.json({ data: served.current });
      }),
    );
    return { putCalls, colleagueSaves };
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
        <SiteContactSettingsView />
      </UnsavedChangesProvider>,
    );
  }

  const field = (name: string) => screen.getByRole("textbox", { name });
  const save = () => screen.getByRole("button", { name: t.submit });
  const menuLink = () => screen.getByRole("link", { name: "Замовлення" });

  /** The page is up; the operator changes the support email. */
  async function editEmail(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByDisplayValue("test@store.ua");
    await user.clear(field(t.email));
    await user.type(field(t.email), "new@store.ua");
  }

  it("shows the panel instead of a toast and keeps what was typed", async () => {
    const user = userEvent.setup();
    const { putCalls, colleagueSaves } = stubServer();
    renderGuarded();
    await editEmail(user);
    colleagueSaves({ telegramLink: COLLEAGUE_TELEGRAM });

    await user.click(save());

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(putCalls[0]).toMatchObject({ expectedUpdatedAt: OPENED_AT });
    expect(field(t.email)).toHaveValue("new@store.ua");
    expect(toastError).not.toHaveBeenCalled();
    expect(save()).toBeDisabled();
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const user = userEvent.setup();
    const { colleagueSaves } = stubServer();
    renderGuarded();
    await editEmail(user);
    colleagueSaves({ telegramLink: COLLEAGUE_TELEGRAM });
    await user.click(save());

    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() =>
      expect(field(t.telegramLink)).toHaveValue(COLLEAGUE_TELEGRAM),
    );
    expect(field(t.email)).toHaveValue("test@store.ua");
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched field", async () => {
    const user = userEvent.setup();
    const { putCalls, colleagueSaves } = stubServer();
    renderGuarded();
    await editEmail(user);
    colleagueSaves({ telegramLink: COLLEAGUE_TELEGRAM });
    await user.click(save());

    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(field(t.email)).toHaveValue("new@store.ua");
    await waitFor(() =>
      expect(field(t.telegramLink)).toHaveValue(COLLEAGUE_TELEGRAM),
    );

    await user.click(save());

    await waitFor(() => expect(putCalls).toHaveLength(2));
    expect(putCalls[1]).toMatchObject({
      expectedUpdatedAt: FRESH_AT,
      email: "new@store.ua",
      telegramLink: COLLEAGUE_TELEGRAM,
    });
    await waitFor(() =>
      expect(screen.queryByText(/Незбережені зміни/)).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("asks before a menu link drops a draft, and lets a clean or just-saved form go", async () => {
    const user = userEvent.setup();
    const { putCalls } = stubServer();
    renderGuarded();
    await screen.findByDisplayValue("test@store.ua");

    await user.click(menuLink());
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();

    await user.clear(field(t.email));
    await user.type(field(t.email), "new@store.ua");
    await user.click(menuLink());
    expect(await screen.findByText(c.unsavedLeaveTitle)).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument(),
    );

    await user.click(save());
    await waitFor(() => expect(putCalls).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByText(/Незбережені зміни/)).not.toBeInTheDocument(),
    );
    await user.click(menuLink());
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();
  });
});
