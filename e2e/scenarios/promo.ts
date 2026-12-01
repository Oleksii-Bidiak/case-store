import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { dict } from "../../apps/store-admin/src/shared/config";
import { waitForHydration } from "../fixtures/hydration";
import { CLIENT_ORIGIN } from "../fixtures/ports";
import { E2E_PRODUCT_SLUG } from "../fixtures/seed-e2e";
import { ensureAt, withPrisma, type ScenarioE2E } from "./scenario-e2e";

/**
 * Сц6 «Промокод і головна під акцію» in a browser
 * (`apps/store-admin/src/features/discount-form/scenario.ts`).
 *
 * Everything is made through the screens and named by the run: a promo code
 * shown on «Акції» (checked on the storefront's /promo, which reads the live
 * feed — no cache stands between), a DRAFT banner (it never reaches the
 * storefront), and a hand-picked carousel that is published and put on the
 * homepage.
 *
 * The homepage block list is a SHARED singleton: adding a block shifts the
 * others' positions. Setup snapshots every block's position, teardown removes
 * the scenario's block and writes the snapshot back (the storefront runs
 * `next dev`, which renders the homepage per request — nothing to revalidate).
 */

export interface PromoState {
  run: string;
  code: string;
  bannerTitle: string;
  carouselTitle: string;
  productName: string;
  /** Homepage block id → position, before the scenario. */
  homeOrder: Record<string, number>;
}

const d = dict.discounts;
const f = dict.discountForm;
const b = dict.banners;
const bf = dict.bannerForm;
const cr = dict.carousels;
const cf = dict.carouselForm;
const ci = dict.carouselItems;
const toHome = dict.carouselToHome;

function toast(page: Page, text: string): Locator {
  return page.getByText(text, { exact: true }).first();
}

/** Resolves once `method …path` answered, failing on a refusal. */
async function expectWrite(
  page: Page,
  method: string,
  path: RegExp,
): Promise<void> {
  const response = await page.waitForResponse(
    (res) =>
      res.request().method() === method &&
      path.test(new URL(res.url()).pathname),
  );
  expect(response.ok(), await response.text()).toBe(true);
}

/** The carousel's row in the list. */
function carouselRow(page: Page, title: string): Locator {
  return page.getByRole("row").filter({
    has: page.getByRole("link", { name: title, exact: true }),
  });
}

async function carouselOf(title: string) {
  return withPrisma((prisma) =>
    prisma.carousel.findFirst({
      where: { title },
      select: { id: true, status: true },
    }),
  );
}

