import * as fs from "node:fs";
import * as path from "node:path";
import type { Locator } from "@playwright/test";
import { test, expect, type Page } from "./fixtures/test";
import { loginAsAdmin } from "./fixtures/admin-session";
import { dict } from "../apps/store-admin/src/shared/config";
// The admin's own data: the panel and the «Сценарії» tab render this list.
import { SCENARIOS } from "../apps/store-admin/src/widgets/admin-shell/model/scenarios";
import {
  matchRoute,
  stepsOnPath,
  type Scenario,
} from "../apps/store-admin/src/shared/lib/scenario";

/**
 * «Вести мене» walked (TASK-2570 / TASK-2527). For every scenario of the
 * registry: pin it from «Довідка розділу → Сценарії» on the screen of its
 * first step, then press «Далі» through every step and check where each press
 * lands — the next step's screen (`entry`) when its route is elsewhere, the
 * same screen when the step is done here or outside the panel — and that «Ви
 * тут» shows exactly when the address is the step's screen. On the last step
 * there is no «Далі»; «×» closes the panel, a reload does not bring it back,
 * and «Закріпити» does.
 *
 * Navigation only — no rows are created, so the scenarios run in parallel.
 *
 * Screenshots: SKIPPED unless `SCENARIO_PANEL_SHOTS` names a directory; then
 * the orders scenario is pinned on `/orders` and shot at 1440×900 and 390×844
 * (collapsed and expanded) into it — evidence, not a regression gate.
 */

const header = dict.header;

const panelOf = (page: Page, scenario: Scenario): Locator =>
  page.getByRole("complementary", {
    name: header.scenarioPanelLabel(scenario.title),
    exact: true,
  });

/** Tailwind's `sm`: the header's help button is `hidden sm:inline-flex`. */
const SM_PX = 640;

// The dev server mounts the TanStack Query devtools logo in the bottom-right
// corner — right over the panel's «×». It does not exist in a production
// build (ReactQueryDevtools renders null there), so it is hidden here rather
// than clicked through: the hit test stays honest for everything else.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const hide = () => {
      const style = document.createElement("style");
      style.textContent = ".tsqd-parent-container{display:none!important}";
      document.head.appendChild(style);
    };
    if (document.head) hide();
    else document.addEventListener("DOMContentLoaded", hide);
  });
});

const pathnameOf = (page: Page): string => new URL(page.url()).pathname;

/** «Довідка розділу» → «Сценарії» → «Закріпити» on the scenario's card. */
async function pinFromHelp(page: Page, scenario: Scenario): Promise<void> {
  // By the viewport, not by `isVisible()`: that does not wait, and right after
  // a navigation the header may not be rendered yet.
  const width = page.viewportSize()?.width ?? 0;
  if (width >= SM_PX) {
    await page.getByRole("button", { name: header.sectionHelp }).click();
  } else {
    // Below `sm` the book lives in the account menu.
    await page.getByRole("button", { name: header.accountMenu }).click();
    await page.getByRole("menuitem", { name: header.sectionHelp }).click();
  }
  const sheet = page.getByRole("dialog");
  await sheet
    .getByRole("tab", { name: header.sectionHelpTabScenarios })
    .click();
  const card = sheet.getByRole("listitem").filter({
    // `has` is queried inside each item, so it starts from the page.
    has: page.getByRole("button", { name: scenario.title, exact: true }),
  });
  const pin = card.getByRole("button", { name: header.scenarioPin });
  await expect(pin).toHaveAttribute("aria-pressed", "false");
  await pin.click();
  await expect(sheet).toHaveCount(0);
}

