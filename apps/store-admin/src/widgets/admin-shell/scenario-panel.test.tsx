import { act, fireEvent } from "@testing-library/react";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { dict } from "@/shared/config";
import {
  PINNED_SCENARIO_KEY,
  pinScenario,
  readPinnedScenario,
} from "@/shared/lib/scenario";
import {
  UnsavedChangesProvider,
  useUnsavedChangesGuard,
} from "@/shared/lib/unsaved-changes";
import { ORDERS_SCENARIO } from "@/features/order-status-update/scenario";
import { LAUNCH_SCENARIO } from "@/features/site-contact-form/scenario";
import { PROMO_SCENARIO } from "@/features/discount-form/scenario";
import { RETURNS_SCENARIO } from "@/features/return-decide/scenario";
import { STAFF_SCENARIO } from "@/features/staff-create/scenario";
import { ScenarioPanel } from "./scenario-panel";

let mockPathname = "/";
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn() }),
  usePathname: () => mockPathname,
}));

interface MockSession {
  isOwner: boolean;
  isAdmin: boolean;
  permissions: string[];
}
let mockSession: MockSession;
jest.mock("@/entities/session", () => ({
  useAuth: () => ({
    ...mockSession,
    can: (key: string) =>
      mockSession.isAdmin || mockSession.permissions.includes(key),
  }),
}));

const OWNER: MockSession = { isOwner: true, isAdmin: true, permissions: [] };

beforeEach(() => {
  window.localStorage.clear();
  mockPathname = "/";
  mockPush.mockReset();
  mockSession = { ...OWNER };
});

function Form({ dirty }: { dirty: boolean }) {
  useUnsavedChangesGuard(dirty);
  return null;
}

function renderPanel({ dirty = false }: { dirty?: boolean } = {}) {
  return renderWithProviders(
    <UnsavedChangesProvider>
      <Form dirty={dirty} />
      <ScenarioPanel />
    </UnsavedChangesProvider>,
  );
}

const panelName = (title: string) => dict.header.scenarioPanelLabel(title);
const getPanel = (title: string) =>
  screen.getByRole("complementary", { name: panelName(title) });
const indexOf = (scenario: typeof ORDERS_SCENARIO, id: string) =>
  scenario.steps.findIndex((step) => step.id === id);
const storedStep = () => readPinnedScenario()?.step;

