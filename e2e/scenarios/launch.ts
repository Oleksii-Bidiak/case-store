import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { dict } from "../../apps/store-admin/src/shared/config";
import { E2E_PRODUCT_SLUG, moneyColumns } from "../fixtures/seed-e2e";
import { waitForHydration } from "../fixtures/hydration";
import {
  ensureAt,
  orderNumberOf,
  withPrisma,
  type ScenarioE2E,
} from "./scenario-e2e";

/**
 * Сц1 «Запуск магазину з нуля» in a browser
 * (`apps/store-admin/src/features/site-contact-form/scenario.ts`).
 *
 * Three of its screens edit SINGLETONS every other spec shares — the site
 * contacts, the SEO settings and the delivery settings — and the storefront
 * caches the first two by tag. So each value is changed, saved and PUT BACK
 * THROUGH THE SCREEN (a save purges the storefront's cache; a Prisma write
 * would not). `setup` snapshots the rows anyway: `teardown` writes the
 * snapshot back for a singleton a step left changed: after a failure, for
 * site contacts that had no email/phone to save back through the form, and
 * always for delivery (uncached, and a switched-off courier keeps the city
 * and price the step typed).
 *
 * Its own rows — a draft LEGAL page, a pickup point, a customer and a PENDING
 * order — carry the run prefix and are deleted in `teardown`.
 */

const CONTACT_ID = "00000000-0000-0000-0000-000000000001";
const SEO_ID = "00000000-0000-0000-0000-000000000002";
const DELIVERY_ID = "00000000-0000-0000-0000-000000000003";

interface ContactSnapshot {
  email: string | null;
  phone: string | null;
}

interface DeliverySnapshot {
  npEnabled: boolean;
  pickupEnabled: boolean;
  courierEnabled: boolean;
  otherEnabled: boolean;
  courierCityName: string | null;
  courierPrice: string;
  courierFreeFrom: string | null;
}

export interface LaunchState {
  run: string;
  /** `null` — the row did not exist before the run. */
  contact: ContactSnapshot | null;
  seoSiteName: { value: string | null } | null;
  delivery: DeliverySnapshot | null;
  /** Singletons a step changed and has not put back yet. */
  dirty: { contact: boolean; seo: boolean; delivery: boolean };
  /** Step `launch.pickup` switched the pickup card on (unsaved) to reach the list. */
  pickupFlipped: boolean;
  pageId: string;
  pageTitle: string;
  pointName: string;
  customerEmail: string;
  orderId: string;
}

const sc = dict.siteContactForm;
const seo = dict.seoSettingsForm;
const ds = dict.deliverySettingsForm;
const pp = dict.pickupPointForm;

/** The storefront's `SITE_NAME` (`store-client/src/shared/config/site.ts`): what it shows when the shop has no name. */
const STOREFRONT_FALLBACK_NAME = "CaseStore";

/** Resolves once a write to `url` answered, failing on a refusal. */
function expectWrite(page: Page, url: RegExp): Promise<void> {
  return page
    .waitForResponse(
      (res) => res.request().method() !== "GET" && url.test(res.url()),
    )
    .then(async (res) => {
      expect(res.ok(), await res.text()).toBe(true);
    });
}

function toast(page: Page, text: string): Locator {
  return page.getByText(text, { exact: true }).first();
}

function unsavedBar(page: Page): Locator {
  return page.getByText(/^Незбережені зміни:/);
}

/** The form holding `control`, once React owns its submit. */
async function hydratedForm(page: Page, control: Locator): Promise<void> {
  const form = page.locator("form").filter({ has: control });
  await expect(form).toBeVisible();
  await waitForHydration(form);
}

function textbox(scope: Page | Locator, name: string): Locator {
  return scope.getByRole("textbox", { name, exact: true });
}

function deliverySwitch(page: Page, name: string): Locator {
  return page.getByRole("switch", { name, exact: true });
}

async function isOn(control: Locator): Promise<boolean> {
  return (await control.getAttribute("aria-checked")) === "true";
}

