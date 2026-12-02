import {
  renderWithProviders,
  screen,
  fireEvent,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { http, HttpResponse } from "msw";
import { server } from "@/shared/test/msw-server";
import { makeLaunchChecklist } from "@/shared/test/msw-handlers";
import { dict } from "@/shared/config";
import { RETURNS_SCENARIO } from "@/features/return-decide/scenario";
import { STAFF_SCENARIO } from "@/features/staff-create/scenario";
import { AdminHeader } from "./admin-header";

// LogoutButton (rendered inside the header) calls useRouter; the account menu
// and the help sheet read the current route.
let mockPathname = "/";
const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
  usePathname: () => mockPathname,
}));

// Decouple the header from the real auth context/logout mutation — this suite
// asserts the header's contract, not sign-in state. The session is swapped per
// test: owner by default, a deputy or a manager where the role line matters.
interface MockSession {
  email: string | null;
  role: string;
  isOwner: boolean;
  isAdmin: boolean;
  permissions: string[];
}
let mockSession: MockSession;
const mockLogoutMutate = jest.fn();

jest.mock("@/entities/session", () => ({
  useAuth: () => {
    const can = (key: string) =>
      mockSession.isAdmin || mockSession.permissions.includes(key);
    return {
      userId: "admin-1",
      accessToken: null,
      isAuthenticated: true,
      isStaff: true,
      isInitializing: false,
      arePermissionsLoading: false,
      ...mockSession,
      can,
      canAll: (keys: string[]) => keys.every(can),
      setTokens: jest.fn(),
      clearTokens: jest.fn(),
    };
  },
  useAuthControllerLogout: () => ({
    mutate: mockLogoutMutate,
    isPending: false,
  }),
}));

const OWNER: MockSession = {
  email: null,
  role: "ADMIN",
  isOwner: true,
  isAdmin: true,
  permissions: [],
};

beforeEach(() => {
  mockSession = { ...OWNER };
  mockPathname = "/";
  mockLogoutMutate.mockReset();
  mockReplace.mockReset();
});

function renderHeader() {
  return renderWithProviders(
    <AdminHeader mobileNavOpen={false} onOpenMobileNav={jest.fn()} />,
  );
}

async function openAccountMenu() {
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: dict.header.accountMenu }),
  );
  return { user, menu: await screen.findByRole("menu") };
}

