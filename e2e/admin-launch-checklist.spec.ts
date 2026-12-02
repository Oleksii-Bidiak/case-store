import type { Locator } from "@playwright/test";
import { test, expect, type Page } from "./fixtures/test";
import { loginAsAdmin } from "./fixtures/admin-session";
import { dict } from "../apps/store-admin/src/shared/config";
// The admin's own data, not a copy: the dashboard block renders these steps,
// and «Показати в сценарії» pins the scenarios of this registry.
import {
  LAUNCH_STEPS,
  scenarioStepIndex,
  type LaunchStepKey,
} from "../apps/store-admin/src/features/launch-checklist/model/steps";
import { SCENARIOS } from "../apps/store-admin/src/widgets/admin-shell/model/scenarios";
import {
  SEED_CONTACT_EMAIL,
  SEED_CONTACT_PHONE,
} from "../apps/store-api/src/site-contact/seed-contacts";
import { textPattern, withPrisma } from "./scenarios/scenario-e2e";

/**
 * «Запуск магазину» walked (TASK-2528, the TASK-2527 safeguard extended). The
 * dashboard list takes its steps from `features/launch-checklist/model/steps.ts`;
 * this spec takes the SAME steps and, for each, checks the row is there, that
 * «Відкрити екран» opens the right screen and that «Показати в сценарії» pins
 * the scenario on the linked step. Then: a step is marked by the data alone
 * (contacts), and «Сховати» → «Довідка розділу» → «Показати список» round-trips.
 *
 * It writes two shared singletons — the hidden flag (no other spec reads it)
 * and the site contacts — and puts both back from a snapshot. The launch
 * scenario of `admin-scenarios.spec.ts` saves the contacts too; locally the
 * admin project runs one worker, so the two do not overlap.
 */

const d = dict.dashboard;
const header = dict.header;

const CONTACT_ID = "00000000-0000-0000-0000-000000000001";

/**
 * One check per step: the screen «Відкрити екран» must land on, by its own
 * document title. The coverage test demands exactly the model's keys.
 */
const CHECKS: Record<LaunchStepKey, { title: string }> = {
  contacts: { title: dict.siteContact.metaTitle },
  storeIdentity: { title: dict.seoSettings.metaTitle },
  legalPages: { title: dict.pages.metaTitle },
  delivery: { title: dict.deliverySettings.metaTitle },
  category: { title: dict.categories.metaTitle },
  product: { title: dict.products.metaTitle },
  firstOrder: { title: dict.orders.metaTitle },
  secondStaff: { title: dict.staff.metaTitle },
};

// The dev server's TanStack devtools logo sits over the pinned panel's «×»
// (see admin-scenario-panel.spec.ts) — hidden, not clicked through.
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

/** The flag as stored; written raw, like the API does, leaving `updatedAt`. */
async function readHidden(): Promise<boolean> {
  return withPrisma(async (prisma) => {
    const rows = await prisma.$queryRaw<{ hidden: boolean }[]>`
      SELECT "launch_checklist_hidden" AS "hidden" FROM "seo_settings" LIMIT 1`;
    return rows[0]?.hidden ?? false;
  });
}

async function writeHidden(hidden: boolean): Promise<void> {
  await withPrisma(
    (prisma) =>
      prisma.$executeRaw`
      UPDATE "seo_settings" SET "launch_checklist_hidden" = ${hidden}`,
  );
}

interface ContactSnapshot {
  email: string | null;
  phone: string | null;
  workingHours: string | null;
}

async function readContacts(): Promise<ContactSnapshot | null> {
  return withPrisma((prisma) =>
    prisma.siteContactSettings.findUnique({
      where: { id: CONTACT_ID },
      select: { email: true, phone: true, workingHours: true },
    }),
  );
}

async function writeContacts(values: ContactSnapshot): Promise<void> {
  await withPrisma((prisma) =>
    prisma.siteContactSettings.upsert({
      where: { id: CONTACT_ID },
      update: values,
      create: { id: CONTACT_ID, ...values },
    }),
  );
}

async function restoreContacts(
  snapshot: ContactSnapshot | null,
): Promise<void> {
  if (snapshot) {
    await writeContacts(snapshot);
    return;
  }
  await withPrisma((prisma) =>
    prisma.siteContactSettings.deleteMany({ where: { id: CONTACT_ID } }),
  );
}

const blockOf = (page: Page): Locator =>
  page.getByRole("region", { name: d.launchTitle, exact: true });

function rowOf(page: Page, label: string): Locator {
  return blockOf(page)
    .getByRole("list", { name: d.launchStepsAria })
    .getByRole("listitem")
    .filter({ hasText: label });
}

/** «Виконано N з 8», read off the block. */
async function doneCount(page: Page): Promise<number> {
  const text = await blockOf(page)
    .getByText(/^Виконано \d+ з \d+$/)
    .textContent();
  const match = /(\d+) з (\d+)/.exec(text ?? "");
  expect(match, `no progress line in «${text}»`).not.toBeNull();
  expect(Number(match![2])).toBe(LAUNCH_STEPS.length);
  return Number(match![1]);
}

async function openDashboard(page: Page): Promise<void> {
  await page.goto("/");
  await expect(blockOf(page)).toBeVisible();
}