/** The panel shows step `index`: its counter and text, «Ви тут» iff here. */
async function expectStep(
  page: Page,
  panel: Locator,
  scenario: Scenario,
  index: number,
): Promise<void> {
  const step = scenario.steps[index];
  const total = scenario.steps.length;
  await expect(
    panel.getByText(header.scenarioStep(index + 1, total), { exact: true }),
  ).toBeVisible();
  await expect(panel.getByText(step.do, { exact: true })).toBeVisible();

  const here = !step.surface && matchRoute(step.route, pathnameOf(page));
  const youAreHere = panel
    .getByText(header.scenarioYouAreHere, { exact: true })
    .filter({ visible: true });
  await expect(youAreHere).toHaveCount(here ? 1 : 0);
  const live = panel.locator('[aria-live="polite"]');
  if (here) await expect(live).toHaveAttribute("aria-current", "step");
  else await expect(live).not.toHaveAttribute("aria-current", "step");

  if (step.surface) {
    await expect(
      panel
        .getByText(header.scenarioOutsidePanel, { exact: true })
        .filter({ visible: true }),
    ).toHaveCount(1);
  }
  const link = panel.getByRole("link", { name: header.scenarioOpenScreen });
  const linked = !step.surface && !here && pathnameOf(page) !== step.entry;
  await expect(link).toHaveCount(linked ? 1 : 0);
  if (linked) await expect(link).toHaveAttribute("href", step.entry);
}

test.describe("«Вести мене» — the pinned scenario panel (TASK-2570/2527)", () => {
  test.describe.configure({ mode: "parallel" });

  for (const scenario of SCENARIOS) {
    test(`${scenario.title}: «Далі» walks every step`, async ({ page }) => {
      test.setTimeout(240_000);
      const total = scenario.steps.length;
      const first = scenario.steps.find((step) => !step.surface);
      expect(first, `«${scenario.id}» has no step in the panel`).toBeDefined();

      await loginAsAdmin(page);
      await page.goto(first!.entry);

      const panel = panelOf(page, scenario);
      await pinFromHelp(page, scenario);
      await expect(panel).toBeVisible();

      // Pinning starts on the first step done on this screen, else step 1.
      let index = stepsOnPath(scenario, first!.entry)[0] ?? 0;
      await expectStep(page, panel, scenario, index);

      if (index > 0) {
        // The entry is a LATER step's screen (orders: the list is «борг»).
        // Pin again from a screen no step visits, so every «Далі» is walked.
        await panel.getByRole("button", { name: header.scenarioUnpin }).click();
        await expect(panel).toHaveCount(0);
        await page.goto("/");
        expect(stepsOnPath(scenario, "/")).toEqual([]);
        await pinFromHelp(page, scenario);
        index = 0;
        await expectStep(page, panel, scenario, index);
      }

      const next = panel.getByRole("button", { name: header.scenarioNext });
      for (; index < total - 1; index += 1) {
        const target = scenario.steps[index + 1];
        const before = pathnameOf(page);
        const stays =
          target.surface !== undefined || matchRoute(target.route, before);

        await test.step(`${scenario.steps[index].id} → ${target.id}`, async () => {
          await next.click();
          await expect(
            panel.getByText(header.scenarioStep(index + 2, total), {
              exact: true,
            }),
          ).toBeVisible();
          if (stays) {
            expect(pathnameOf(page)).toBe(before);
            if (!target.surface) {
              expect(matchRoute(target.route, pathnameOf(page))).toBe(true);
            }
          } else {
            await expect.poll(() => pathnameOf(page)).toBe(target.entry);
          }
          await expectStep(page, panel, scenario, index + 1);
        });
      }

      // The last step: no «Далі», «×» closes for good.
      await expect(next).toHaveCount(0);
      await panel.getByRole("button", { name: header.scenarioUnpin }).click();
      await expect(panel).toHaveCount(0);

      await page.reload();
      await expect(
        page.getByRole("button", { name: header.sectionHelp }),
      ).toBeVisible();
      await expect(panel).toHaveCount(0);

      await pinFromHelp(page, scenario);
      await expect(panel).toBeVisible();
    });
  }

  test("390×844: one collapsed row under <main>, never over a sticky form bar", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const launch = SCENARIOS.find((s) => s.id === "launch")!;
    const screen = launch.steps[0].entry;
    await page.setViewportSize({ width: 390, height: 844 });
    await loginAsAdmin(page);
    await page.goto(screen);

    // A sectioned form with the sticky «Зберегти» bar.
    const bar = page.locator('[data-slot="form-actions-bar"]');
    await expect(bar).toBeVisible();

    const panel = panelOf(page, launch);
    await pinFromHelp(page, launch);
    await expect(panel).toBeVisible();

    // By its wiring, not its name — the name flips with the state.
    const toggle = panel.locator("button[aria-controls]");
    await expect(toggle).toHaveAccessibleName(header.scenarioPanelExpand);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const details = page.locator(
      `[id="${await toggle.getAttribute("aria-controls")}"]`,
    );
    await expect(details).toBeHidden();
    await expect(
      panel.getByText(header.scenarioStepShort(1, launch.steps.length), {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      panel.getByRole("button", { name: header.scenarioNext }),
    ).toBeVisible();
    await expect(
      panel.getByRole("button", { name: header.scenarioUnpin }),
    ).toBeVisible();

    const main = page.getByRole("main");
    const assertLayout = async () => {
      const panelBox = (await panel.boundingBox())!;
      const mainBox = (await main.boundingBox())!;
      const barBox = (await bar.boundingBox())!;
      // Below <main>, not over it.
      expect(panelBox.y).toBeGreaterThanOrEqual(
        mainBox.y + mainBox.height - 0.5,
      );
      expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(844 + 0.5);
      expect(panelBox.width).toBeLessThanOrEqual(390);
      // The form bar stays inside <main>, above the panel, and takes clicks.
      expect(barBox.y + barBox.height).toBeLessThanOrEqual(panelBox.y + 0.5);
      // Its centre is hit-tested to the bar itself — nothing lies on top.
      expect(
        await bar.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const hit = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          return hit !== null && node.contains(hit);
        }),
      ).toBe(true);
      // Nothing overflows the phone width.
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(390);
      return panelBox;
    };

    const collapsed = await assertLayout();
    // One row: the 36 px controls plus the bar's padding and border.
    expect(collapsed.height).toBeLessThanOrEqual(64);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveAccessibleName(header.scenarioPanelCollapse);
    await expect(details).toBeVisible();
    await expect(details.getByText(launch.steps[0].do)).toBeVisible();
    const expanded = await assertLayout();
    expect(expanded.height).toBeGreaterThan(collapsed.height);

    await toggle.click();
    await expect(details).toBeHidden();
  });
});