describe("AdminHeader — mobile burger", () => {
  it("renders the burger with its aria-label and aria-expanded=false when closed", () => {
    renderHeader();

    const burger = screen.getByRole("button", { name: dict.header.openMenu });
    expect(burger).toHaveAttribute("aria-expanded", "false");
  });

  it("reflects aria-expanded=true when the drawer is open", () => {
    renderWithProviders(
      <AdminHeader mobileNavOpen onOpenMobileNav={jest.fn()} />,
    );

    expect(
      screen.getByRole("button", { name: dict.header.openMenu }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("calls onOpenMobileNav when the burger is clicked", () => {
    const onOpenMobileNav = jest.fn();
    renderWithProviders(
      <AdminHeader mobileNavOpen={false} onOpenMobileNav={onOpenMobileNav} />,
    );

    fireEvent.click(screen.getByRole("button", { name: dict.header.openMenu }));

    expect(onOpenMobileNav).toHaveBeenCalledTimes(1);
  });
});

describe("AdminHeader — identity label (TASK-255)", () => {
  it("renders the admin's email when the profile fetch resolved", () => {
    mockSession.email = "owner@store.ua";

    renderHeader();

    expect(screen.getByText("owner@store.ua")).toBeInTheDocument();
    expect(screen.queryByText(dict.header.adminLabel)).not.toBeInTheDocument();
  });

  it("falls back to the generic admin label when email is null", () => {
    renderHeader();

    expect(screen.getByText(dict.header.adminLabel)).toBeInTheDocument();
  });
});

describe("AdminHeader — account menu (TASK-1034)", () => {
  it("lists the email, the role line, «Мій профіль» and «Вийти»", async () => {
    mockSession.email = "owner@store.ua";
    renderHeader();

    const { menu } = await openAccountMenu();

    expect(within(menu).getByText("owner@store.ua")).toBeInTheDocument();
    expect(within(menu).getByText(dict.header.roleOwner)).toBeInTheDocument();
    expect(
      within(menu).getByRole("menuitem", { name: dict.header.profile }),
    ).toHaveAttribute("href", "/profile");
    expect(
      within(menu).getByRole("menuitem", { name: dict.common.signOut }),
    ).toBeInTheDocument();
  });

  it.each([
    [
      "a deputy admin",
      { isOwner: false, isAdmin: true },
      dict.header.roleAdmin,
    ],
    [
      "a manager",
      { isOwner: false, isAdmin: false, role: "MANAGER" },
      dict.header.roleManager,
    ],
  ])("names %s in the role line", async (_who, session, label) => {
    // An email, so the identity line is not the «Адміністратор» fallback.
    mockSession = { ...OWNER, email: "staff@store.ua", ...session };
    renderHeader();

    const { menu } = await openAccountMenu();

    expect(within(menu).getByText(label)).toBeInTheDocument();
  });

  it("keeps the standalone sign-out button in the header", () => {
    renderHeader();

    expect(
      screen.getByRole("button", { name: dict.common.signOut }),
    ).toBeInTheDocument();
  });

  it("signs out from «Вийти» in the menu", async () => {
    renderHeader();

    const { user, menu } = await openAccountMenu();
    await user.click(
      within(menu).getByRole("menuitem", { name: dict.common.signOut }),
    );

    expect(mockLogoutMutate).toHaveBeenCalledTimes(1);
  });

  it("lights the trigger and «Мій профіль» on /profile", async () => {
    mockPathname = "/profile";
    renderHeader();

    expect(
      screen.getByRole("button", { name: dict.header.accountMenu }),
    ).toHaveAttribute("data-active", "true");

    const { menu } = await openAccountMenu();
    expect(
      within(menu).getByRole("menuitem", { name: dict.header.profile }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("does not light the trigger elsewhere", () => {
    mockPathname = "/orders";
    renderHeader();

    expect(
      screen.getByRole("button", { name: dict.header.accountMenu }),
    ).not.toHaveAttribute("data-active");
  });
});

describe("AdminHeader — section help (TASK-1034/1035)", () => {
  async function openHelp() {
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: dict.header.sectionHelp }),
    );
    return screen.findByRole("dialog");
  }

  it("opens a sheet for the current section with what it does and the manager's rights", async () => {
    mockPathname = "/orders/abc";
    mockSession = {
      ...OWNER,
      isOwner: false,
      isAdmin: false,
      role: "MANAGER",
      permissions: ["orders:read", "orders:write"],
    };
    renderHeader();

    const sheet = await openHelp();

    expect(
      within(sheet).getByRole("heading", {
        name: dict.header.sectionHelpTitle(dict.nav.orders),
      }),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByText(dict.header.sectionHelpWhat),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByText(/Нові замовлення — вкладка «Нові»/),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByText(
        dict.header.sectionHelpCan(
          "переглядати замовлення й змінювати статуси та ТТН",
        ),
      ),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByText(
        dict.header.sectionHelpCannot(
          "бачити платежі, повертати гроші й виправляти помилкову мітку «Кошти повернено»",
          dict.nav.staff,
        ),
      ),
    ).toBeInTheDocument();
  });

  it("tells an owner they hold every right here", async () => {
    mockPathname = "/products";
    renderHeader();

    const sheet = await openHelp();

    expect(
      within(sheet).getByRole("heading", {
        name: dict.header.sectionHelpTitle(dict.nav.products),
      }),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByText(dict.header.sectionHelpAllRights),
    ).toBeInTheDocument();
  });

  it("names «Пристрої» on a device-model route", async () => {
    mockPathname = "/devices/models/new";
    renderHeader();

    const sheet = await openHelp();

    expect(
      within(sheet).getByRole("heading", {
        name: dict.header.sectionHelpTitle(dict.nav.devices),
      }),
    ).toBeInTheDocument();
  });

  it("says a manager with no right here may only read the description", async () => {
    mockPathname = "/brands";
    mockSession = {
      ...OWNER,
      isOwner: false,
      isAdmin: false,
      role: "MANAGER",
      permissions: [],
    };
    renderHeader();

    const sheet = await openHelp();

    expect(within(sheet).queryByText(/^Ви можете/)).not.toBeInTheDocument();
    expect(
      within(sheet).getByText(
        dict.header.sectionHelpCannot(
          "переглядати бренди й створювати й змінювати бренди",
          dict.nav.staff,
        ),
      ),
    ).toBeInTheDocument();
  });

  it("tells a view-only manager they may look but not change (TASK-666)", async () => {
    mockPathname = "/brands";
    mockSession = {
      ...OWNER,
      isOwner: false,
      isAdmin: false,
      role: "MANAGER",
      permissions: ["brands:read"],
    };
    renderHeader();

    const sheet = await openHelp();

    expect(
      within(sheet).getByText(dict.header.sectionHelpCan("переглядати бренди")),
    ).toBeInTheDocument();
    expect(
      within(sheet).getByText(
        dict.header.sectionHelpCannot(
          "створювати й змінювати бренди",
          dict.nav.staff,
        ),
      ),
    ).toBeInTheDocument();
  });

  it("is reachable from the account menu too (mobile has no room for the book)", async () => {
    mockPathname = "/orders";
    renderHeader();

    const { user, menu } = await openAccountMenu();
    await user.click(
      within(menu).getByRole("menuitem", { name: dict.header.sectionHelp }),
    );

    expect(
      await screen.findByRole("heading", {
        name: dict.header.sectionHelpTitle(dict.nav.orders),
      }),
    ).toBeInTheDocument();
  });

  describe("«Показати список «Запуск магазину»» (TASK-2528)", () => {
    const restoreName = dict.header.sectionHelpLaunchRestore;

    function serveHidden() {
      const requests: string[] = [];
      server.use(
        http.get("*/api/admin/dashboard/launch", () => {
          requests.push("GET");
          return HttpResponse.json({
            data: makeLaunchChecklist({ hidden: true }),
          });
        }),
      );
      return requests;
    }

    it("is offered on the dashboard while the list is hidden; it brings it back and closes", async () => {
      serveHidden();
      const bodies: unknown[] = [];
      server.use(
        http.put("*/api/admin/dashboard/launch/hidden", async ({ request }) => {
          bodies.push(await request.json());
          return HttpResponse.json({ data: makeLaunchChecklist() });
        }),
      );
      mockPathname = "/";
      renderHeader();

      const sheet = await openHelp();
      const user = userEvent.setup();
      await user.click(
        await within(sheet).findByRole("button", { name: restoreName }),
      );

      await waitFor(() => expect(bodies).toEqual([{ hidden: false }]));
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
    });

    it("is not asked for on any other section", async () => {
      const requests = serveHidden();
      mockPathname = "/orders";
      renderHeader();

      const sheet = await openHelp();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(requests).toEqual([]);
      expect(
        within(sheet).queryByRole("button", { name: restoreName }),
      ).not.toBeInTheDocument();
    });

    it("is not offered to a manager", async () => {
      const requests = serveHidden();
      mockSession = {
        ...OWNER,
        isOwner: false,
        isAdmin: false,
        role: "MANAGER",
        permissions: ["analytics:read"],
      };
      mockPathname = "/";
      renderHeader();

      const sheet = await openHelp();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(requests).toEqual([]);
      expect(
        within(sheet).queryByRole("button", { name: restoreName }),
      ).not.toBeInTheDocument();
    });
  });
});

describe("AdminHeader — section help «Сценарії» (TASK-2526)", () => {
  const MANAGER: MockSession = {
    ...OWNER,
    isOwner: false,
    isAdmin: false,
    role: "MANAGER",
  };

  const stepById = (id: string) =>
    RETURNS_SCENARIO.steps.find((step) => step.id === id)!;

  async function openScenarios() {
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: dict.header.sectionHelp }),
    );
    const sheet = await screen.findByRole("dialog");
    await user.click(
      within(sheet).getByRole("tab", {
        name: dict.header.sectionHelpTabScenarios,
      }),
    );
    return { user, sheet };
  }

  async function expandReturns(
    user: ReturnType<typeof userEvent.setup>,
    sheet: HTMLElement,
  ) {
    const toggle = within(sheet).getByRole("button", {
      name: RETURNS_SCENARIO.title,
    });
    await user.click(toggle);
    return toggle;
  }

  it("opens on «Про розділ», with «Сценарії» beside it", async () => {
    mockPathname = "/returns/abc";
    renderHeader();

    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: dict.header.sectionHelp }),
    );
    const sheet = await screen.findByRole("dialog");

    expect(
      within(sheet).getByRole("tab", { name: dict.header.sectionHelpTabAbout }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      within(sheet).getByRole("tab", {
        name: dict.header.sectionHelpTabScenarios,
      }),
    ).toHaveAttribute("aria-selected", "false");
    expect(
      within(sheet).getByText(dict.header.sectionHelpWhat),
    ).toBeInTheDocument();
  });

  it("lists the returns scenario under «Для цього екрана» on a return, collapsed", async () => {
    mockPathname = "/returns/abc";
    renderHeader();

    const { user, sheet } = await openScenarios();

    const here = within(sheet).getByRole("region", {
      name: dict.header.scenariosHere,
    });
    const toggle = within(here).getByRole("button", {
      name: RETURNS_SCENARIO.title,
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(here).getByText(RETURNS_SCENARIO.summary)).toBeVisible();
    // It is listed here only — not again under «Усі сценарії».
    const all = within(sheet).queryByRole("region", {
      name: dict.header.scenariosAll,
    });
    if (all) {
      expect(
        within(all).queryByRole("button", { name: RETURNS_SCENARIO.title }),
      ).not.toBeInTheDocument();
    }
    expect(
      within(sheet).queryByText(RETURNS_SCENARIO.steps[0].do),
    ).not.toBeVisible();

    await expandReturns(user, sheet);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const list = document.getElementById(
      toggle.getAttribute("aria-controls") ?? "",
    );
    expect(list).not.toBeNull();
    const steps = within(list!).getAllByRole("listitem");
    expect(steps).toHaveLength(RETURNS_SCENARIO.steps.length);
    RETURNS_SCENARIO.steps.forEach((step, index) => {
      if (step.route === "/returns/[id]") {
        expect(steps[index]).toHaveAttribute("aria-current", "step");
        expect(
          within(steps[index]).getByText(dict.header.scenarioYouAreHere),
        ).toBeInTheDocument();
      } else {
        expect(steps[index]).not.toHaveAttribute("aria-current");
      }
      expect(
        within(steps[index]).getByText(
          dict.header.scenarioStep(index + 1, RETURNS_SCENARIO.steps.length),
        ),
      ).toBeInTheDocument();
      expect(within(steps[index]).getByText(step.do)).toBeVisible();
    });
  });

  it("shows only «Усі сценарії» on a screen no scenario visits", async () => {
    mockPathname = "/brands";
    renderHeader();

    const { sheet } = await openScenarios();

    expect(
      within(sheet).queryByRole("region", { name: dict.header.scenariosHere }),
    ).not.toBeInTheDocument();
    expect(
      within(
        within(sheet).getByRole("region", { name: dict.header.scenariosAll }),
      ).getByRole("button", { name: RETURNS_SCENARIO.title }),
    ).toBeInTheDocument();
  });

  it("tells a manager without payments:refund which right the payout needs", async () => {
    mockPathname = "/returns/abc";
    mockSession = {
      ...MANAGER,
      permissions: ["returns:read", "returns:write", "orders:read"],
    };
    renderHeader();

    const { user, sheet } = await openScenarios();
    await expandReturns(user, sheet);

    const payout = stepById("returns.payout");
    const payoutItem = within(sheet).getByText(payout.do).closest("li");
    expect(payoutItem).not.toBeNull();
    expect(
      within(payoutItem!).getByText(
        dict.header.scenarioNeedsRight(payout.rights![0].phrase),
      ),
    ).toBeInTheDocument();
    // Without the right the step promises nothing — no way into its screen.
    expect(
      within(payoutItem!).queryByRole("link", {
        name: dict.header.scenarioOpenScreen,
      }),
    ).not.toBeInTheDocument();
    // A right the manager holds is not mentioned, and that step keeps its link.
    expect(
      within(sheet).queryByText(
        dict.header.scenarioNeedsRight(
          stepById("returns.decide").rights![0].phrase,
        ),
      ),
    ).not.toBeInTheDocument();
    const decideItem = within(sheet)
      .getByText(stepById("returns.decide").do)
      .closest("li");
    expect(
      within(decideItem!).getByRole("link", {
        name: dict.header.scenarioOpenScreen,
      }),
    ).toBeInTheDocument();
  });

  it("shows the owner and a deputy admin the same returns scenario", async () => {
    mockPathname = "/returns/abc";

    // The returns scenario has no owner-only step, so nothing in it differs.
    // Scoped to its own steps: the staff scenario's owner-only step does
    // differ for a deputy, on purpose (the next test).
    const contentFor = async (session: MockSession) => {
      mockSession = session;
      const view = renderHeader();
      const { user, sheet } = await openScenarios();
      const toggle = await expandReturns(user, sheet);
      const list = document.getElementById(
        toggle.getAttribute("aria-controls") ?? "",
      );
      expect(list).not.toBeNull();
      expect(
        within(list!).queryByText(/попросіть власника|власник магазину/),
      ).not.toBeInTheDocument();
      const text = list!.textContent;
      view.unmount();
      return text;
    };

    const owner = await contentFor({ ...OWNER });
    const deputy = await contentFor({
      ...OWNER,
      isOwner: false,
      isAdmin: true,
    });
    expect(deputy).toBe(owner);
  });

  it("tells a deputy admin, not the owner, that an owner-only step is the owner's", async () => {
    mockPathname = "/staff";
    const ownerOnly = STAFF_SCENARIO.steps.filter((step) => step.ownerOnly);
    expect(ownerOnly.length).toBeGreaterThan(0);

    /** Per step of the staff scenario: does it carry the owner-only line? */
    const ownerLinesFor = async (session: MockSession) => {
      mockSession = session;
      const view = renderHeader();
      const { user, sheet } = await openScenarios();
      await user.click(
        within(sheet).getByRole("button", { name: STAFF_SCENARIO.title }),
      );
      const lines = STAFF_SCENARIO.steps.map((step) => {
        const item = within(sheet).getByText(step.do).closest("li");
        expect(item).not.toBeNull();
        return (
          within(item!).queryByText(dict.header.scenarioOwnerOnly) !== null
        );
      });
      view.unmount();
      return lines;
    };

    expect(await ownerLinesFor({ ...OWNER })).toEqual(
      STAFF_SCENARIO.steps.map(() => false),
    );
    expect(
      await ownerLinesFor({ ...OWNER, isOwner: false, isAdmin: true }),
    ).toEqual(STAFF_SCENARIO.steps.map((step) => step.ownerOnly === true));
  });

  describe("«Закріпити» (TASK-2570)", () => {
    beforeEach(() => window.localStorage.clear());

    const pinButton = (sheet: HTMLElement, title: string) => {
      const card = within(sheet)
        .getByRole("button", { name: title })
        .closest("li");
      expect(card).not.toBeNull();
      return within(card!).getByRole("button", {
        name: dict.header.scenarioPin,
      });
    };

    it("is on every card without expanding it, unpressed", async () => {
      mockPathname = "/returns/abc";
      renderHeader();
      const { sheet } = await openScenarios();

      const buttons = within(sheet).getAllByRole("button", {
        name: dict.header.scenarioPin,
      });
      expect(buttons.length).toBeGreaterThan(0);
      for (const button of buttons) {
        expect(button).toBeVisible();
        expect(button).toHaveAttribute("aria-pressed", "false");
      }
      expect(
        pinButton(sheet, RETURNS_SCENARIO.title),
      ).toHaveAccessibleDescription(RETURNS_SCENARIO.title);
    });

    it("pins on the first step done on this screen and closes the sheet", async () => {
      mockPathname = "/returns/abc";
      renderHeader();
      const { user, sheet } = await openScenarios();

      await user.click(pinButton(sheet, RETURNS_SCENARIO.title));

      expect(
        JSON.parse(window.localStorage.getItem("admin.scenario.pinned")!),
      ).toEqual({
        version: 1,
        scenarioId: RETURNS_SCENARIO.id,
        step: RETURNS_SCENARIO.steps.findIndex(
          (step) => step.route === "/returns/[id]",
        ),
      });
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
    });

    it("pins on the first step on a screen the scenario does not visit", async () => {
      mockPathname = "/brands";
      renderHeader();
      const { user, sheet } = await openScenarios();

      await user.click(pinButton(sheet, STAFF_SCENARIO.title));

      expect(
        JSON.parse(window.localStorage.getItem("admin.scenario.pinned")!),
      ).toMatchObject({ scenarioId: STAFF_SCENARIO.id, step: 0 });
    });

    it("shows the pinned one pressed; pressing it unpins, pinning another replaces", async () => {
      mockPathname = "/returns/abc";
      window.localStorage.setItem(
        "admin.scenario.pinned",
        JSON.stringify({
          version: 1,
          scenarioId: RETURNS_SCENARIO.id,
          step: 2,
        }),
      );
      renderHeader();
      const { user, sheet } = await openScenarios();

      const returns = pinButton(sheet, RETURNS_SCENARIO.title);
      const staff = pinButton(sheet, STAFF_SCENARIO.title);
      expect(returns).toHaveAttribute("aria-pressed", "true");
      expect(staff).toHaveAttribute("aria-pressed", "false");

      await user.click(returns);
      expect(window.localStorage.getItem("admin.scenario.pinned")).toBeNull();
      expect(returns).toHaveAttribute("aria-pressed", "false");
      // Unpinning leaves the sheet open.
      expect(screen.getByRole("dialog")).toBeInTheDocument();

      await user.click(returns);
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
      const reopened = await openScenarios();
      await reopened.user.click(
        pinButton(reopened.sheet, STAFF_SCENARIO.title),
      );
      expect(
        JSON.parse(window.localStorage.getItem("admin.scenario.pinned")!),
      ).toMatchObject({ scenarioId: STAFF_SCENARIO.id });
    });
  });

  it("links every step to its screen and closes the sheet on the way", async () => {
    mockPathname = "/returns/abc";
    renderHeader();

    const { user, sheet } = await openScenarios();
    await expandReturns(user, sheet);

    const links = within(sheet).getAllByRole("link", {
      name: dict.header.scenarioOpenScreen,
    });
    expect(links.map((link) => link.getAttribute("href"))).toEqual(
      RETURNS_SCENARIO.steps
        .filter((step) => !step.surface)
        .map((step) => step.entry),
    );

    // jsdom cannot navigate; the sheet closing is what is under test.
    links[0].addEventListener("click", (event) => event.preventDefault());
    await user.click(links[0]);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });
});
