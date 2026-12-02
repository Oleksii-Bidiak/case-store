import { resolveUiText, type Scenario } from "@/shared/lib/scenario";
import { makeLaunchChecklist } from "@/shared/test/msw-handlers";
import {
  LAUNCH_STEPS,
  isLaunchComplete,
  launchDoneCount,
  scenarioStepIndex,
} from "./steps";

/**
 * The model of «Запуск магазину» (TASK-2528). Its links into the admin's
 * pages and scenarios are guarded next to the scenario registry
 * (`widgets/admin-shell/model/scenarios.test.ts`).
 */
describe("launch checklist steps (TASK-2528)", () => {
  const allDone = makeLaunchChecklist({
    steps: {
      storeIdentity: true,
      legalPages: true,
      product: true,
      firstOrder: true,
      secondStaff: true,
    },
  }).steps;

  it("has one step per step of the API, each once", () => {
    const keys = LAUNCH_STEPS.map((step) => step.key);
    expect(keys).toHaveLength(8);
    expect([...keys].sort()).toEqual(
      Object.keys(makeLaunchChecklist().steps).sort(),
    );
  });

  it("names every step by a live dictionary key of its own", () => {
    for (const step of LAUNCH_STEPS) {
      expect(step.label.key).toBe(`dashboard.launchSteps.${step.key}`);
      expect(resolveUiText(step.label)).toBe(step.label.text);
      expect(step.label.text.length).toBeGreaterThan(0);
    }
  });

  it("counts the steps the server marked done", () => {
    expect(launchDoneCount(makeLaunchChecklist().steps)).toBe(3);
    expect(isLaunchComplete(makeLaunchChecklist().steps)).toBe(false);
    expect(launchDoneCount(allDone)).toBe(8);
    expect(isLaunchComplete(allDone)).toBe(true);
  });

  it("resolves a scenario link to the step's index, -1 when it is gone", () => {
    const scenario: Scenario = {
      id: "s",
      title: "S",
      summary: "",
      steps: [
        { id: "s.a", route: "/", entry: "/", do: "", expect: "" },
        { id: "s.b", route: "/", entry: "/", do: "", expect: "" },
      ],
    };
    expect(
      scenarioStepIndex([scenario], { scenarioId: "s", stepId: "s.b" }),
    ).toBe(1);
    expect(
      scenarioStepIndex([scenario], { scenarioId: "s", stepId: "s.c" }),
    ).toBe(-1);
    expect(
      scenarioStepIndex([scenario], { scenarioId: "x", stepId: "s.a" }),
    ).toBe(-1);
  });
});
