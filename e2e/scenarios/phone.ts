import { randomUUID } from "node:crypto";
import {
  expect,
  type Locator,
  type Page,
  type Response,
} from "@playwright/test";
import { dict } from "../../apps/store-admin/src/shared/config";
import { formatKop } from "../../apps/store-admin/src/shared/lib/money-kop";
import { waitForHydration } from "../fixtures/hydration";
import {
  E2E_PRODUCT_SLUG,
  clearMoneyEntries,
  moneyColumns,
} from "../fixtures/seed-e2e";
import {
  ensureAt,
  exactName,
  orderNumberOf,
  textPattern,
  withPrisma,
  type ScenarioE2E,
} from "./scenario-e2e";

/**
 * Сц4 «Телефонне замовлення, копія, скасування» in a browser
 * (`apps/store-admin/src/features/order-create/scenario.ts`).
 *
 * The phone order is made through the form — a walk-in («Без акаунта») with
 * one unit of the e2e product and «Інша доставка», which needs no Nova Poshta
 * directory — and that very order is copied with «Скасувати #… — замінено».
 * Three more orders of one unit are written straight to the DB:
 *
 * - CONFIRMED and paid by bank transfer (a journal entry, as in the returns
 *   scenario) — cancelled from «Змінити статус», then «Повернути гроші»;
 * - CANCELLED after SHIPPED, stock not returned — «Посилку повернуто на склад»;
 * - CANCELLED before shipment, stock already returned — restored.
 *
 * Stock: each order that holds a unit took it from `test-product` (the form
 * through the API, the fixtures by hand in setup), and teardown gives back
 * whatever is still held (`restockedAt` empty) — so the product's stock ends
 * where it started, whichever step failed.
 *
 * Order STATUS names are not in the dictionary: the two the menu is pressed
 * by are mirrored here from `entities/order/status-label.ts`, which this
 * suite cannot import (it drags the generated API client in).
 */

/** 499 ₴ — the order total of every DB fixture here. */
const UNIT_KOP = 49_900;
const STATUS_CANCELLED = "Скасовано";
const STATUS_PENDING = "Очікує підтвердження";

export interface PhoneState {
  run: string;
  /** The walk-in's phone, typed into the form. */
  phone: string;
  firstName: string;
  productId: string;
  productName: string;
  paidOrderId: string;
  shippedOrderId: string;
  cancelledOrderId: string;
  /** Made through the form in `phone.create`. */
  createdId: string | null;
  /** Made by «Створити копію» in `phone.copy`. */
  copyId: string | null;
}

const o = dict.orders;
const c = dict.orderCreate;
const m = dict.orderMoney;

function need(id: string | null, what: string): string {
  expect(id, `${what} — an earlier step did not record it`).toBeTruthy();
  return id!;
}

function region(page: Page, name: string): Locator {
  return page.getByRole("region", { name, exact: true });
}

function toast(page: Page, text: string): Locator {
  return page.getByText(text, { exact: true }).first();
}

