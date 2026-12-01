// Onboarding scenarios (TASK-2526) — the model, the dictionary-backed labels
// and route matching. Not re-exported from `@/shared/lib`: scenario data and
// the e2e suite import it directly, and neither needs the rest of the barrel.
export type {
  Scenario,
  ScenarioRight,
  ScenarioStep,
  ScenarioTarget,
  ScenarioTargetRole,
  UiLabel,
} from "./types";
export {
  ui,
  ui3,
  resolveUiKey,
  resolveUiText,
  type UiArgs,
  type UiBlock,
  type UiKey,
  type UiSub,
  type UiSubKey,
} from "./ui";
export { canDoStep, stepBlock } from "./rights";
export {
  STATIC_SIBLINGS,
  matchRoute,
  scenariosForPath,
  stepsOnPath,
} from "./match";
export {
  PINNED_SCENARIO_KEY,
  PINNED_SCENARIO_VERSION,
  clearPinnedScenario,
  parsePinnedScenario,
  pinScenario,
  readPinnedScenario,
  resolvePinnedScenario,
  setPinnedStep,
  unpinScenario,
  usePinnedScenario,
  type PinnedScenario,
  type PinnedScenarioRecord,
} from "./pinned-store";
