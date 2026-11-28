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
import { SeoSettingsView } from "./seo-settings-view";

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn(), push: mockPush }),
  usePathname: () => "/settings/seo",
}));

const toastError = jest.fn();
jest.mock("@/shared/ui/toast", () => ({
  toast: {
    success: jest.fn(),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

const SINGLETON_ID = "00000000-0000-0000-0000-000000000002";

function seoSettingsResponse(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      id: SINGLETON_ID,
      defaultMetaTitle: "CaseStore — аксесуари",
      defaultMetaDescription: "Магазин аксесуарів та Apple-техніки.",
      titleTemplate: "%s | CaseStore",
      defaultOgImage: null,
      noindexSite: false,
      llmsTxtSummary: null,
      additionalSameAsLinks: ["https://facebook.com/casestore"],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...overrides,
    },
  };
}

function stubHealth() {
  server.use(
    http.get("*/api/admin/seo-settings/health", () =>
      HttpResponse.json({
        data: {
          productsMissingMetaTitle: 0,
          productsTotal: 4,
          categoriesMissingMetaTitle: 0,
          categoriesTotal: 2,
          pagesMissingMetaTitle: 0,
          pagesTotal: 1,
          pagesMissingMetaDescription: 0,
          pagesThinContent: 0,
        },
      }),
    ),
  );
}

describe("SeoSettingsView (TASK-239)", () => {
  it("populates the form inputs from the fetched settings", async () => {
    stubHealth();
    server.use(
      http.get("*/api/seo-settings", () =>
        HttpResponse.json(seoSettingsResponse()),
      ),
    );

    renderWithProviders(<SeoSettingsView />);

    expect(
      await screen.findByDisplayValue("CaseStore — аксесуари"),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("%s | CaseStore")).toBeInTheDocument();
    // The sameAs textarea lives in the folded «Соцмережі» (TASK-1053).
    await userEvent.click(
      within(
        screen.getByRole("region", {
          name: dict.seoSettingsForm.sectionSocial,
        }),
      ).getByRole("button", { name: dict.canon.expand }),
    );
    expect(
      screen.getByDisplayValue("https://facebook.com/casestore"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: dict.seoSettingsForm.submit }),
    ).toBeInTheDocument();
  });

  it("shows the loading state while the query is pending", () => {
    server.use(
      http.get("*/api/seo-settings", async () => {
        await delay("infinite");
        return HttpResponse.json(seoSettingsResponse());
      }),
    );

    renderWithProviders(<SeoSettingsView />);

    expect(screen.getByText(dict.seoSettings.heading)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: dict.seoSettingsForm.submit }),
    ).not.toBeInTheDocument();
  });
});

describe("SeoSettingsView — by mockup Н2 (TASK-1053)", () => {
  const f = dict.seoSettingsForm;

  it("is titled «SEO» with a section nav whose links point at the sections", async () => {
    stubHealth();
    server.use(
      http.get("*/api/seo-settings", () =>
        HttpResponse.json(seoSettingsResponse()),
      ),
    );

    renderWithProviders(<SeoSettingsView />);

    expect(
      screen.getByRole("heading", { level: 2, name: "SEO" }),
    ).toBeInTheDocument();
    const nav = await screen.findByRole("navigation", {
      name: dict.seoSettings.navAria,
    });
    const targets = within(nav)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(targets).toEqual([
      "#seo-health",
      "#seo-store",
      "#seo-defaults",
      "#seo-social",
      "#seo-verification",
      "#seo-ai",
    ]);
    // Every target exists on the page.
    for (const target of targets) {
      expect(document.getElementById((target ?? "").slice(1))).not.toBeNull();
    }
  });

  it("marks «За замовчуванням» as needing attention while the default title is empty", async () => {
    stubHealth();
    server.use(
      http.get("*/api/seo-settings", () =>
        HttpResponse.json(seoSettingsResponse({ defaultMetaTitle: null })),
      ),
    );

    renderWithProviders(<SeoSettingsView />);

    const nav = await screen.findByRole("navigation", {
      name: dict.seoSettings.navAria,
    });
    expect(
      within(nav).getByRole("link", {
        name: `${dict.seoSettings.navNeedsAttention} ${f.sectionDefaults}`,
      }),
    ).toBeInTheDocument();
  });

  it("keeps the logo upload, in «Магазин і логотип»", async () => {
    stubHealth();
    server.use(
      http.get("*/api/seo-settings", () =>
        HttpResponse.json(seoSettingsResponse()),
      ),
    );

    renderWithProviders(<SeoSettingsView />);

    const store = await screen.findByRole("region", { name: f.sectionStore });
    expect(
      within(store).getByRole("button", { name: dict.storeLogo.upload }),
    ).toBeInTheDocument();
  });

  it("offers «Повторити» when the settings fail to load", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/seo-settings", () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ message: "boom" }, { status: 500 })
          : HttpResponse.json(seoSettingsResponse());
      }),
    );
    stubHealth();

    renderWithProviders(<SeoSettingsView />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      dict.seoSettings.loadError,
    );
    await userEvent.click(
      screen.getByRole("button", { name: dict.canon.retry }),
    );
    expect(
      await screen.findByDisplayValue("CaseStore — аксесуари"),
    ).toBeInTheDocument();
  });
});

