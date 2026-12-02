import { http, HttpResponse } from "msw";
import { QueryClient } from "@tanstack/react-query";
import {
  renderWithProviders,
  screen,
  userEvent,
  waitFor,
  within,
} from "@/shared/test/render";
import { server } from "@/shared/test/msw-server";
import { makeLaunchChecklist } from "@/shared/test/msw-handlers";
import { dict } from "@/shared/config";
import { getAdminLaunchChecklistControllerGetQueryKey } from "@/entities/dashboard";
import { LAUNCH_STEPS } from "@/features/launch-checklist";
import { CATALOG_SCENARIO } from "@/features/product-form/scenario";
import { LAUNCH_SCENARIO } from "@/features/site-contact-form/scenario";
import { STAFF_SCENARIO } from "@/features/staff-create/scenario";
import {
  DashboardLaunchChecklist,
  DashboardLaunchChecklistError,
} from "./DashboardLaunchChecklist";

const d = dict.dashboard;
const SCENARIOS = [LAUNCH_SCENARIO, CATALOG_SCENARIO, STAFF_SCENARIO];

/** The default fixture: contacts, delivery and category done. */
const DONE = new Set(["contacts", "delivery", "category"]);

function stepItems() {
  const list = screen.getByRole("list", { name: d.launchStepsAria });
  return within(list).getAllByRole("listitem");
}

describe("DashboardLaunchChecklist (TASK-2528)", () => {
  beforeEach(() => window.localStorage.clear());

  it("shows the eight steps, the progress and the payment note", () => {
    renderWithProviders(
      <DashboardLaunchChecklist checklist={makeLaunchChecklist()} />,
    );

    expect(
      screen.getByRole("region", { name: d.launchTitle }),
    ).toBeInTheDocument();
    expect(screen.getByText(d.launchProgress(3, 8))).toBeInTheDocument();
    expect(screen.getByText(d.launchPaymentNote)).toBeInTheDocument();

    const items = stepItems();
    expect(items).toHaveLength(8);
    LAUNCH_STEPS.forEach((step, index) => {
      expect(items[index]).toHaveTextContent(step.label.text);
      expect(items[index]).toHaveAttribute(
        "data-state",
        DONE.has(step.key) ? "done" : "todo",
      );
    });
    // «done» is said, not only drawn.
    expect(items[0]).toHaveTextContent(dict.canon.stepDone);
  });

  it("opens each step's screen from a link named with the step", () => {
    renderWithProviders(
      <DashboardLaunchChecklist checklist={makeLaunchChecklist()} />,
    );

    const links = screen.getAllByRole("link", {
      name: new RegExp(`^${d.launchOpenScreen} «`),
    });
    expect(links).toHaveLength(8);
    for (const step of LAUNCH_STEPS) {
      expect(
        screen.getByRole("link", {
          name: `${d.launchOpenScreen} «${step.label.text}»`,
        }),
      ).toHaveAttribute("href", step.entry);
    }
    expect(
      screen.getByRole("link", {
        name: `${d.launchOpenScreen} «${d.launchSteps.legalPages}»`,
      }),
    ).toHaveAttribute("href", "/pages?kind=LEGAL");
  });

  it.each(LAUNCH_STEPS.map((step) => [step.key, step] as const))(
    "«Показати в сценарії» on %s pins its scenario step, navigating nowhere",
    async (_key, step) => {
      const user = userEvent.setup();
      renderWithProviders(
        <DashboardLaunchChecklist checklist={makeLaunchChecklist()} />,
      );

      await user.click(
        screen.getByRole("button", {
          name: `${d.launchShowInScenario} «${step.label.text}»`,
        }),
      );

      const scenario = SCENARIOS.find(
        (s) => s.id === step.scenario.scenarioId,
      )!;
      const index = scenario.steps.findIndex(
        (s) => s.id === step.scenario.stepId,
      );
      expect(index).toBeGreaterThanOrEqual(0);
      expect(
        JSON.parse(window.localStorage.getItem("admin.scenario.pinned")!),
      ).toEqual({ version: 1, scenarioId: scenario.id, step: index });
    },
  );

  it("«Сховати» stores hidden: true and puts the answer in the cache", async () => {
    const bodies: unknown[] = [];
    // The default test client has gcTime 0: with no observer here, the
    // written entry would be collected before it could be read.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    server.use(
      http.put("*/api/admin/dashboard/launch/hidden", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({
          data: makeLaunchChecklist({ hidden: true }),
        });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(
      <DashboardLaunchChecklist checklist={makeLaunchChecklist()} />,
      { queryClient },
    );

    await user.click(screen.getByRole("button", { name: d.launchHide }));

    await waitFor(() => expect(bodies).toEqual([{ hidden: true }]));
    await waitFor(() =>
      expect(
        queryClient.getQueryData(
          getAdminLaunchChecklistControllerGetQueryKey(),
        ),
      ).toEqual({ data: makeLaunchChecklist({ hidden: true }) }),
    );
  });
});

describe("DashboardLaunchChecklistError (TASK-2528)", () => {
  it("says the list failed and offers «Повторити»", async () => {
    const onRetry = jest.fn();
    const user = userEvent.setup();
    renderWithProviders(
      <DashboardLaunchChecklistError onRetry={onRetry} isRetrying={false} />,
    );

    expect(
      screen.getByRole("region", { name: d.launchTitle }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(d.launchLoadError);
    await user.click(screen.getByRole("button", { name: dict.canon.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
