import type { LaunchChecklistStepsDto } from "@/entities/dashboard";
import { ui3, type Scenario, type UiLabel } from "@/shared/lib/scenario";

/**
 * «Запуск магазину» (TASK-2528) — the eight steps of the dashboard list, in
 * the order of the decision (plan 178, B-14 §4). The SERVER says which are
 * done (`GET /admin/dashboard/launch`); this is what the panel shows for each:
 * its name, the screen it is done on, and the scenario step that walks it.
 *
 * Read by three consumers, like the scenarios themselves:
 *   - the dashboard block and «Довідка розділу» (what the person sees);
 *   - a jest guard (every `entry` is a page, every scenario link resolves,
 *     every label is a live dictionary key);
 *   - `e2e/admin-launch-checklist.spec.ts`, which walks every step.
 *
 * The scenario link is a pair of ids, not the scenario itself: the scenarios
 * live in other feature slices, and a feature does not import another. The
 * widget that renders the list resolves the pair against the scenarios it
 * imports ({@link scenarioStepIndex}), so a step id renamed in a scenario
 * fails the guard instead of pinning the wrong step.
 */

/** One step per field of the API's `steps` — TS demands all eight. */
export type LaunchStepKey = keyof LaunchChecklistStepsDto;

/** A step of an onboarding scenario, by ids (`SCENARIOS` in the admin shell). */
export interface LaunchScenarioLink {
  scenarioId: string;
  stepId: string;
}

export interface LaunchStep {
  key: LaunchStepKey;
  /** `dashboard.launchSteps.<key>` of the dictionary. */
  label: UiLabel;
  /** Static route «Відкрити екран» opens. */
  entry: string;
  /** What «Показати в сценарії» pins. */
  scenario: LaunchScenarioLink;
}

const DEFINITIONS: { [K in LaunchStepKey]: Omit<LaunchStep, "key"> } = {
  contacts: {
    label: ui3("dashboard", "launchSteps", "contacts"),
    entry: "/settings/contact",
    scenario: { scenarioId: "launch", stepId: "launch.contacts" },
  },
  storeIdentity: {
    label: ui3("dashboard", "launchSteps", "storeIdentity"),
    entry: "/settings/seo",
    scenario: { scenarioId: "launch", stepId: "launch.store-name" },
  },
  legalPages: {
    label: ui3("dashboard", "launchSteps", "legalPages"),
    entry: "/pages?kind=LEGAL",
    scenario: { scenarioId: "launch", stepId: "launch.legal" },
  },
  delivery: {
    label: ui3("dashboard", "launchSteps", "delivery"),
    entry: "/settings/delivery",
    scenario: { scenarioId: "launch", stepId: "launch.delivery" },
  },
  category: {
    label: ui3("dashboard", "launchSteps", "category"),
    entry: "/categories",
    scenario: { scenarioId: "catalog", stepId: "catalog.category" },
  },
  product: {
    label: ui3("dashboard", "launchSteps", "product"),
    entry: "/products",
    // «Опублікувати»: the step whose checklist demands the photo and price.
    scenario: { scenarioId: "catalog", stepId: "catalog.publish" },
  },
  firstOrder: {
    label: ui3("dashboard", "launchSteps", "firstOrder"),
    entry: "/orders",
    scenario: { scenarioId: "launch", stepId: "launch.first-order" },
  },
  secondStaff: {
    label: ui3("dashboard", "launchSteps", "secondStaff"),
    entry: "/staff",
    scenario: { scenarioId: "staff", stepId: "staff.admin" },
  },
};

/** The eight steps, in display order. */
export const LAUNCH_STEPS: readonly LaunchStep[] = (
  Object.keys(DEFINITIONS) as LaunchStepKey[]
).map((key) => ({ key, ...DEFINITIONS[key] }));

/** How many of the eight steps the server counts as done. */
export function launchDoneCount(steps: LaunchChecklistStepsDto): number {
  return LAUNCH_STEPS.filter((step) => steps[step.key]).length;
}

/** Every step done — the list has nothing left to say. */
export function isLaunchComplete(steps: LaunchChecklistStepsDto): boolean {
  return launchDoneCount(steps) === LAUNCH_STEPS.length;
}

/**
 * The index of the linked step in its scenario, or `-1` when either id is not
 * among `scenarios` (the pinned store keys a pin on the index).
 */
export function scenarioStepIndex(
  scenarios: readonly Scenario[],
  link: LaunchScenarioLink,
): number {
  const scenario = scenarios.find((s) => s.id === link.scenarioId);
  return scenario
    ? scenario.steps.findIndex((step) => step.id === link.stepId)
    : -1;
}