describe("SeoSettingsView — «Прев'ю чернеток» (TASK-670, ДП-8)", () => {
  const t = dict.sitePreview;

  function stubSettings() {
    stubHealth();
    server.use(
      http.get("*/api/seo-settings", () =>
        HttpResponse.json(seoSettingsResponse()),
      ),
    );
  }

  it("offers «Відкликати всі прев'ю» and a nav entry with settings:seo", async () => {
    stubSettings();
    renderWithProviders(<SeoSettingsView />, {
      auth: { permissions: ["settings:seo"] },
    });

    const section = await screen.findByRole("region", {
      name: t.settingsHeading,
    });
    expect(
      within(section).getByRole("button", { name: t.revokeAll }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("navigation", { name: dict.seoSettings.navAria }))
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toContain("#seo-previews");
  });

  it("is absent without settings:seo", async () => {
    stubSettings();
    renderWithProviders(<SeoSettingsView />);

    await screen.findByDisplayValue("CaseStore — аксесуари");
    expect(
      screen.queryByRole("region", { name: t.settingsHeading }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: t.revokeAll }),
    ).not.toBeInTheDocument();
  });

  // TASK-1993. The form's sticky bar bleeds over <main>'s bottom padding
  // (`-mb-4 lg:-mb-6`), which shrinks the form box by 16/24 px. In this
  // `gap-4` column that collapsed the gap to the revoke card below lg and
  // laid the bar over the card's top border at lg+, so the card gets it back.
  it("keeps the revoke card clear of the sticky bar's bottom bleed", async () => {
    stubSettings();
    renderWithProviders(<SeoSettingsView />, {
      auth: { permissions: ["settings:seo"] },
    });

    const section = await screen.findByRole("region", {
      name: t.settingsHeading,
    });
    expect(section.parentElement).toHaveClass("pt-4", "lg:pt-6");
  });
});