describe("ScenarioPanel (TASK-2570)", () => {
  it("renders nothing while no scenario is pinned", () => {
    renderPanel();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("renders nothing for a pin the registry does not know", () => {
    window.localStorage.setItem(
      PINNED_SCENARIO_KEY,
      JSON.stringify({ version: 1, scenarioId: "gone", step: 0 }),
    );
    renderPanel();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("shows the pinned step with «Ви тут» when the address is its screen", () => {
    mockPathname = "/orders/o1";
    pinScenario("orders", 0);
    renderPanel();

    const panel = getPanel(ORDERS_SCENARIO.title);
    const step = ORDERS_SCENARIO.steps[0];
    expect(within(panel).getByText(step.do)).toBeInTheDocument();
    expect(
      within(panel).getByText(
        dict.header.scenarioStep(1, ORDERS_SCENARIO.steps.length),
      ),
    ).toBeInTheDocument();
    expect(
      within(panel).getAllByText(dict.header.scenarioYouAreHere).length,
    ).toBeGreaterThan(0);
    const live = panel.querySelector('[aria-live="polite"]');
    expect(live).toHaveAttribute("aria-current", "step");
    expect(live).toHaveTextContent(step.do);
    expect(
      within(panel).queryByRole("link", {
        name: dict.header.scenarioOpenScreen,
      }),
    ).not.toBeInTheDocument();
  });

  it("links to the step's screen elsewhere, and not on its entry", () => {
    pinScenario("orders", 0);
    const view = renderPanel();

    const panel = getPanel(ORDERS_SCENARIO.title);
    expect(
      within(panel).queryByText(dict.header.scenarioYouAreHere),
    ).not.toBeInTheDocument();
    expect(panel.querySelector('[aria-live="polite"]')).not.toHaveAttribute(
      "aria-current",
    );
    expect(
      within(panel).getByRole("link", { name: dict.header.scenarioOpenScreen }),
    ).toHaveAttribute("href", ORDERS_SCENARIO.steps[0].entry);

    view.unmount();
    mockPathname = ORDERS_SCENARIO.steps[0].entry;
    renderPanel();
    expect(
      screen.queryByRole("link", { name: dict.header.scenarioOpenScreen }),
    ).not.toBeInTheDocument();
  });

  it("marks a step outside the panel and offers no link for it", () => {
    const payment = indexOf(LAUNCH_SCENARIO, "launch.payment");
    expect(LAUNCH_SCENARIO.steps[payment].surface).toBeDefined();
    pinScenario("launch", payment);
    renderPanel();

    const panel = getPanel(LAUNCH_SCENARIO.title);
    expect(
      within(panel).getAllByText(dict.header.scenarioOutsidePanel).length,
    ).toBeGreaterThan(0);
    expect(
      within(panel).queryByText(dict.header.scenarioYouAreHere),
    ).not.toBeInTheDocument();
    expect(
      within(panel).queryByRole("link", {
        name: dict.header.scenarioOpenScreen,
      }),
    ).not.toBeInTheDocument();
  });

  it("does not move the step when the address changes", () => {
    mockPathname = "/orders/o1";
    pinScenario("orders", 0);
    const view = renderPanel();

    mockPathname = "/orders";
    view.rerender(
      <UnsavedChangesProvider>
        <ScenarioPanel />
      </UnsavedChangesProvider>,
    );
    expect(storedStep()).toBe(0);
    expect(
      within(getPanel(ORDERS_SCENARIO.title)).getByText(
        ORDERS_SCENARIO.steps[0].do,
      ),
    ).toBeInTheDocument();
  });

  it("«Далі» stays on this screen when the next step is done here, and keeps focus", async () => {
    mockPathname = "/orders/o1";
    pinScenario("orders", 0);
    renderPanel();
    const user = userEvent.setup();

    const next = screen.getByRole("button", { name: dict.header.scenarioNext });
    await user.click(next);

    expect(mockPush).not.toHaveBeenCalled();
    expect(storedStep()).toBe(1);
    expect(screen.getByText(ORDERS_SCENARIO.steps[1].do)).toBeInTheDocument();
    expect(next).toHaveFocus();
  });

  it("«Далі» stays when the next step is outside the panel", async () => {
    mockPathname = "/discounts/new";
    pinScenario("promo", 0);
    expect(PROMO_SCENARIO.steps[1].surface).toBeDefined();
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: dict.header.scenarioNext }),
    );
    expect(mockPush).not.toHaveBeenCalled();
    expect(storedStep()).toBe(1);
  });

  it("«Далі» opens the next step's screen when it is elsewhere", async () => {
    mockPathname = "/orders/o1";
    const debt = indexOf(ORDERS_SCENARIO, "orders.debt");
    pinScenario("orders", debt - 1);
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: dict.header.scenarioNext }),
    );
    expect(mockPush).toHaveBeenCalledWith(ORDERS_SCENARIO.steps[debt].entry);
    expect(storedStep()).toBe(debt);
  });

  it("does not move the step when a dirty form's «Залишитись» cancels «Далі»", async () => {
    mockPathname = "/orders/o1";
    const debt = indexOf(ORDERS_SCENARIO, "orders.debt");
    pinScenario("orders", debt - 1);
    renderPanel({ dirty: true });
    const user = userEvent.setup();

    await user.click(
      screen.getByRole("button", { name: dict.header.scenarioNext }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: dict.canon.unsavedLeaveStay,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument(),
    );
    expect(mockPush).not.toHaveBeenCalled();
    expect(storedStep()).toBe(debt - 1);

    await user.click(
      screen.getByRole("button", { name: dict.header.scenarioNext }),
    );
    await user.click(
      await screen.findByRole("button", {
        name: dict.canon.unsavedLeaveConfirm,
      }),
    );
    await waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith(ORDERS_SCENARIO.steps[debt].entry),
    );
    expect(storedStep()).toBe(debt);
  });

  it("has no «Далі» on the last step and hands focus to «×» on reaching it", async () => {
    mockPathname = "/orders/o1";
    const last = ORDERS_SCENARIO.steps.length - 1;
    expect(ORDERS_SCENARIO.steps[last].route).toBe("/orders/[id]");
    pinScenario("orders", last - 1);
    renderPanel();
    const user = userEvent.setup();

    await user.click(
      screen.getByRole("button", { name: dict.header.scenarioNext }),
    );

    expect(storedStep()).toBe(last);
    expect(
      screen.queryByRole("button", { name: dict.header.scenarioNext }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: dict.header.scenarioUnpin }),
    ).toHaveFocus();
  });

  it("«×» unpins; Escape does not", async () => {
    mockPathname = "/orders/o1";
    pinScenario("orders", 0);
    renderPanel();

    const panel = getPanel(ORDERS_SCENARIO.title);
    fireEvent.keyDown(panel, { key: "Escape" });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(getPanel(ORDERS_SCENARIO.title)).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: dict.header.scenarioUnpin }),
    );
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(window.localStorage.getItem(PINNED_SCENARIO_KEY)).toBeNull();
  });

  it("follows a pin made elsewhere while mounted", () => {
    renderPanel();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();

    act(() => pinScenario("returns", 0));
    expect(getPanel(RETURNS_SCENARIO.title)).toBeInTheDocument();
  });

  it("collapses the step text into one row below md, with a toggle", async () => {
    mockPathname = "/orders/o1";
    pinScenario("orders", 0);
    renderPanel();

    const panel = getPanel(ORDERS_SCENARIO.title);
    const toggle = within(panel).getByRole("button", {
      name: dict.header.scenarioPanelExpand,
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveClass("md:hidden");
    const details = document.getElementById(
      toggle.getAttribute("aria-controls") ?? "",
    );
    expect(details).not.toBeNull();
    expect(details).toHaveClass("max-md:hidden");
    expect(details).toHaveTextContent(ORDERS_SCENARIO.steps[0].do);
    expect(
      within(panel).getByText(
        dict.header.scenarioStepShort(1, ORDERS_SCENARIO.steps.length),
      ),
    ).toHaveClass("md:hidden");

    await userEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAccessibleName(dict.header.scenarioPanelCollapse);
    expect(details).not.toHaveClass("max-md:hidden");
  });

  it("names the right a manager lacks, like the help sheet", () => {
    mockPathname = "/returns/r1";
    mockSession = {
      isOwner: false,
      isAdmin: false,
      permissions: ["returns:read", "returns:write", "orders:read"],
    };
    const payout = indexOf(RETURNS_SCENARIO, "returns.payout");
    pinScenario("returns", payout);
    renderPanel();

    expect(
      within(getPanel(RETURNS_SCENARIO.title)).getByText(
        dict.header.scenarioNeedsRight(
          RETURNS_SCENARIO.steps[payout].rights![0].phrase,
        ),
      ),
    ).toBeInTheDocument();
  });

  it("offers no way into a step the viewer has no right for", () => {
    // Away from the step's screen, where «Відкрити екран» would otherwise show.
    mockPathname = "/";
    mockSession = {
      isOwner: false,
      isAdmin: false,
      permissions: ["returns:read", "returns:write", "orders:read"],
    };
    pinScenario("returns", indexOf(RETURNS_SCENARIO, "returns.payout"));
    renderPanel();

    expect(
      within(getPanel(RETURNS_SCENARIO.title)).queryByRole("link", {
        name: dict.header.scenarioOpenScreen,
      }),
    ).not.toBeInTheDocument();
  });

  it("names the second right a payout needs when only that one is missing", () => {
    mockPathname = "/";
    mockSession = {
      isOwner: false,
      isAdmin: false,
      permissions: ["returns:read", "orders:read", "payments:refund"],
    };
    const payout = indexOf(RETURNS_SCENARIO, "returns.payout");
    pinScenario("returns", payout);
    renderPanel();

    const panel = getPanel(RETURNS_SCENARIO.title);
    const missing = RETURNS_SCENARIO.steps[payout].rights!.find(
      (right) => right.permission === "returns:write",
    );
    expect(missing).toBeDefined();
    expect(
      within(panel).getByText(dict.header.scenarioNeedsRight(missing!.phrase)),
    ).toBeInTheDocument();
    expect(
      within(panel).queryByRole("link", {
        name: dict.header.scenarioOpenScreen,
      }),
    ).not.toBeInTheDocument();
  });

  it("«Далі» onto a step without the right moves the step but opens nothing", async () => {
    mockPathname = "/";
    mockSession = {
      isOwner: false,
      isAdmin: false,
      permissions: ["returns:read", "returns:write", "orders:read"],
    };
    const payout = indexOf(RETURNS_SCENARIO, "returns.payout");
    pinScenario("returns", payout - 1);
    renderPanel();

    await userEvent.click(
      within(getPanel(RETURNS_SCENARIO.title)).getByRole("button", {
        name: dict.header.scenarioNext,
      }),
    );

    expect(storedStep()).toBe(payout);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("tells a deputy admin, not the owner, that an owner-only step is the owner's", () => {
    const ownerOnly = STAFF_SCENARIO.steps.findIndex((s) => s.ownerOnly);
    expect(ownerOnly).toBeGreaterThanOrEqual(0);
    pinScenario("staff", ownerOnly);

    const owner = renderPanel();
    expect(
      screen.queryByText(dict.header.scenarioOwnerOnly),
    ).not.toBeInTheDocument();
    owner.unmount();

    mockSession = { isOwner: false, isAdmin: true, permissions: [] };
    renderPanel();
    expect(
      within(getPanel(STAFF_SCENARIO.title)).getByText(
        dict.header.scenarioOwnerOnly,
      ),
    ).toBeInTheDocument();
  });
});
