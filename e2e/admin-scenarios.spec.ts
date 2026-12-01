import { test, expect } from "./fixtures/test";
import { loginAsAdmin } from "./fixtures/admin-session";
// The admin's own data, not a copy: the «Сценарії» tab of «Довідка розділу»
// renders this very list. `@/…` inside it resolves through the `paths` of
// e2e/tsconfig.json, which playwright.config.ts applies to every loaded file.
import { SCENARIOS } from "../apps/store-admin/src/widgets/admin-shell/model/scenarios";
import { matchRoute } from "../apps/store-admin/src/shared/lib/scenario";
import { RETURNS_E2E } from "./scenarios/returns";
import {
  erased,
  isActionable,
  targetLocator,
  type ScenarioE2E,
} from "./scenarios/scenario-e2e";

/**
 * Onboarding scenarios, walked (TASK-2527). The admin shows each scenario as
 * steps — screen, control, what to do, what must happen; this spec takes the
 * SAME steps and, one by one:
 *
 *   1. brings the page to the step (its `arrange`: the concrete URL, or the
 *      state in which the control exists);
 *   2. checks the URL matches the step's `route`;
 *   3. finds the control by the step's role and dictionary name — visible,
 *      and enabled where it is a control;
 *   4. presses it and asserts the described result (its `act`).
 *
 * So a screen that renames a button, moves an action or changes what it does
 * fails here until the scenario is updated with it.
 *
 * Adding a scenario: its `scenario.ts`, a line in the registry, and an entry
 * below with a check for each of its steps. The coverage test fails on a step
 * without a check and on a check without a step.
 *
 * Every scenario creates and removes its own rows, so they run in parallel.
 * The e2e admin holds every permission; an `ownerOnly` step would need an
 * owner session of its own (no scenario has one yet).
 */

/** E2E checks per scenario id — one entry per scenario of the registry. */
const E2E: Record<string, ScenarioE2E<unknown>> = {
  returns: erased(RETURNS_E2E),
};

test.describe("admin onboarding scenarios (TASK-2526/2527)", () => {
  test.describe.configure({ mode: "parallel" });

  test("every step done in the panel has an e2e check, and every check a step", () => {
    expect(Object.keys(E2E).sort()).toEqual(SCENARIOS.map((s) => s.id).sort());
    for (const scenario of SCENARIOS) {
      const walked = scenario.steps
        .filter((step) => !step.surface)
        .map((step) => step.id);
      expect(
        Object.keys(E2E[scenario.id]?.steps ?? {}).sort(),
        `e2e checks of «${scenario.title}»`,
      ).toEqual([...walked].sort());
    }
  });

  for (const scenario of SCENARIOS) {
    test(scenario.title, async ({ page }) => {
      test.setTimeout(240_000);
      const e2e: ScenarioE2E<unknown> | undefined = E2E[scenario.id];
      expect(e2e, `no e2e checks for «${scenario.id}»`).toBeDefined();

      const state = await e2e!.setup();
      try {
        await loginAsAdmin(page);
        for (const step of scenario.steps) {
          // Done on the storefront or by the server — nothing to press here.
          if (step.surface) continue;
          await test.step(step.id, async () => {
            const check = e2e!.steps[step.id];
            expect(check, `no e2e check for ${step.id}`).toBeDefined();
            await check.arrange?.({ page, state });

            await expect
              .poll(
                () => matchRoute(step.route, new URL(page.url()).pathname),
                {
                  message: `${step.id}: ${page.url()} is not ${step.route}`,
                },
              )
              .toBe(true);

            expect(step.target, `${step.id} names no control`).toBeDefined();
            const target = targetLocator(page, step.target!);
            await expect(target).toBeVisible();
            if (isActionable(step.target!)) await expect(target).toBeEnabled();

            await check.act({ page, state, target });
          });
        }
      } finally {
        await e2e!.teardown(state);
      }
    });
  }
});
