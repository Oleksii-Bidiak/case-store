import { randomUUID } from "node:crypto";
import {
  expect,
  type Locator,
  type Page,
  type Response,
} from "@playwright/test";
import { dict } from "../../apps/store-admin/src/shared/config";
import { waitForHydration } from "../fixtures/hydration";
import { E2E_ADMIN_EMAIL } from "../fixtures/seed-e2e";
import {
  ensureAt,
  textPattern,
  withPrisma,
  type ScenarioE2E,
} from "./scenario-e2e";

/**
 * Сц7 «Другий співробітник» in a browser
 * (`apps/store-admin/src/features/staff-create/scenario.ts`).
 *
 * The e2e admin is a DEPUTY (`role: ADMIN`, not the owner — `seed-e2e.ts`),
 * so the owner-only step is checked from the other side: the runner asserts
 * the admin level is NOT offered, and the step proves what the deputy sees
 * instead. The manager branch is walked for real: a template made on its
 * screen, a manager hired through the wizard with it, the hire found in the
 * action log, the access switched off on the card.
 *
 * Setup writes one more template, named by the run: on an empty list the
 * templates screen repeats «Створити шаблон» under its empty sentence, and the
 * step names the header's button — a single one only while the list has rows.
 */

export interface StaffState {
  run: string;
  email: string;
  firstName: string;
  lastName: string;
  password: string;
  baseTemplate: string;
  template: string;
  /** The e2e admin — the author the action log is filtered by. */
  adminId: string;
  /** Hired in `staff.manager`. */
  staffId: string | null;
}

const s = dict.staff;
const a = dict.auditLog;

function need(id: string | null, what: string): string {
  expect(id, `${what} — an earlier step did not record it`).toBeTruthy();
  return id!;
}

function toast(page: Page, text: string): Locator {
  return page.getByText(text, { exact: true }).first();
}

/** Resolves with the answer to `method …path`, failing on a refusal. */
async function expectWrite(
  page: Page,
  method: string,
  path: RegExp,
): Promise<Response> {
  const response = await page.waitForResponse(
    (res) =>
      res.request().method() === method &&
      path.test(new URL(res.url()).pathname),
  );
  expect(response.ok(), await response.text()).toBe(true);
  return response;
}

/** «Додати співробітника» → «Хто» filled → «Далі»: the wizard on «Доступ». */
async function wizardToAccess(page: Page, state: StaffState): Promise<Locator> {
  await ensureAt(page, "/staff");
  const open = page.getByRole("button", { name: s.create, exact: true });
  await waitForHydration(open);
  await open.click();
  const wizard = page.getByRole("dialog", { name: s.createHeading });
  await expect(wizard).toBeVisible();
  await wizard.getByLabel(s.fieldEmail, { exact: true }).fill(state.email);
  await wizard
    .getByLabel(s.fieldFirstName, { exact: true })
    .fill(state.firstName);
  await wizard
    .getByLabel(s.fieldLastName, { exact: true })
    .fill(state.lastName);
  await wizard.getByRole("button", { name: s.next, exact: true }).click();
  await expect(
    wizard.getByRole("radio", { name: s.levelManagerOption, exact: true }),
  ).toBeVisible();
  return wizard;
}