export const LAUNCH_E2E: ScenarioE2E<LaunchState> = {
  async setup() {
    const run = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const customerEmail = `e2e-scenario-launch-${run}@test.com`;
    const orderId = randomUUID();
    const pageTitle = `E2E Публічна оферта ${run}`;
    return withPrisma(async (prisma) => {
      const contact = await prisma.siteContactSettings.findUnique({
        where: { id: CONTACT_ID },
        select: { email: true, phone: true },
      });
      const seoRow = await prisma.seoSettings.findUnique({
        where: { id: SEO_ID },
        select: { siteName: true },
      });
      const delivery = await prisma.deliverySetting.findUnique({
        where: { id: DELIVERY_ID },
      });

      // A legal page as the demo seed leaves them: a placeholder where the
      // seller's requisites go. A DRAFT, so no storefront spec ever sees it.
      const legal = await prisma.page.create({
        data: {
          kind: "LEGAL",
          slug: `e2e-offer-${run}`,
          title: pageTitle,
          content: "<p>Продавець: ЄДРПОУ / ІПН [ЄДРПОУ або ІПН].</p>",
          status: "DRAFT",
        },
        select: { id: true },
      });

      // The «пробне замовлення» a buyer would place on the storefront.
      const product = await prisma.product.findUniqueOrThrow({
        where: { slug: E2E_PRODUCT_SLUG },
        select: { id: true },
      });
      const customer = await prisma.user.create({
        data: {
          email: customerEmail,
          firstName: "Scenario",
          lastName: "Launch",
          isActive: true,
        },
      });
      await prisma.order.create({
        data: {
          id: orderId,
          userId: customer.id,
          status: "PENDING",
          ...moneyColumns({ total: "499.00", status: "PENDING" }),
          paymentMethod: "ON_DELIVERY",
          subtotal: "499.00",
          total: "499.00",
          items: {
            create: [{ productId: product.id, quantity: 1, price: "499.00" }],
          },
        },
      });

      return {
        run,
        contact,
        seoSiteName: seoRow ? { value: seoRow.siteName } : null,
        delivery: delivery
          ? {
              npEnabled: delivery.npEnabled,
              pickupEnabled: delivery.pickupEnabled,
              courierEnabled: delivery.courierEnabled,
              otherEnabled: delivery.otherEnabled,
              courierCityName: delivery.courierCityName,
              courierPrice: delivery.courierPrice.toString(),
              courierFreeFrom: delivery.courierFreeFrom?.toString() ?? null,
            }
          : null,
        dirty: { contact: false, seo: false, delivery: false },
        pickupFlipped: false,
        pageId: legal.id,
        pageTitle,
        pointName: `E2E точка ${run}`,
        customerEmail,
        orderId,
      };
    });
  },

  async teardown(state) {
    await withPrisma(async (prisma) => {
      if (state.dirty.contact) {
        if (state.contact) {
          await prisma.siteContactSettings.update({
            where: { id: CONTACT_ID },
            data: state.contact,
          });
        } else {
          await prisma.siteContactSettings.deleteMany({
            where: { id: CONTACT_ID },
          });
        }
      }
      if (state.dirty.seo) {
        if (state.seoSiteName) {
          await prisma.seoSettings.update({
            where: { id: SEO_ID },
            data: { siteName: state.seoSiteName.value },
          });
        } else {
          await prisma.seoSettings.deleteMany({ where: { id: SEO_ID } });
        }
      }
      if (state.dirty.delivery) {
        if (state.delivery) {
          await prisma.deliverySetting.update({
            where: { id: DELIVERY_ID },
            data: state.delivery,
          });
        } else {
          await prisma.deliverySetting.deleteMany({
            where: { id: DELIVERY_ID },
          });
        }
      }
      await prisma.pickupPoint.deleteMany({
        where: { name: state.pointName },
      });
      await prisma.page.deleteMany({ where: { id: state.pageId } });
      await prisma.order.deleteMany({ where: { id: state.orderId } });
      await prisma.user.deleteMany({ where: { email: state.customerEmail } });
    });
  },

  steps: {
    "launch.contacts": {
      async arrange({ page }) {
        await page.goto("/settings/contact");
        await hydratedForm(page, textbox(page, sc.email));
      },
      async act({ page, state, target }) {
        const email = textbox(page, sc.email);
        const phone = textbox(page, sc.phone);
        const before = {
          email: await email.inputValue(),
          phone: await phone.inputValue(),
        };

        await email.fill(`e2e-launch-${state.run}@test.com`);
        await phone.fill("+380 44 123 4567");
        await expect(unsavedBar(page)).toBeVisible();
        await expect(
          page.getByRole("button", {
            name: dict.canon.discardChanges,
            exact: true,
          }),
        ).toBeVisible();

        // Leaving by a link asks first; «Залишитися» keeps the edit.
        await page
          .getByRole("navigation")
          .getByRole("link", { name: dict.nav.seoSettings, exact: true })
          .filter({ visible: true })
          .first()
          .click();
        const leave = page.getByRole("alertdialog", {
          name: dict.canon.unsavedLeaveTitle,
        });
        await expect(leave).toBeVisible();
        await leave
          .getByRole("button", { name: dict.canon.unsavedLeaveStay })
          .click();
        await expect(leave).toBeHidden();
        await expect(page).toHaveURL(/\/settings\/contact$/);

        state.dirty.contact = true;
        const saved = expectWrite(page, /\/api\/admin\/site-contact$/);
        await target.click();
        await saved;
        await expect(toast(page, dict.siteContact.toastUpdated)).toBeVisible();
        await expect(unsavedBar(page)).toHaveCount(0);
        const row = await withPrisma((prisma) =>
          prisma.siteContactSettings.findUniqueOrThrow({
            where: { id: CONTACT_ID },
            select: { email: true },
          }),
        );
        expect(row.email).toBe(`e2e-launch-${state.run}@test.com`);

        // Put the shop's own contacts back through the form, when it had any
        // (a never-written row has nothing the form could save back).
        if (before.email && before.phone) {
          await email.fill(before.email);
          await phone.fill(before.phone);
          const restored = expectWrite(page, /\/api\/admin\/site-contact$/);
          await target.click();
          await restored;
          await expect(unsavedBar(page)).toHaveCount(0);
          state.dirty.contact = false;
        }
      },
    },

    "launch.store-name": {
      async arrange({ page }) {
        await page.goto("/settings/seo");
        await hydratedForm(page, textbox(page, seo.siteName));
      },
      async act({ page, state, target }) {
        const name = textbox(page, seo.siteName);
        const before = await name.inputValue();
        const region = page.getByRole("region", {
          name: seo.sectionStore,
          exact: true,
        });
        await expect(region.getByText(seo.siteNameLogoNote)).toBeVisible();
        // The logo has its own button, which saves on its own.
        await expect(
          region
            .getByRole("button", { name: dict.storeLogo.upload, exact: true })
            .or(
              region.getByRole("button", {
                name: dict.storeLogo.replace,
                exact: true,
              }),
            ),
        ).toBeVisible();

        state.dirty.seo = true;
        await name.fill(`E2E Магазин ${state.run}`);
        const saved = expectWrite(page, /\/api\/admin\/seo-settings$/);
        await target.click();
        await saved;
        await expect(toast(page, dict.seoSettings.toastUpdated)).toBeVisible();
        const row = await withPrisma((prisma) =>
          prisma.seoSettings.findUniqueOrThrow({
            where: { id: SEO_ID },
            select: { siteName: true },
          }),
        );
        expect(row.siteName).toBe(`E2E Магазин ${state.run}`);

        // Back through the form: the save purges the storefront's cache. The
        // form cannot CLEAR the name (a blank field is sent as «no change»,
        // TASK-2719), so a shop that had none gets the storefront's own
        // fallback written instead — the same «CaseStore» every storefront spec
        // expects — and teardown puts the row back to null without the
        // storefront ever showing anything else.
        await name.fill(before || STOREFRONT_FALLBACK_NAME);
        const restored = expectWrite(page, /\/api\/admin\/seo-settings$/);
        await target.click();
        await restored;
        await expect(unsavedBar(page)).toHaveCount(0);
        state.dirty.seo = before === "";
      },
    },

    "launch.legal": {
      async arrange({ page }) {
        await page.goto("/pages");
      },
      async act({ page, state, target }) {
        await target.click();
        await expect(page).toHaveURL(/[?&]kind=LEGAL\b/);
        await page
          .getByRole("link", { name: state.pageTitle, exact: true })
          .click();
        await expect(page).toHaveURL(
          new RegExp(`/pages/${state.pageId}/edit$`),
        );

        const title = textbox(page, dict.pageForm.title);
        await expect(title).toHaveValue(state.pageTitle);
        await hydratedForm(page, title);
        await title.fill(`${state.pageTitle} (ТОВ «Е2Е»)`);
        const saved = expectWrite(
          page,
          new RegExp(`/api/admin/pages/${state.pageId}$`),
        );
        await page
          .getByRole("button", { name: dict.common.save, exact: true })
          .click();
        await saved;
        await expect(toast(page, dict.pages.toastUpdated)).toBeVisible();
      },
    },

    "launch.delivery": {
      async arrange({ page }) {
        await page.goto("/settings/delivery");
        await hydratedForm(page, deliverySwitch(page, ds.courierTitle));
      },
      async act({ page, state, target }) {
        const courier = deliverySwitch(page, ds.courierTitle);
        const city = textbox(page, ds.courierCity);
        const price = textbox(page, ds.courierPrice);
        const wasOn = await isOn(courier);
        const before = wasOn
          ? { city: await city.inputValue(), price: await price.inputValue() }
          : null;

        // Switch the courier on with a city and a price, and save.
        state.dirty.delivery = true;
        if (!wasOn) await courier.click();
        await city.fill("Київ");
        await price.fill(String(100 + (Date.now() % 800)));
        const saved = expectWrite(page, /\/api\/admin\/delivery-settings$/);
        await target.click();
        await saved;
        await expect(
          toast(page, dict.deliverySettings.toastUpdated),
        ).toBeVisible();
        await expect(unsavedBar(page)).toHaveCount(0);

        // Back as it was — a courier left on would reach every checkout spec.
        if (wasOn) {
          await city.fill(before!.city);
          await price.fill(before!.price);
        } else {
          await courier.click();
        }
        const restored = expectWrite(page, /\/api\/admin\/delivery-settings$/);
        await target.click();
        await restored;
        await expect(unsavedBar(page)).toHaveCount(0);
        // Still `dirty`: switching the courier off keeps the city and price
        // just typed, so teardown writes the snapshot back (delivery settings
        // are read uncached — a DB write is enough there).

        // Everything off: the warning, and no way to save. Discarded, not saved.
        for (const name of [
          ds.npTitle,
          ds.pickupTitle,
          ds.courierTitle,
          ds.otherTitle,
        ]) {
          const control = deliverySwitch(page, name);
          if (await isOn(control)) await control.click();
        }
        await expect(page.getByText(ds.allOffTitle)).toBeVisible();
        await expect(target).toBeDisabled();
        await page
          .getByRole("button", { name: dict.canon.discardChanges, exact: true })
          .click();
        await expect(unsavedBar(page)).toHaveCount(0);
        await expect(page.getByText(ds.allOffTitle)).toHaveCount(0);
      },
    },

    "launch.pickup": {
      async arrange({ page, state }) {
        await ensureAt(page, "/settings/delivery");
        const pickup = deliverySwitch(page, ds.pickupTitle);
        await hydratedForm(page, pickup);
        // The point list lives inside the card, shown while it is on. The flip
        // stays unsaved and is discarded below.
        if (!(await isOn(pickup))) {
          await pickup.click();
          state.pickupFlipped = true;
        }
      },
      async act({ page, state, target }) {
        await target.click();
        const dialog = page.getByRole("dialog", { name: pp.createTitle });
        await expect(dialog).toBeVisible();
        await textbox(dialog, pp.name).fill(state.pointName);
        await textbox(dialog, pp.city).fill("Київ");
        await textbox(dialog, pp.address).fill(
          `вул. Тестова, 1 (${state.run})`,
        );
        await expect(
          dialog.getByRole("switch", { name: pp.isActive, exact: true }),
        ).toBeChecked();
        const created = expectWrite(page, /\/api\/admin\/pickup-points$/);
        await dialog
          .getByRole("button", { name: pp.submit, exact: true })
          .click();
        await created;
        await expect(dialog).toBeHidden();
        await expect(toast(page, pp.toastCreated)).toBeVisible();
        await expect(
          page.getByRole("row").filter({ hasText: state.pointName }),
        ).toContainText(dict.pickupPoints.statusActive);

        // The point saved on its own; the card's switch is still the form's.
        if (state.pickupFlipped) {
          await expect(unsavedBar(page)).toBeVisible();
          await page
            .getByRole("button", {
              name: dict.canon.discardChanges,
              exact: true,
            })
            .click();
          await expect(unsavedBar(page)).toHaveCount(0);
        }
      },
    },

    "launch.first-order": {
      async arrange({ page }) {
        await page.goto("/orders");
      },
      async act({ page, state, target }) {
        await target.click();
        await expect(page).toHaveURL(/[?&]status=PENDING\b/);
        await expect(
          page
            .getByRole("row")
            .filter({ hasText: await orderNumberOf(state.orderId) }),
        ).toBeVisible();
      },
    },
  },
};