describe("SeoSettingsView — a colleague saved first (TASK-2537, TASK-2538)", () => {
  const f = dict.seoSettingsForm;
  const c = dict.canon;
  const OPENED_AT = "2026-01-01T00:00:00.000Z";
  const FRESH_AT = "2026-01-02T12:00:00.000Z";
  const LOGO_AT = "2026-01-03T08:00:00.000Z";
  const SAVED_AT = "2026-01-04T08:00:00.000Z";
  const LOGO_URL = "http://localhost:3001/uploads/branding/logo.webp";
  const COLLEAGUE_TITLE = "Колега змінив заголовок";

  beforeEach(() => {
    toastError.mockReset();
    mockPush.mockReset();
  });

  /**
   * A server that holds the row and enforces the lock: a PUT whose
   * `expectedUpdatedAt` is not the row's version is a 409 STALE_WRITE. The
   * logo upload moves the version and answers with the whole row.
   */
  function stubServer() {
    stubHealth();
    const served: { current: Record<string, unknown> } = {
      current: seoSettingsResponse().data,
    };
    const putCalls: Record<string, unknown>[] = [];
    const colleagueSaves = (patch: Record<string, unknown>, at: string) => {
      served.current = { ...served.current, ...patch, updatedAt: at };
    };
    server.use(
      http.get("*/api/seo-settings", () =>
        HttpResponse.json({ data: served.current }),
      ),
      http.post("*/api/admin/seo-settings/logo", () => {
        served.current = {
          ...served.current,
          logoUrl: LOGO_URL,
          updatedAt: LOGO_AT,
        };
        return HttpResponse.json({ data: served.current });
      }),
      http.put("*/api/admin/seo-settings", async ({ request }) => {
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
        <SeoSettingsView />
      </UnsavedChangesProvider>,
    );
  }

  const siteName = () => screen.getByLabelText(f.siteName);
  const defaultTitle = () => screen.getByLabelText(f.defaultMetaTitle);
  const save = () => screen.getByRole("button", { name: f.submit });
  const menuLink = () => screen.getByRole("link", { name: "Замовлення" });
  const uploadLogo = (user: ReturnType<typeof userEvent.setup>) =>
    user.upload(
      screen.getByTestId("single-image-upload-input"),
      new File(["<svg xmlns='http://www.w3.org/2000/svg'/>"], "logo.svg", {
        type: "image/svg+xml",
      }),
    );

  /** The page is up; the operator types a store name. */
  async function typeName(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByDisplayValue("CaseStore — аксесуари");
    await user.type(siteName(), "Аксесуарня");
  }

  it("shows the panel instead of a toast and keeps what was typed", async () => {
    const user = userEvent.setup();
    const { putCalls, colleagueSaves } = stubServer();
    renderGuarded();
    await typeName(user);
    colleagueSaves({ defaultMetaTitle: COLLEAGUE_TITLE }, FRESH_AT);

    await user.click(save());

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(putCalls[0]).toMatchObject({ expectedUpdatedAt: OPENED_AT });
    expect(siteName()).toHaveValue("Аксесуарня");
    expect(toastError).not.toHaveBeenCalled();
    expect(save()).toBeDisabled();
  });

  it("«Перечитати» drops the draft and shows the colleague's version", async () => {
    const user = userEvent.setup();
    const { colleagueSaves } = stubServer();
    renderGuarded();
    await typeName(user);
    colleagueSaves({ defaultMetaTitle: COLLEAGUE_TITLE }, FRESH_AT);
    await user.click(save());

    await user.click(
      await screen.findByRole("button", { name: c.staleWriteReload }),
    );

    await waitFor(() => expect(defaultTitle()).toHaveValue(COLLEAGUE_TITLE));
    expect(siteName()).toHaveValue("");
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
  });

  it("«Залишити мої зміни» saves the draft against the fresh version, with the colleague's untouched field", async () => {
    const user = userEvent.setup();
    const { putCalls, colleagueSaves } = stubServer();
    renderGuarded();
    await typeName(user);
    colleagueSaves({ defaultMetaTitle: COLLEAGUE_TITLE }, FRESH_AT);
    await user.click(save());

    await user.click(
      await screen.findByRole("button", { name: c.staleWriteKeepMine }),
    );
    await waitFor(() =>
      expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument(),
    );
    expect(siteName()).toHaveValue("Аксесуарня");
    await waitFor(() => expect(defaultTitle()).toHaveValue(COLLEAGUE_TITLE));

    await user.click(save());

    await waitFor(() => expect(putCalls).toHaveLength(2));
    expect(putCalls[1]).toMatchObject({
      expectedUpdatedAt: FRESH_AT,
      siteName: "Аксесуарня",
      defaultMetaTitle: COLLEAGUE_TITLE,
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
    await screen.findByDisplayValue("CaseStore — аксесуари");

    await user.click(menuLink());
    expect(screen.queryByText(c.unsavedLeaveTitle)).not.toBeInTheDocument();

    await user.type(siteName(), "Аксесуарня");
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

  it("a logo change mid-edit, then «Зберегти» in the same tab: no panel, both changes kept", async () => {
    const user = userEvent.setup();
    const { putCalls } = stubServer();
    renderGuarded();
    await typeName(user);

    await uploadLogo(user);
    await waitFor(() =>
      expect(screen.getByAltText(dict.storeLogo.alt)).toHaveAttribute(
        "src",
        LOGO_URL,
      ),
    );
    expect(siteName()).toHaveValue("Аксесуарня");

    await user.click(save());

    await waitFor(() => expect(putCalls).toHaveLength(1));
    expect(putCalls[0]).toMatchObject({
      expectedUpdatedAt: LOGO_AT,
      siteName: "Аксесуарня",
    });
    await waitFor(() =>
      expect(screen.queryByText(/Незбережені зміни/)).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(c.staleWriteTitle)).not.toBeInTheDocument();
    expect(siteName()).toHaveValue("Аксесуарня");
    expect(screen.getByAltText(dict.storeLogo.alt)).toHaveAttribute(
      "src",
      LOGO_URL,
    );
  });

  it("a colleague's save that rode along in the logo's answer is still refused", async () => {
    const user = userEvent.setup();
    const { putCalls, colleagueSaves } = stubServer();
    renderGuarded();
    await typeName(user);
    colleagueSaves({ defaultMetaTitle: COLLEAGUE_TITLE }, FRESH_AT);

    await uploadLogo(user);
    await waitFor(() =>
      expect(screen.getByAltText(dict.storeLogo.alt)).toHaveAttribute(
        "src",
        LOGO_URL,
      ),
    );
    await user.click(save());

    expect(await screen.findByText(c.staleWriteTitle)).toBeInTheDocument();
    expect(putCalls[0]).toMatchObject({ expectedUpdatedAt: OPENED_AT });
    expect(siteName()).toHaveValue("Аксесуарня");
  });
});
