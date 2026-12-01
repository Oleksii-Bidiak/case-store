import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { dict } from "../../apps/store-admin/src/shared/config";
import {
  ensureAt,
  exactName,
  textPattern,
  withPrisma,
  type ScenarioE2E,
} from "./scenario-e2e";

/**
 * Сц2 «Каталог: категорія → товар → група й колір» in a browser
 * (`apps/store-admin/src/features/product-form/scenario.ts`).
 *
 * Everything the scenario teaches to create is created through the UI, named
 * with this run's tag: the category, its characteristic, the product, the
 * group. Two things are written straight to the DB, because the browser part
 * is not what the step is about:
 *
 * - the product's photo (step `catalog.publish`) — an upload would go through
 *   the API's image pipeline onto the local disk and leave a file behind every
 *   run; the publish gate only counts image rows;
 * - the category switched off (step `catalog.hiddenCategory`) — the state the
 *   step diagnoses; switching it back on IS done in the UI;
 * - a second product for the bulk step, so a «group» means two positions.
 *
 * Teardown removes rows by the tag: products (images, spec values cascade),
 * groups (axes cascade), categories (characteristics cascade — including the
 * «Колір» one a bulk colour creates on the root).
 */

export interface CatalogState {
  run: string;
  /** Prefix of every name this run creates — the cleanup key. */
  tag: string;
  categoryName: string;
  attributeLabel: string;
  productName: string;
  secondName: string;
  groupName: string;
  categoryId: string | null;
  productId: string | null;
  secondId: string | null;
  groupId: string | null;
}

const c = dict.categories;
const a = dict.attributeDefinitions;
const p = dict.products;
const pub = dict.productPublish;
const g = dict.productGroups;
const gf = dict.productGroupForm;

/** 1×1 transparent PNG — the admin renders photos with a plain `<img>`. */
const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

function need(id: string | null, what: string): string {
  expect(id, `${what} — an earlier step did not record it`).toBeTruthy();
  return id!;
}

function toastText(page: Page, text: string) {
  return page.getByText(text, { exact: true }).first();
}

/** The «Публікація» panel of the product page. */
function publishPanel(page: Page) {
  return page.getByRole("region", { name: pub.heading, exact: true });
}

/** Tick a product row of the list by its name. */
async function selectRow(page: Page, name: string): Promise<void> {
  const box = page.getByRole("checkbox", {
    name: dict.common.registry.selectRowAria(name),
    exact: true,
  });
  await box.check();
  await expect(box).toBeChecked();
}

/** The values of a product's variant attributes (`Product.attributes`). */
async function attributeValues(productId: string): Promise<string[]> {
  const row = await withPrisma((prisma) =>
    prisma.product.findUniqueOrThrow({
      where: { id: productId },
      select: { attributes: true },
    }),
  );
  const json = row.attributes;
  return json && typeof json === "object" && !Array.isArray(json)
    ? Object.values(json).map(String)
    : [];
}

