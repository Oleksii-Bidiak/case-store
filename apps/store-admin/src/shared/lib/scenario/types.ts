/**
 * Onboarding scenarios (TASK-2526, B-14) — an end-to-end job told as steps
 * («Повернення з виплатою, заміна й ремонт»), each pinned to a screen of the
 * panel and to the control a person presses there.
 *
 * A scenario is DATA, read by three consumers at once:
 *   - the «Сценарії» tab of «Довідка розділу» (what the person reads);
 *   - a jest guard (every route exists, every name is a dictionary key);
 *   - one Playwright spec that walks every step (the screen opens, the named
 *     control is there, pressing it gives the described result).
 * So a screen that changes without its scenario breaks CI instead of quietly
 * teaching the wrong button.
 */

/**
 * An on-screen name, by its dictionary key. The text is resolved from `dict`
 * when the label is built ({@link ui}) — scenario data never spells a button.
 */
export interface UiLabel {
  /** Dictionary path: `"returns.createAction"`, `"orderStatus.paymentLabels.REFUNDED"`. */
  key: string;
  /** What the screen shows — the dictionary value, or its function applied to `args`. */
  text: string;
  /** Arguments of a function leaf, kept so a guard can recompute `text`. */
  args?: readonly unknown[];
}

/** ARIA roles a step may point at — what `getByRole` finds the control by. */
export type ScenarioTargetRole =
  | "button"
  | "link"
  | "tab"
  | "checkbox"
  | "radio"
  | "switch"
  | "textbox"
  | "heading"
  | "menuitem"
  | "combobox"
  | "region";

export interface ScenarioTarget {
  label: UiLabel;
  role: ScenarioTargetRole;
}

/** Same shape as `HelpRight` of the section help: a catalogue key + a verb phrase. */
export interface ScenarioRight {
  /** Permission key from the backend catalogue. */
  permission: string;
  /** Lower-case verb phrase: «повертати гроші». */
  phrase: string;
}

export interface ScenarioStep {
  /** Stable across text edits — e2e handlers and the pinned panel key on it. */
  id: string;
  /**
   * App-dir route pattern of the screen the step happens on: `"/returns/[id]"`.
   * For a `surface` step — the admin screen where its result shows up.
   */
  route: string;
  /** Static route the «Відкрити екран» link opens: `"/returns"`. */
  entry: string;
  /** The control the step names; required on every step done in the panel. */
  target?: ScenarioTarget;
  /** What to do. */
  do: string;
  /** What must happen. */
  expect: string;
  /**
   * Every right the screen checks for this step, worded like the section
   * help's rights — all of them, not just the main one: a button gated on two
   * permissions is missing for someone who holds only one.
   */
  rights?: readonly ScenarioRight[];
  /** Only the shop owner can do it (no grantable right covers it). */
  ownerOnly?: boolean;
  /**
   * The step happens outside the panel — on the storefront or on the server.
   * No target, no e2e action, never «Ви тут».
   */
  surface?: "storefront" | "server";
}

export interface Scenario {
  /** Stable id — the e2e handlers and the registry key on it. */
  id: string;
  title: string;
  /** One or two lines under the title. */
  summary: string;
  steps: readonly ScenarioStep[];
}
