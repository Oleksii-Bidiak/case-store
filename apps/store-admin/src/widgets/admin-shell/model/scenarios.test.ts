/**
 * Guard for the onboarding scenarios (TASK-2527): what the «Сценарії» tab
 * teaches must exist. Every step points at a real screen, names a control by
 * a live dictionary key, and asks for a right the backend has. The Playwright
 * walk (`e2e/admin-scenarios.spec.ts`) proves the rest in a browser.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { PERM } from "@/entities/permission";
import { LAUNCH_STEPS, scenarioStepIndex } from "@/features/launch-checklist";
import {
  STATIC_SIBLINGS,
  matchRoute,
  resolveUiText,
  type UiLabel,
} from "@/shared/lib/scenario";
import { HELP_SECTIONS } from "./help-content";
import { SCENARIOS } from "./scenarios";

const DASHBOARD = path.resolve(__dirname, "../../../app/(dashboard)");

/** Every `page.tsx` under the dashboard as an app-dir pattern; `(group)` dropped. */
function dashboardRoutes(dir = DASHBOARD, prefix = ""): string[] {
  const routes: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name === "page.tsx") {
      routes.push(prefix === "" ? "/" : prefix);
    } else if (entry.isDirectory()) {
      const group = /^\(.*\)$/.test(entry.name);
      routes.push(
        ...dashboardRoutes(
          path.join(dir, entry.name),
          group ? prefix : `${prefix}/${entry.name}`,
        ),
      );
    }
  }
  return routes;
}

const ROUTES = dashboardRoutes();
const STEPS = SCENARIOS.flatMap((scenario) =>
  scenario.steps.map((step) => ({ scenario: scenario.id, step })),
);

/** Catalogue keys the UI never names anywhere else — mirror of help-content's RAW. */
const RAW_PERMISSIONS: readonly string[] = [];
const KNOWN_PERMISSIONS = new Set<string>([
  ...Object.values(PERM),
  ...RAW_PERMISSIONS,
]);

function expectLive(label: UiLabel, where: string) {
  expect({ where, key: label.key, text: resolveUiText(label) }).toEqual({
    where,
    key: label.key,
    text: label.text,
  });
}

describe("onboarding scenarios (TASK-2526/2527)", () => {
  it("finds the dashboard pages it checks against", () => {
    expect(ROUTES).toEqual(
      expect.arrayContaining(["/", "/orders", "/orders/[id]", "/returns"]),
    );
  });

  it("lists every literal page a dynamic sibling would otherwise claim", () => {
    // `/orders/new` beside `/orders/[id]`: Next.js serves the literal page, so
    // «Ви тут» and the Playwright walk must not take it for an order card.
    const literal = ROUTES.filter((route) => !route.includes("["));
    const dynamic = ROUTES.filter((route) => route.includes("["));
    const claimed = literal.filter((route) =>
      dynamic.some((pattern) => {
        const want = pattern.split("/");
        const have = route.split("/");
        return (
          want.length === have.length &&
          want.every((s, i) => /^\[.+\]$/.test(s) || s === have[i])
        );
      }),
    );
    expect([...STATIC_SIBLINGS].sort()).toEqual(claimed.sort());
    for (const route of claimed) {
      expect(dynamic.some((pattern) => matchRoute(pattern, route))).toBe(false);
    }
  });

  it("keeps the registry to the seven scenarios of B-14 at most", () => {
    expect(SCENARIOS.length).toBeGreaterThan(0);
    expect(SCENARIOS.length).toBeLessThanOrEqual(7);
  });

  it("gives scenarios and steps unique ids", () => {
    const scenarioIds = SCENARIOS.map((s) => s.id);
    expect(new Set(scenarioIds).size).toBe(scenarioIds.length);
    const stepIds = STEPS.map(({ step }) => step.id);
    expect(new Set(stepIds).size).toBe(stepIds.length);
  });

  it.each(
    STEPS.map(({ scenario, step }) => [`${scenario} › ${step.id}`, step]),
  )("%s happens on a real screen and opens a real one", (_name, step) => {
    expect(ROUTES.filter((route) => route === step.route)).toEqual([
      step.route,
    ]);
    // The link opens a static route that exists, not a pattern.
    expect(step.entry).not.toMatch(/\[/);
    expect(ROUTES.some((route) => matchRoute(route, step.entry))).toBe(true);
  });

  it.each(
    STEPS.map(({ scenario, step }) => [`${scenario} › ${step.id}`, step]),
  )("%s names its control by a live dictionary key", (name, step) => {
    if (step.surface) {
      expect(step.target).toBeUndefined();
      return;
    }
    expect(step.target).toBeDefined();
    expectLive(step.target!.label, name);
    expect(step.do.trim()).not.toBe("");
    expect(step.expect.trim()).not.toBe("");
  });

  it.each(
    STEPS.flatMap(({ scenario, step }) =>
      (step.rights ?? []).map(
        (right) =>
          [`${scenario} › ${step.id} › ${right.permission}`, right] as const,
      ),
    ),
  )(
    "%s is a right the backend has, worded as the help words it",
    (_name, right) => {
      expect(KNOWN_PERMISSIONS.has(right.permission)).toBe(true);
      // Where the section help already words this key, the scenario reuses
      // one of its phrases — one name per right across the sheet.
      const helpPhrases = HELP_SECTIONS.flatMap((section) => section.rights)
        .filter((help) => help.permission === right.permission)
        .map((help) => help.phrase);
      if (helpPhrases.length > 0) {
        expect(helpPhrases).toContain(right.phrase);
      }
    },
  );

  it.each(
    STEPS.filter(({ step }) => step.rights).map(({ scenario, step }) => [
      `${scenario} › ${step.id}`,
      step,
    ]),
  )("%s names each right at most once", (_name, step) => {
    const keys = step.rights!.map((right) => right.permission);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

/**
 * «Запуск магазину» (TASK-2528): each step of the dashboard list opens a real
 * screen and pins a scenario step that exists — the same guard as above, for
 * the links the list takes from `features/launch-checklist/model/steps.ts`.
 */
describe("launch checklist links (TASK-2528)", () => {
  it.each(LAUNCH_STEPS.map((step) => [step.key, step] as const))(
    "%s opens a real screen",
    (_key, step) => {
      const pathname = step.entry.split("?")[0];
      expect(pathname).not.toMatch(/\[/);
      expect(ROUTES).toContain(pathname);
    },
  );

  it.each(LAUNCH_STEPS.map((step) => [step.key, step] as const))(
    "%s pins a scenario step of the registry",
    (_key, step) => {
      expect(
        scenarioStepIndex(SCENARIOS, step.scenario),
      ).toBeGreaterThanOrEqual(0);
    },
  );
});