export const CATALOG_E2E: ScenarioE2E<CatalogState> = {
  async setup() {
    const run = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const tag = `E2E Сц2 ${run}`;
    return {
      run,
      tag,
      categoryName: `${tag} Чохли`,
      attributeLabel: `Підтримка MagSafe ${run}`,
      productName: `${tag} Чохол MagSafe`,
      secondName: `${tag} Чохол синій`,
      groupName: `${tag} Чохол — кольори`,
      categoryId: null,
      productId: null,
      secondId: null,
      groupId: null,
    };
  },

  async teardown(state) {
    await withPrisma(async (prisma) => {
      // Products before their group and category (both Restrict the product).
      await prisma.product.deleteMany({
        where: { name: { startsWith: state.tag } },
      });
      await prisma.productGroup.deleteMany({
        where: { name: { startsWith: state.tag } },
      });
      await prisma.category.deleteMany({
        where: { name: { startsWith: state.tag } },
      });
    });
  },

  steps: {
    "catalog.category": {
      async arrange({ page }) {
        await page.goto("/categories/new");
      },
      async act({ page, state, target }) {
        await page.locator("#category-name").fill(state.categoryName);
        await target.click();
        await expect(toastText(page, c.toastCreated)).toBeVisible();
        // Back to the tree, not into the new category's card.
        await page.waitForURL(/\/categories$/);
        await expect(
          page.getByRole("button", {
            name: c.tree.actionsLabel(state.categoryName),
            exact: true,
          }),
        ).toBeVisible();

        const category = await withPrisma((prisma) =>
          prisma.category.findFirstOrThrow({
            where: { name: state.categoryName },
            select: { id: true, isActive: true },
          }),
        );
        expect(category.isActive).toBe(true);
        state.categoryId = category.id;
      },
    },

    "catalog.attributes": {
      async arrange({ page, state }) {
        const categoryId = need(state.categoryId, "categoryId");
        await ensureAt(page, "/categories");
        // The way the scenario says: «⋯» of the row → «Редагувати».
        await page
          .getByRole("button", {
            name: c.tree.actionsLabel(state.categoryName),
            exact: true,
          })
          .click();
        await page
          .getByRole("menuitem", { name: c.tree.edit, exact: true })
          .click();
        await page.waitForURL(new RegExp(`/categories/${categoryId}/edit$`));
      },
      async act({ page, state, target }) {
        const categoryId = need(state.categoryId, "categoryId");
        await target.click();
        const dialog = page.getByRole("dialog", { name: a.createTitle });
        await dialog.locator("#attr-key").fill("magsafe");
        await dialog.locator("#attr-label").fill(state.attributeLabel);
        // Free text cannot be a filter; «Так / Ні» can.
        await expect(dialog.locator("#attr-filterable")).toBeDisabled();
        await dialog.locator("#attr-type").click();
        await page
          .getByRole("option", { name: a.typeBoolean, exact: true })
          .click();
        await dialog.locator("#attr-filterable").check();
        await dialog
          .getByRole("button", { name: a.submitCreate, exact: true })
          .click();
        await expect(toastText(page, a.toastCreated)).toBeVisible();
        await expect(dialog).toBeHidden();

        // Saved at once — the category form has nothing unsaved.
        const section = page.getByRole("region", {
          name: a.heading,
          exact: true,
        });
        await expect(section.getByText(state.attributeLabel)).toBeVisible();
        await expect(
          section.getByText(a.filterableBadge, { exact: true }),
        ).toBeVisible();
        await expect(page.getByText(/^Незбережені зміни/)).toHaveCount(0);

        const definition = await withPrisma((prisma) =>
          prisma.attributeDefinition.findUniqueOrThrow({
            where: { categoryId_key: { categoryId, key: "magsafe" } },
            select: { isFilterable: true },
          }),
        );
        expect(definition.isFilterable).toBe(true);
      },
    },

    "catalog.product": {
      async arrange({ page }) {
        await page.goto("/products/new");
      },
      async act({ page, state, target }) {
        const categoryId = need(state.categoryId, "categoryId");
        // No category yet: the characteristics wait for one.
        await expect(
          page.getByText(dict.productSpecs.noCategory).first(),
        ).toBeVisible();

        await page.locator("#product-name").fill(state.productName);
        await page.locator("#product-price").fill("499");
        await page.locator("#product-category").fill(state.categoryName);
        await page
          .getByRole("option", { name: textPattern(state.categoryName) })
          .click();
        // The category's template arrived in «Характеристики».
        await expect(
          page.getByText(state.attributeLabel).first(),
        ).toBeVisible();

        await target.click();
        await page.waitForURL(new RegExp(`/products/${UUID}/edit$`));
        await expect(toastText(page, p.toastDraftCreated)).toBeVisible();

        const productId = new URL(page.url()).pathname.split("/")[2]!;
        const product = await withPrisma((prisma) =>
          prisma.product.findUniqueOrThrow({
            where: { id: productId },
            select: { isActive: true, categoryId: true, name: true },
          }),
        );
        expect(product).toEqual({
          isActive: false,
          categoryId,
          name: state.productName,
        });
        state.productId = productId;
        await expect(
          publishPanel(page).getByText(pub.draftBadge, { exact: true }),
        ).toBeVisible();
      },
    },

    "catalog.edit": {
      async arrange({ page, state }) {
        await ensureAt(
          page,
          `/products/${need(state.productId, "productId")}/edit`,
        );
      },
      async act({ page, state, target }) {
        const productId = need(state.productId, "productId");
        await page.locator("#product-stock").fill("5");
        await expect(page.getByText(/^Незбережені зміни/)).toBeVisible();
        await expect(
          page.getByRole("button", {
            name: dict.canon.discardChanges,
            exact: true,
          }),
        ).toBeVisible();

        // An in-app link asks before it drops the edit.
        await page.getByRole("link", { name: p.back, exact: true }).click();
        const leave = page.getByRole("alertdialog", {
          name: dict.canon.unsavedLeaveTitle,
        });
        await expect(leave).toBeVisible();
        await leave
          .getByRole("button", { name: dict.canon.unsavedLeaveStay })
          .click();
        await expect(leave).toBeHidden();
        expect(new URL(page.url()).pathname).toBe(
          `/products/${productId}/edit`,
        );

        const saved = page.waitForResponse(
          (res) =>
            res.request().method() === "PUT" &&
            new URL(res.url()).pathname.endsWith(`/products/${productId}`),
        );
        await target.click();
        const response = await saved;
        expect(response.ok(), await response.text()).toBe(true);
        await expect(toastText(page, p.toastUpdated)).toBeVisible();
        await expect(page.getByText(/^Незбережені зміни/)).toHaveCount(0);

        const product = await withPrisma((prisma) =>
          prisma.product.findUniqueOrThrow({
            where: { id: productId },
            select: { stock: true },
          }),
        );
        expect(product.stock).toBe(5);
      },
    },

    "catalog.publish": {
      async arrange({ page, state }) {
        const productId = need(state.productId, "productId");
        await ensureAt(page, `/products/${productId}/edit`);
        // Name, category and price are there; no photo — the gate holds.
        const panel = publishPanel(page);
        await expect(panel.getByTestId("publish-check-photo")).toHaveAttribute(
          "data-done",
          "false",
        );
        await expect(
          panel.getByRole("button", { name: pub.publish, exact: true }),
        ).toBeDisabled();

        await withPrisma((prisma) =>
          prisma.productImage.create({
            data: {
              productId,
              url: PIXEL,
              alt: state.productName,
              isPrimary: true,
            },
          }),
        );
        await page.reload();
        await expect(
          publishPanel(page).getByTestId("publish-check-photo"),
        ).toHaveAttribute("data-done", "true");
      },
      async act({ page, state, target }) {
        const productId = need(state.productId, "productId");
        await target.click();
        await expect(toastText(page, pub.toastPublished)).toBeVisible();
        await expect(
          publishPanel(page).getByText(pub.liveBadge, { exact: true }),
        ).toBeVisible();
        const product = await withPrisma((prisma) =>
          prisma.product.findUniqueOrThrow({
            where: { id: productId },
            select: { isActive: true },
          }),
        );
        expect(product.isActive).toBe(true);
      },
    },

    "catalog.hiddenCategory": {
      async arrange({ page, state }) {
        const productId = need(state.productId, "productId");
        const categoryId = need(state.categoryId, "categoryId");
        // The situation the step diagnoses: the category switched off.
        await withPrisma((prisma) =>
          prisma.category.update({
            where: { id: categoryId },
            data: { isActive: false },
          }),
        );
        await ensureAt(page, `/products/${productId}/edit`);
        await page.reload();
      },
      async act({ page, state }) {
        const categoryId = need(state.categoryId, "categoryId");
        const panel = publishPanel(page);
        await expect(panel).toContainText(
          textPattern(
            `${pub.hiddenByCategoryLive}«${state.categoryName}»${pub.hiddenByCategoryTail}`,
          ),
        );
        // Published, yet not «Показується».
        await expect(
          panel.getByText(pub.draftBadge, { exact: true }),
        ).toBeVisible();

        await panel
          .getByRole("link", {
            name: pub.hiddenByCategoryLinkAria(state.categoryName),
            exact: true,
          })
          .click();
        await page.waitForURL(new RegExp(`/categories/${categoryId}/edit$`));

        const active = page.locator("#category-active");
        await expect(active).not.toBeChecked();
        await active.click();
        await expect(active).toBeChecked();
        await page
          .getByRole("button", { name: exactName(dict.common.save) })
          .click();
        await expect(toastText(page, c.toastUpdated)).toBeVisible();
        await page.waitForURL(/\/categories$/);

        const category = await withPrisma((prisma) =>
          prisma.category.findUniqueOrThrow({
            where: { id: categoryId },
            select: { isActive: true },
          }),
        );
        expect(category.isActive).toBe(true);
      },
    },

    "catalog.group": {
      async arrange({ page }) {
        await page.goto("/product-groups/new");
      },
      async act({ page, state, target }) {
        await page.locator("#group-name").fill(state.groupName);
        await page
          .getByRole("button", { name: gf.addAxis, exact: true })
          .click();
        await page
          .getByRole("combobox", { name: gf.axisNameAria(1), exact: true })
          .fill("Колір");
        await target.click();
        await expect(toastText(page, g.toastCreated)).toBeVisible();
        await page.waitForURL(/\/product-groups$/);

        const group = await withPrisma((prisma) =>
          prisma.productGroup.findFirstOrThrow({
            where: { name: state.groupName },
            select: { id: true, axes: { select: { name: true } } },
          }),
        );
        expect(group.axes.map((axis) => axis.name)).toEqual(["Колір"]);
        state.groupId = group.id;
      },
    },

    "catalog.positions": {
      async arrange({ page, state }) {
        await page.goto(
          `/product-groups/${need(state.groupId, "groupId")}/edit`,
        );
      },
      async act({ page, state, target }) {
        const groupId = need(state.groupId, "groupId");
        const productId = need(state.productId, "productId");
        await target.click();
        const dialog = page.getByRole("dialog", { name: g.pickerTitle });
        await dialog
          .getByRole("searchbox", { name: g.pickerSearchAria })
          .fill(state.productName);
        await dialog
          .getByRole("checkbox", {
            name: new RegExp(`^${textPattern(state.productName).source}`),
          })
          .check();
        await dialog
          .getByRole("button", { name: g.pickerSubmit(1), exact: true })
          .click();
        await expect(toastText(page, g.toastAdded(1))).toBeVisible();
        await expect(dialog).toBeHidden();

        const product = await withPrisma((prisma) =>
          prisma.product.findUniqueOrThrow({
            where: { id: productId },
            select: { groupId: true },
          }),
        );
        expect(product.groupId).toBe(groupId);
      },
    },

    "catalog.bulk": {
      async arrange({ page, state }) {
        const categoryId = need(state.categoryId, "categoryId");
        // The second colour of the family, outside any group yet.
        const second = await withPrisma((prisma) =>
          prisma.product.create({
            data: {
              name: state.secondName,
              slug: `e2e-sc2-${state.run}-blue`,
              price: "499.00",
              categoryId,
              isActive: false,
            },
            select: { id: true },
          }),
        );
        state.secondId = second.id;

        await page.goto(`/products?search=${encodeURIComponent(state.run)}`);
        await selectRow(page, state.productName);
        await selectRow(page, state.secondName);
      },
      async act({ page, state, target }) {
        const groupId = need(state.groupId, "groupId");
        const ids = [
          need(state.productId, "productId"),
          need(state.secondId, "secondId"),
        ];

        // «У групу…» — both rows into the family.
        await target.click();
        const groupDialog = page.getByRole("dialog", {
          name: p.bulk.groupDialogTitle,
        });
        await groupDialog.locator("#bulk-group-picker").fill(state.groupName);
        await page
          .getByRole("option", { name: exactName(state.groupName) })
          .click();
        await groupDialog
          .getByRole("button", { name: p.bulk.groupSubmit, exact: true })
          .click();
        await expect(groupDialog).toBeHidden();
        await expect
          .poll(() =>
            withPrisma((prisma) =>
              prisma.product.count({ where: { id: { in: ids }, groupId } }),
            ),
          )
          .toBe(2);

        // «Колір…» — the selection was cleared by the write: pick again.
        await selectRow(page, state.productName);
        await selectRow(page, state.secondName);
        await page
          .getByRole("button", { name: p.bulkColor, exact: true })
          .click();
        const colorDialog = page.getByRole("dialog", {
          name: p.bulk.colorDialogTitle,
        });
        await colorDialog.locator("#bulk-color-input").fill("Чорний");
        await colorDialog
          .getByRole("button", { name: p.bulk.colorSubmit, exact: true })
          .click();
        await expect(colorDialog).toBeHidden();
        for (const id of ids) {
          await expect.poll(() => attributeValues(id)).toContain("Чорний");
        }

        // «Скасувати останню масову дію» in «⋯» puts the colour back.
        await page
          .getByRole("button", {
            name: dict.common.registry.bulkMoreAria,
            exact: true,
          })
          .click();
        await page
          .getByRole("menuitem", { name: p.bulk.undo, exact: true })
          .click();
        for (const id of ids) {
          await expect.poll(() => attributeValues(id)).not.toContain("Чорний");
        }
      },
    },
  },
};