export const STAFF_E2E: ScenarioE2E<StaffState> = {
  async setup() {
    const run = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const baseTemplate = `E2E основа ${run}`;
    return withPrisma(async (prisma) => {
      const admin = await prisma.user.findUniqueOrThrow({
        where: { email: E2E_ADMIN_EMAIL },
        select: { id: true },
      });
      await prisma.permissionTemplate.create({
        data: {
          name: baseTemplate,
          items: { create: [{ permission: "orders:read" }] },
        },
      });
      return {
        run,
        email: `e2e-scenario-staff-${run}@test.com`,
        firstName: "Сценарій",
        lastName: `Менеджер ${run}`,
        password: "E2eScenario1!",
        baseTemplate,
        template: `E2E шаблон ${run}`,
        adminId: admin.id,
        staffId: null,
      };
    });
  },

  async teardown(state) {
    await withPrisma(async (prisma) => {
      // Rights cascade with the person; the log keeps its rows by design.
      await prisma.user.deleteMany({ where: { email: state.email } });
      await prisma.permissionTemplate.deleteMany({
        where: { name: { in: [state.baseTemplate, state.template] } },
      });
    });
  },

  steps: {
    "staff.admin": {
      async arrange({ page, state }) {
        await wizardToAccess(page, state);
      },
      async act({ page }) {
        // The runner proved the admin level is not offered; this is what a
        // deputy reads in its place — and the manager level is the one left.
        const wizard = page.getByRole("dialog", { name: s.createHeading });
        await expect(wizard.getByText(s.levelAdminOwnerOnly)).toBeVisible();
        await expect(
          wizard.getByRole("radio", {
            name: s.levelManagerOption,
            exact: true,
          }),
        ).toBeChecked();

        // Out of the half-made hire, through the guard.
        await wizard.getByRole("button", { name: s.prev, exact: true }).click();
        await wizard
          .getByRole("button", { name: dict.common.cancel, exact: true })
          .click();
        const leave = page.getByRole("alertdialog", {
          name: dict.canon.unsavedLeaveTitle,
        });
        await leave
          .getByRole("button", {
            name: dict.canon.unsavedLeaveConfirm,
            exact: true,
          })
          .click();
        await expect(wizard).toBeHidden();
      },
    },

    "staff.template": {
      async arrange({ page }) {
        await ensureAt(page, "/staff");
        await page
          .getByRole("link", { name: s.templatesNav, exact: true })
          .click();
        await expect(page).toHaveURL(/\/staff\/templates$/);
      },
      async act({ page, state, target }) {
        await waitForHydration(target);
        await target.click();
        const dialog = page.getByRole("dialog", {
          name: s.templateCreateHeading,
        });
        await expect(dialog).toBeVisible();
        await dialog
          .getByLabel(s.templateName, { exact: true })
          .fill(state.template);
        // One tick at least — the first box of the grid.
        await dialog.getByRole("checkbox").first().click();
        await expect(
          dialog.getByText(s.permissionsCount(0), { exact: true }),
        ).toHaveCount(0);

        const created = expectWrite(
          page,
          "POST",
          /\/api\/admin\/permission-templates$/,
        );
        await dialog
          .getByRole("button", { name: dict.common.save, exact: true })
          .click();
        await created;
        await expect(
          toast(page, s.templateToastCreated(state.template)),
        ).toBeVisible();
        await expect(dialog).toBeHidden();
        await expect(page.getByText(state.template).first()).toBeVisible();
      },
    },

    "staff.manager": {
      async arrange({ page, state }) {
        const wizard = await wizardToAccess(page, state);
        await expect(
          wizard.getByRole("radio", {
            name: s.levelManagerOption,
            exact: true,
          }),
        ).toBeChecked();
        await wizard
          .getByRole("combobox", { name: s.fieldTemplate, exact: true })
          .click();
        await page
          .getByRole("option", { name: state.template, exact: true })
          .click();
        await wizard.getByRole("button", { name: s.next, exact: true }).click();
        await wizard
          .getByLabel(s.fieldPassword, { exact: true })
          .fill(state.password);
      },
      async act({ page, state, target }) {
        const created = expectWrite(page, "POST", /\/api\/admin\/staff$/);
        await target.click();
        const body = (await (await created).json()) as {
          data: { id: string };
        };
        state.staffId = body.data.id;
        await expect(page).toHaveURL(new RegExp(`/staff/${state.staffId}$`));
        await expect(toast(page, s.createToastDone(state.email))).toBeVisible();

        // The template's rights were COPIED onto the person.
        const [person, template] = await withPrisma((prisma) =>
          Promise.all([
            prisma.user.findUniqueOrThrow({
              where: { id: state.staffId! },
              select: {
                role: true,
                permissions: { select: { permission: true } },
              },
            }),
            prisma.permissionTemplate.findUniqueOrThrow({
              where: { name: state.template },
              select: { items: { select: { permission: true } } },
            }),
          ]),
        );
        expect(person.role).toBe("MANAGER");
        expect(person.permissions.map((p) => p.permission).sort()).toEqual(
          template.items.map((item) => item.permission).sort(),
        );
      },
    },

    "staff.audit": {
      async arrange({ page, state }) {
        // «Фільтри» → «Співробітник» writes `actorId`; the action box, `action`.
        await page.goto(
          `/audit-log?action=staff.create&actorId=${state.adminId}`,
        );
      },
      async act({ page, state }) {
        const staffId = need(state.staffId, "the manager");
        await expect
          .poll(() =>
            withPrisma((prisma) =>
              prisma.auditLog.count({
                where: {
                  action: "staff.create",
                  entityId: staffId,
                  actorId: state.adminId,
                },
              }),
            ),
          )
          .toBe(1);

        // The «Співробітник» filter is on — its chip names the author.
        await expect(
          page.getByText(new RegExp(`^${textPattern(a.chipActor("")).source}`)),
        ).toBeVisible();
        // The hire, named by the person (or by its number, unresolved).
        await expect(
          page
            .getByRole("row")
            .filter({
              hasText: new RegExp(
                [
                  state.lastName,
                  state.email,
                  `#${staffId.slice(0, 8).toUpperCase()}`,
                ].join("|"),
              ),
            })
            .first(),
        ).toBeVisible();
      },
    },

    "staff.deactivate": {
      async arrange({ page, state }) {
        await page.goto(`/staff/${need(state.staffId, "the manager")}`);
        const tab = page.getByRole("tab", { name: s.tabAccount, exact: true });
        await waitForHydration(tab);
        await tab.click();
      },
      async act({ page, state, target }) {
        const staffId = need(state.staffId, "the manager");
        const written = expectWrite(
          page,
          "PATCH",
          new RegExp(`/api/admin/staff/${staffId}/status$`),
        );
        await target.click();
        await written;
        await expect(toast(page, s.statusToastDeactivated)).toBeVisible();
        await expect(
          page.getByRole("button", { name: s.statusActivate, exact: true }),
        ).toBeVisible();

        const row = await withPrisma((prisma) =>
          prisma.user.findUniqueOrThrow({
            where: { id: staffId },
            select: { isActive: true },
          }),
        );
        expect(row.isActive).toBe(false);
      },
    },
  },
};