const SHOTS_DIR = process.env.SCENARIO_PANEL_SHOTS;

test.describe("«Вести мене» — screenshots", () => {
  test.skip(!SHOTS_DIR, "set SCENARIO_PANEL_SHOTS=<dir> to capture the panel");

  test("orders scenario pinned on /orders", async ({ page }) => {
    test.setTimeout(180_000);
    fs.mkdirSync(SHOTS_DIR!, { recursive: true });
    const orders = SCENARIOS.find((s) => s.id === "orders")!;
    const panel = panelOf(page, orders);

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsAdmin(page);
    await page.goto("/orders");
    await pinFromHelp(page, orders);
    await expect(
      panel
        .getByText(header.scenarioYouAreHere, { exact: true })
        .filter({ visible: true }),
    ).toHaveCount(1);
    await page.screenshot({ path: path.join(SHOTS_DIR!, "panel-1440.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(
      panel.getByRole("button", { name: header.scenarioPanelExpand }),
    ).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS_DIR!, "panel-390.png") });

    await panel
      .getByRole("button", { name: header.scenarioPanelExpand })
      .click();
    await expect(
      panel.getByText(header.scenarioYouAreHere, { exact: true }).filter({
        visible: true,
      }),
    ).toHaveCount(1);
    await page.screenshot({
      path: path.join(SHOTS_DIR!, "panel-390-expanded.png"),
    });
  });
});