export const PROMO_E2E: ScenarioE2E<PromoState> = {
  async setup() {
    const run = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    return withPrisma(async (prisma) => {
      const product = await prisma.product.findUniqueOrThrow({
        where: { slug: E2E_PRODUCT_SLUG },
        select: { name: true },
      });
      const blocks = await prisma.homeBlock.findMany({
        select: { id: true, sortOrder: true },
      });
      return {
        run,
        // Latin and digits only — the code rule.
        code: `E2E${run.replace(/-/g, "").toUpperCase()}`,
        bannerTitle: `E2E банер ${run}`,
        carouselTitle: `E2E карусель ${run}`,
        productName: product.name,
        homeOrder: Object.fromEntries(
          blocks.map((block) => [block.id, block.sortOrder]),
        ),
      };
    });
  },

  async teardown(state) {
    await withPrisma(async (prisma) => {
      await prisma.discount.deleteMany({ where: { code: state.code } });
      await prisma.banner.deleteMany({ where: { title: state.bannerTitle } });

      const carousels = await prisma.carousel.findMany({
        where: { title: state.carouselTitle },
        select: { id: true },
      });
      const ids = carousels.map((carousel) => carousel.id);
      // The block first: deleting the carousel would orphan it, not remove it.
      await prisma.homeBlock.deleteMany({ where: { carouselId: { in: ids } } });
      await prisma.carousel.deleteMany({ where: { id: { in: ids } } });

      // Every other block back where it stood.
      for (const [id, sortOrder] of Object.entries(state.homeOrder)) {
        await prisma.homeBlock.updateMany({
          where: { id },
          data: { sortOrder },
        });
      }
    });
  },

  steps: {
    "promo.create": {
      async arrange({ page, state }) {
        await page.goto("/discounts");
        await page.getByRole("link", { name: d.add, exact: true }).click();
        await expect(page).toHaveURL(/\/discounts\/new$/);
        const code = page.getByLabel(f.code, { exact: true });
        await waitForHydration(page.locator("form").filter({ has: code }));

        await code.fill(state.code);
        await page.getByLabel(f.value, { exact: true }).fill("10");
        await page.getByLabel(f.maxRedemptions, { exact: true }).fill("5");
        await page.getByLabel(f.perUserLimit, { exact: true }).fill("1");
        // Private until published here — off by default.
        const onPromo = page.getByRole("switch", {
          name: f.showOnPromoPage,
          exact: true,
        });
        await expect(onPromo).not.toBeChecked();
        await onPromo.click();
        await expect(onPromo).toBeChecked();
      },
      async act({ page, state, target }) {
        const created = expectWrite(page, "POST", /\/api\/admin\/discounts$/);
        await target.click();
        await created;
        await expect(toast(page, d.toastCreated)).toBeVisible();
        await expect(page).toHaveURL(/\/discounts$/);

        const row = page
          .getByRole("row")
          .filter({ hasText: state.code })
          .first();
        await expect(row).toBeVisible();
        await expect(row).toContainText(d.onPromoPage);

        const saved = await withPrisma((prisma) =>
          prisma.discount.findUniqueOrThrow({
            where: { code: state.code },
            select: {
              isActive: true,
              showOnPromoPage: true,
              maxRedemptions: true,
              perUserLimit: true,
            },
          }),
        );
        expect(saved).toEqual({
          isActive: true,
          showOnPromoPage: true,
          maxRedemptions: 5,
          perUserLimit: 1,
        });

        // Step «promo.storefront», the part a browser can see: the code is
        // on the storefront's «Акції». Its own tab — the admin page stays.
        const shop = await page.context().newPage();
        try {
          await shop.goto(`${CLIENT_ORIGIN}/promo`);
          await expect(
            shop.getByText(state.code, { exact: true }),
          ).toBeVisible();
        } finally {
          await shop.close();
        }
      },
    },

    "promo.banner": {
      async arrange({ page, state }) {
        await page.goto("/banners");
        await page.getByRole("link", { name: b.add, exact: true }).click();
        await expect(page).toHaveURL(/\/banners\/new$/);
        const title = page.getByLabel(bf.title, { exact: true });
        await waitForHydration(page.locator("form").filter({ has: title }));

        // The bar needs no picture; the banner stays a draft, off the site.
        await page
          .getByRole("radio", {
            name: bf.placements.ANNOUNCEMENT_BAR,
            exact: true,
          })
          .click();
        await title.fill(state.bannerTitle);
      },
      async act({ page, state, target }) {
        const created = expectWrite(page, "POST", /\/api\/admin\/banners$/);
        await target.click();
        await created;
        await expect(toast(page, b.toastCreated)).toBeVisible();
        await expect(page).toHaveURL(/\/banners$/);
        await expect(page.getByText(state.bannerTitle).first()).toBeVisible();

        const saved = await withPrisma((prisma) =>
          prisma.banner.findFirstOrThrow({
            where: { title: state.bannerTitle },
            select: { placement: true, status: true },
          }),
        );
        expect(saved).toEqual({
          placement: "ANNOUNCEMENT_BAR",
          status: "DRAFT",
        });
      },
    },

    "promo.carousel": {
      async arrange({ page, state }) {
        await page.goto("/carousels");
        await page.getByRole("link", { name: cr.add, exact: true }).click();
        await expect(page).toHaveURL(/\/carousels\/new$/);
        const title = page.getByLabel(cf.title, { exact: true });
        await waitForHydration(page.locator("form").filter({ has: title }));

        await title.fill(state.carouselTitle);
        await page
          .getByRole("radio", { name: cf.sourceOptions.MANUAL, exact: true })
          .click();
        await page
          .getByRole("searchbox", { name: ci.searchPlaceholder })
          .fill(state.productName);
        await page
          .getByRole("list", { name: ci.searchPlaceholder })
          .getByRole("listitem")
          .filter({ hasText: state.productName })
          .getByRole("button", { name: ci.addLabel, exact: true })
          .click();
        await expect(
          page.getByRole("button", {
            name: ci.removeAria(state.productName),
            exact: true,
          }),
        ).toBeVisible();
      },
      async act({ page, state, target }) {
        await target.click();
        await expect(toast(page, cr.toastCreated)).toBeVisible();
        await expect(page).toHaveURL(/\/carousels$/);
        await expect(carouselRow(page, state.carouselTitle)).toContainText(
          cr.statusLabels.DRAFT,
        );

        await expect
          .poll(async () => (await carouselOf(state.carouselTitle))?.status)
          .toBe("DRAFT");
      },
    },

    "promo.publish": {
      async arrange({ page, state }) {
        await ensureAt(page, "/carousels");
        await carouselRow(page, state.carouselTitle)
          .getByRole("button", {
            name: dict.common.registry.rowActionsAria(state.carouselTitle),
            exact: true,
          })
          .click();
      },
      async act({ page, state, target }) {
        const published = expectWrite(
          page,
          "PATCH",
          /\/api\/admin\/carousels\/[^/]+\/publish$/,
        );
        await target.click();
        await published;
        await expect(toast(page, cr.toastPublished)).toBeVisible();
        // Published — and on no homepage block: the trap line.
        await expect(carouselRow(page, state.carouselTitle)).toContainText(
          cr.homeTrap,
        );
        expect((await carouselOf(state.carouselTitle))?.status).toBe(
          "PUBLISHED",
        );
      },
    },

    "promo.home": {
      async arrange({ page, state }) {
        await ensureAt(page, "/carousels");
        await page
          .getByRole("button", {
            name: `${cr.addToHome} — ${state.carouselTitle}`,
            exact: true,
          })
          .click();
        await expect(
          page.getByRole("dialog", {
            name: toHome.title(state.carouselTitle),
          }),
        ).toBeVisible();
      },
      async act({ page, state, target }) {
        const added = expectWrite(page, "POST", /\/api\/admin\/home-blocks$/);
        await target.click();
        await added;
        await expect(
          toast(page, toHome.toastAdded(state.carouselTitle)),
        ).toBeVisible();
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(carouselRow(page, state.carouselTitle)).not.toContainText(
          cr.homeTrap,
        );
        await expect(
          page.getByRole("button", {
            name: `${cr.addToHome} — ${state.carouselTitle}`,
          }),
        ).toHaveCount(0);

        const carousel = await carouselOf(state.carouselTitle);
        const blocks = await withPrisma((prisma) =>
          prisma.homeBlock.count({ where: { carouselId: carousel?.id } }),
        );
        expect(blocks).toBe(1);
      },
    },
  },
};