async function orderRow(id: string) {
  return withPrisma((prisma) =>
    prisma.order.findUniqueOrThrow({
      where: { id },
      select: {
        status: true,
        paymentStatus: true,
        restockedAt: true,
        copiedFromId: true,
      },
    }),
  );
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

/** The order card, loaded: its heading names the order. */
async function openCard(page: Page, orderId: string): Promise<void> {
  await ensureAt(page, `/orders/${orderId}`);
  await expect(
    page.getByRole("heading", { name: await orderNumberOf(orderId) }),
  ).toBeVisible();
}

/** «Змінити статус» → `status` in «Можна змінити на», and the write lands. */
async function pickStatus(
  page: Page,
  orderId: string,
  menu: Locator,
  status: string,
): Promise<void> {
  await menu.click();
  const item = page
    .getByRole("group", { name: dict.orderStatus.menuAllowed, exact: true })
    .getByRole("menuitem", { name: status, exact: true });
  const written = expectWrite(
    page,
    "PATCH",
    new RegExp(`/admin/orders/${orderId}/status$`),
  );
  await item.click();
  await written;
}

export const PHONE_E2E: ScenarioE2E<PhoneState> = {
  async setup() {
    const run = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const phone = `+38067${Date.now().toString().slice(-7)}`;
    const total = (UNIT_KOP / 100).toFixed(2);
    return withPrisma(async (prisma) => {
      const product = await prisma.product.findUniqueOrThrow({
        where: { slug: E2E_PRODUCT_SLUG },
        select: { id: true, name: true },
      });
      const guest = {
        guestName: "Сценарій Телефон",
        guestPhone: phone.replace(/\D/g, ""),
        deliveryMethod: "OTHER" as const,
        shippingAddress: {
          deliveryMethod: "OTHER",
          firstName: "Сценарій",
          lastName: "Телефон",
          phone,
          city: "Київ",
          address1: `вул. Тестова, 1 (${run})`,
        },
        subtotal: total,
        total,
        items: {
          create: [{ productId: product.id, quantity: 1, price: total }],
        },
      };

      const paid = await prisma.order.create({
        data: {
          ...guest,
          status: "CONFIRMED",
          paymentMethod: "BANK_TRANSFER",
          ...moneyColumns({ total, status: "CONFIRMED", paidKop: UNIT_KOP }),
          paidAt: new Date(),
          moneyEntries: {
            create: [
              {
                direction: "IN",
                kind: "BANK_TRANSFER",
                amountKop: UNIT_KOP,
                occurredAt: new Date(),
              },
            ],
          },
        },
        select: { id: true },
      });
      // Shipped, then refused: cancelled from SHIPPED, the unit still out.
      const shipped = await prisma.order.create({
        data: {
          ...guest,
          status: "CANCELLED",
          paymentMethod: "ON_DELIVERY",
          ...moneyColumns({ total, status: "CANCELLED" }),
          statusHistory: {
            create: [
              {
                changeType: "STATUS",
                fromStatus: "SHIPPED",
                toStatus: "CANCELLED",
              },
            ],
          },
        },
        select: { id: true },
      });
      // Cancelled before shipment by mistake: its unit is back on the shelf.
      const cancelled = await prisma.order.create({
        data: {
          ...guest,
          status: "CANCELLED",
          paymentMethod: "ON_DELIVERY",
          ...moneyColumns({ total, status: "CANCELLED" }),
          restockedAt: new Date(),
          statusHistory: {
            create: [
              {
                changeType: "STATUS",
                fromStatus: "PENDING",
                toStatus: "CANCELLED",
              },
            ],
          },
        },
        select: { id: true },
      });
      // The units the paid and the shipped orders hold, as placed orders would.
      await prisma.product.update({
        where: { id: product.id },
        data: { stock: { decrement: 2 } },
      });

      return {
        run,
        phone,
        firstName: `Сценарій ${run}`,
        productId: product.id,
        productName: product.name,
        paidOrderId: paid.id,
        shippedOrderId: shipped.id,
        cancelledOrderId: cancelled.id,
        createdId: null,
        copyId: null,
      };
    });
  },

  async teardown(state) {
    await withPrisma(async (prisma) => {
      const known = [
        state.paidOrderId,
        state.shippedOrderId,
        state.cancelledOrderId,
        ...(state.createdId ? [state.createdId] : []),
        ...(state.copyId ? [state.copyId] : []),
      ];
      const orders = await prisma.order.findMany({
        where: {
          OR: [
            { id: { in: known } },
            // A copy whose id the step did not get to record.
            ...(state.createdId ? [{ copiedFromId: state.createdId }] : []),
          ],
        },
        select: {
          id: true,
          copiedFromId: true,
          restockedAt: true,
          items: { select: { productId: true, quantity: true } },
        },
      });
      // Give back what is still held: an order holds its units until its
      // stock is returned (`restockedAt`).
      for (const order of orders) {
        if (order.restockedAt) continue;
        for (const item of order.items) {
          await prisma.product.update({
            where: { id: item.productId },
            data: { stock: { increment: item.quantity } },
          });
        }
      }
      const ids = orders.map((order) => order.id);
      await clearMoneyEntries(prisma, ids);
      // Copies first: a copy points at its original.
      await prisma.order.deleteMany({
        where: { id: { in: ids }, copiedFromId: { not: null } },
      });
      await prisma.order.deleteMany({ where: { id: { in: ids } } });
    });
  },

  steps: {
    "phone.create": {
      async arrange({ page, state }) {
        // As a person would: from the orders screen.
        await page.goto("/orders");
        await page
          .getByRole("link", { name: o.createCta, exact: true })
          .click();
        await expect(page).toHaveURL(/\/orders\/new$/);
        const form = page.locator("form").filter({
          has: page.getByRole("button", { name: c.submit, exact: true }),
        });
        await waitForHydration(form);

        await page.getByRole("tab", { name: c.modeGuest, exact: true }).click();
        await page
          .getByLabel(c.contactPhone, { exact: true })
          .fill(state.phone);
        await page
          .getByLabel(c.contactName, { exact: true })
          .fill(state.firstName);
        await page
          .getByLabel(c.contactLastName, { exact: true })
          .fill("Телефон");

        await page
          .getByRole("searchbox", { name: c.itemsSearchAria })
          .fill(state.productName);
        await page
          .getByRole("button", {
            name: c.itemsAddAria(state.productName),
            exact: true,
          })
          .click();

        await page
          .getByRole("group", { name: c.deliveryMethodAria, exact: true })
          .getByRole("button", {
            name: o.deliveryMethodLabels.OTHER,
            exact: true,
          })
          .click();
        await page.getByLabel(c.addressCity, { exact: true }).fill("Київ");
        await page
          .getByLabel(c.addressAddress1, { exact: true })
          .fill(`вул. Тестова, 2 (${state.run})`);
      },
      async act({ page, state, target }) {
        // A filled form is not dropped by «Скасувати» unasked.
        await page.getByRole("button", { name: c.cancel, exact: true }).click();
        const leave = page.getByRole("alertdialog", {
          name: dict.canon.unsavedLeaveTitle,
        });
        await expect(leave).toBeVisible();
        await leave
          .getByRole("button", {
            name: dict.canon.unsavedLeaveStay,
            exact: true,
          })
          .click();
        await expect(leave).toBeHidden();
        await expect(page).toHaveURL(/\/orders\/new$/);

        const posted = expectWrite(page, "POST", /\/api\/admin\/orders$/);
        await target.click();
        const body = (await (await posted).json()) as { data: { id: string } };
        state.createdId = body.data.id;
        await expect(
          page.getByRole("heading", { name: c.createdHeading, exact: true }),
        ).toBeVisible();

        const row = await orderRow(state.createdId);
        expect(row.status).toBe("PENDING");
      },
    },

    "phone.created": {
      async act({ page, state, target }) {
        const orderId = need(state.createdId, "the phone order");
        await expect(
          // `createdNumber` adds the «#» itself.
          page.getByText(
            c.createdNumber((await orderNumberOf(orderId)).slice(1)),
          ),
        ).toBeVisible();
        // The buyer link — or, on a server without a storefront address, why
        // there is none. Either way the screen says it, once.
        await expect(
          page
            .getByText(c.createdLinkOnce)
            .or(page.getByText(c.createdLinkUnavailable)),
        ).toBeVisible();

        await target.click();
        await expect(page).toHaveURL(new RegExp(`/orders/${orderId}$`));
        await expect(
          page.getByRole("heading", { name: await orderNumberOf(orderId) }),
        ).toBeVisible();
      },
    },

    "phone.copy": {
      async arrange({ page, state }) {
        await openCard(page, need(state.createdId, "the phone order"));
      },
      async act({ page, state, target }) {
        const originalId = need(state.createdId, "the phone order");
        await waitForHydration(target);
        await target.click();
        await expect(page).toHaveURL(new RegExp(`copyOf=${originalId}`));

        const cancelOriginal = page.getByRole("checkbox", {
          name: c.copyCancelOriginal(await orderNumberOf(originalId)),
          exact: true,
        });
        await expect(cancelOriginal).toBeChecked();

        const posted = expectWrite(page, "POST", /\/api\/admin\/orders$/);
        await page.getByRole("button", { name: c.submit, exact: true }).click();
        const response = await posted;
        expect(response.request().postDataJSON()).toMatchObject({
          copyOfOrderId: originalId,
          cancelOriginal: true,
        });
        state.copyId = (
          (await response.json()) as { data: { id: string } }
        ).data.id;
        await expect(
          page.getByRole("heading", { name: c.createdHeading, exact: true }),
        ).toBeVisible();

        const original = await orderRow(originalId);
        expect(original.status).toBe("CANCELLED");
        expect(original.restockedAt).not.toBeNull();
        expect((await orderRow(state.copyId)).copiedFromId).toBe(originalId);

        await openCard(page, originalId);
        await expect(page.getByText(o.replacedBy).first()).toBeVisible();
      },
    },

    "phone.cancel": {
      async arrange({ page, state }) {
        await openCard(page, state.paidOrderId);
      },
      async act({ page, state, target }) {
        await pickStatus(page, state.paidOrderId, target, STATUS_CANCELLED);

        const row = await orderRow(state.paidOrderId);
        expect(row.status).toBe("CANCELLED");
        expect(row.restockedAt).not.toBeNull();
        await expect(
          region(page, m.heading).getByRole("button", {
            name: m.payoutAction,
            exact: true,
          }),
        ).toBeVisible();
      },
    },

    "phone.refund": {
      async arrange({ page, state }) {
        await openCard(page, state.paidOrderId);
      },
      async act({ page, state, target }) {
        await target.click();
        const dialog = page.getByRole("dialog", { name: m.payoutTitle });
        await expect(dialog).toBeVisible();
        // «Як повертаємо» — cash is the default way.
        await expect(
          dialog
            .getByRole("radiogroup", { name: m.payoutMethodLegend })
            .getByRole("radio", {
              name: m.payoutMethods.CASH_REFUND,
              exact: true,
            }),
        ).toBeChecked();
        await dialog
          .getByLabel(m.reasonLabel, { exact: true })
          .fill("Замовлення скасовано");
        const written = expectWrite(
          page,
          "POST",
          new RegExp(`/admin/orders/${state.paidOrderId}/money/`),
        );
        await dialog
          .getByRole("button", {
            name: exactName(m.payoutSubmit(formatKop(UNIT_KOP))),
          })
          .click();
        await written;
        await expect(dialog).toBeHidden();
        await expect(toast(page, m.payoutToast)).toBeVisible();

        await expect
          .poll(async () => (await orderRow(state.paidOrderId)).paymentStatus)
          .toBe("REFUNDED");
        await expect(
          region(page, m.heading).getByText(
            dict.orderStatus.paymentLabels.REFUNDED,
            { exact: true },
          ),
        ).toBeVisible();
        // Nothing is held any more — nothing to give back.
        await expect(target).toHaveCount(0);
      },
    },

    "phone.parcel": {
      async arrange({ page, state }) {
        await openCard(page, state.shippedOrderId);
      },
      async act({ page, state, target }) {
        await target.click();
        const confirm = page.getByRole("alertdialog", {
          name: o.parcelReturnConfirmTitle,
        });
        await expect(confirm).toContainText(
          o.parcelReturnLine(state.productName, 1),
        );
        const written = expectWrite(
          page,
          "POST",
          new RegExp(`/admin/orders/${state.shippedOrderId}/parcel-returned$`),
        );
        await confirm
          .getByRole("button", { name: o.parcelReturnConfirm, exact: true })
          .click();
        await written;
        await expect(toast(page, o.parcelReturnDone)).toBeVisible();

        expect(
          (await orderRow(state.shippedOrderId)).restockedAt,
        ).not.toBeNull();
        await expect(
          page.getByText(dict.orderStatus.parcelReturnedHistoryNote).first(),
        ).toBeVisible();
        // Once only: the action is gone.
        await expect(target).toHaveCount(0);
      },
    },

    "phone.restore": {
      async arrange({ page, state }) {
        await openCard(page, state.cancelledOrderId);
      },
      async act({ page, state, target }) {
        await pickStatus(page, state.cancelledOrderId, target, STATUS_PENDING);

        await expect
          .poll(async () => {
            const row = await orderRow(state.cancelledOrderId);
            return `${row.status}/${row.restockedAt === null}`;
          })
          .toBe("PENDING/true");
        await expect(
          page.getByText(textPattern(o.holdsStock(1))).first(),
        ).toBeVisible();
      },
    },
  },
};