async function openHelp(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: header.sectionHelp }).click();
  return page.getByRole("dialog");
}

test.describe("«Запуск магазину» on the dashboard (TASK-2528)", () => {
  test.describe.configure({ mode: "serial" });

  let hiddenBefore = false;

  test.beforeAll(async () => {
    hiddenBefore = await readHidden();
    // The e2e seed leaves the placeholder contacts, so a step is open and the
    // list has something to show — once it is not hidden.
    await writeHidden(false);
  });

  test.afterAll(async () => {
    await writeHidden(hiddenBefore);
  });

  test("every step of the list has a check, and every check a step", () => {
    expect(Object.keys(CHECKS).sort()).toEqual(
      LAUNCH_STEPS.map((step) => step.key).sort(),
    );
  });

  test("each step opens its screen and pins its scenario step", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await loginAsAdmin(page);

    for (const step of LAUNCH_STEPS) {
      await test.step(step.key, async () => {
        await openDashboard(page);
        const row = rowOf(page, step.label.text);
        await expect(row).toHaveCount(1);

        // «Відкрити екран» → the step's screen.
        const open = row.getByRole("link", {
          name: `${d.launchOpenScreen} «${step.label.text}»`,
          exact: true,
        });
        await expect(open).toBeVisible();
        await expect(open).toBeEnabled();
        await open.click();
        const entry = new URL(step.entry, "http://x");
        await expect
          .poll(() => new URL(page.url()).pathname)
          .toBe(entry.pathname);
        for (const [key, value] of entry.searchParams) {
          expect(new URL(page.url()).searchParams.get(key)).toBe(value);
        }
        await expect(page).toHaveTitle(textPattern(CHECKS[step.key].title));

        // «Показати в сценарії» → the panel, on the linked step; no navigation.
        await openDashboard(page);
        const scenario = SCENARIOS.find(
          (s) => s.id === step.scenario.scenarioId,
        );
        expect(
          scenario,
          `no scenario «${step.scenario.scenarioId}»`,
        ).toBeDefined();
        const index = scenarioStepIndex(SCENARIOS, step.scenario);
        expect(
          index,
          `no step «${step.scenario.stepId}»`,
        ).toBeGreaterThanOrEqual(0);

        await rowOf(page, step.label.text)
          .getByRole("button", {
            name: `${d.launchShowInScenario} «${step.label.text}»`,
            exact: true,
          })
          .click();
        expect(new URL(page.url()).pathname).toBe("/");
        const panel = page.getByRole("complementary", {
          name: header.scenarioPanelLabel(scenario!.title),
          exact: true,
        });
        await expect(panel).toBeVisible();
        await expect(
          panel.getByText(
            header.scenarioStep(index + 1, scenario!.steps.length),
            { exact: true },
          ),
        ).toBeVisible();
        await expect(
          panel.getByText(scenario!.steps[index].do, { exact: true }),
        ).toBeVisible();

        await panel.getByRole("button", { name: header.scenarioUnpin }).click();
        await expect(panel).toHaveCount(0);
      });
    }
  });

  test("a step is marked by the data alone: contacts", async ({ page }) => {
    test.setTimeout(120_000);
    const snapshot = await readContacts();
    const contacts = LAUNCH_STEPS.find((step) => step.key === "contacts")!;
    try {
      // The seed's placeholders — the step is open.
      await writeContacts({
        email: SEED_CONTACT_EMAIL,
        phone: SEED_CONTACT_PHONE,
        workingHours: "Пн–Пт 09:00–18:00",
      });
      await loginAsAdmin(page);
      await openDashboard(page);
      await expect(rowOf(page, contacts.label.text)).toHaveAttribute(
        "data-state",
        "todo",
      );
      const before = await doneCount(page);

      // The shop's own contacts — done after a reload, nothing ticked by hand.
      await writeContacts({
        email: "launch-e2e@example.com",
        phone: "+380 67 123 4567",
        workingHours: "Пн–Пт 09:00–18:00",
      });
      await page.reload();
      await expect(rowOf(page, contacts.label.text)).toHaveAttribute(
        "data-state",
        "done",
      );
      expect(await doneCount(page)).toBe(before + 1);
    } finally {
      await restoreContacts(snapshot);
    }
  });

  test("«Сховати» removes the list; «Довідка розділу» brings it back", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    try {
      await loginAsAdmin(page);
      await openDashboard(page);

      await blockOf(page)
        .getByRole("button", { name: d.launchHide, exact: true })
        .click();
      await expect(blockOf(page)).toHaveCount(0);
      expect(await readHidden()).toBe(true);

      // Hidden for the shop, not for this tab: a reload keeps it away.
      await page.reload();
      await expect(
        page.getByRole("button", { name: header.sectionHelp }),
      ).toBeVisible();
      await expect(blockOf(page)).toHaveCount(0);

      const sheet = await openHelp(page);
      await sheet
        .getByRole("button", { name: header.sectionHelpLaunchRestore })
        .click();
      await expect(sheet).toHaveCount(0);
      await expect(blockOf(page)).toBeVisible();
      expect(await readHidden()).toBe(false);
    } finally {
      await writeHidden(false);
    }
  });
});
