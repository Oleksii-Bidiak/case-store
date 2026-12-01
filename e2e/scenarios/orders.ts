import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { dict } from "../../apps/store-admin/src/shared/config";
import {
  formatKop,
  kopToInput,
} from "../../apps/store-admin/src/shared/lib/money-kop";
import { ORDERS_SCENARIO } from "../../apps/store-admin/src/features/order-status-update/scenario";
import { loginAsStaff } from "../fixtures/admin-session";
import { ADMIN_ORIGIN } from "../fixtures/ports";
import {
  E2E_MANAGER_RO_EMAIL,
  E2E_MANAGER_RO_PASSWORD,
  E2E_PRODUCT_SLUG,
  clearMoneyEntries,
  moneyColumns,
} from "../fixtures/seed-e2e";
import {
  ensureAt,
  exactName,
  textPattern,
  withPrisma,
  type ScenarioE2E,
} from "./scenario-e2e";

/**
 * Сц3 «Замовлення від нового до оплаченого» in a browser
 * (`apps/store-admin/src/features/order-status-update/scenario.ts`).
 *
 * Arrange, as in admin-order-money: a throwaway customer and three orders of
 * one unit of the e2e product, written straight to the DB —
 *
 * - Nova Poshta, cash on delivery, PENDING — walked by steps 1–6;
 * - ONLINE, unpaid, CONFIRMED — only for the «Оплату не підтверджено» question
 *   of step `orders.ship`;
 * - pickup, cash at the point, CONFIRMED — step `orders.pickup`. Its point is a
 *   snapshot in `shippingAddress` (that is all the card reads), so no
 *   `pickup_points` row is created and the storefront checkout is not touched.
 *
 * Every status write moves the order's lock token, so each move waits for the
 * card's own refetches before the next control is pressed.
 */

/** 499 ₴ — the order total of every order here. */
const UNIT_KOP = 49_900;

export interface OrdersState {
  run: string;
  customerEmail: string;
  npOrderId: string;
  onlineOrderId: string;
  pickupOrderId: string;
}

const o = dict.orders;
const s = dict.orderStatus;
const m = dict.orderMoney;
const h = dict.header;

function number(id: string): string {
  return `#${id.slice(0, 8).toUpperCase()}`;
}

function region(page: Page, name: string): Locator {
  return page.getByRole("region", { name, exact: true });
}

async function orderRow(id: string) {
  return withPrisma((prisma) =>
    prisma.order.findUniqueOrThrow({
      where: { id },
      select: { status: true, paymentStatus: true, trackingNumber: true },
    }),
  );
}

/** The DB catches up with the screen — polled, never slept. */
async function expectStatus(id: string, status: string): Promise<void> {
  await expect
    .poll(async () => (await orderRow(id)).status, { message: `order ${id}` })
    .toBe(status);
}

/** Resolves once the card re-read what a write invalidated (GET only). */
function refetched(
  page: Page,
  orderId: string,
  what: ReadonlyArray<"order" | "transitions" | "money">,
): Promise<unknown> {
  const suffix = {
    order: `/admin/orders/${orderId}`,
    transitions: `/admin/orders/${orderId}/allowed-transitions`,
    money: `/admin/orders/${orderId}/money`,
  };
  return Promise.all(
    what.map((key) =>
      page.waitForResponse(
        (res) =>
          res.request().method() === "GET" &&
          new URL(res.url()).pathname.endsWith(suffix[key]),
      ),
    ),
  );
}

/** Press a status control and wait for the write and the card's refetches. */
async function moveStatus(
  page: Page,
  orderId: string,
  press: () => Promise<void>,
): Promise<void> {
  const written = page.waitForResponse(
    (res) =>
      res.request().method() === "PATCH" &&
      new URL(res.url()).pathname.endsWith(`/admin/orders/${orderId}/status`),
  );
  const reread = refetched(page, orderId, ["order", "transitions", "money"]);
  await press();
  const response = await written;
  expect(response.ok(), await response.text()).toBe(true);
  await reread;
}

/** «Записати надходження» → the delivery's kind, prefilled sum → «Записати …». */
async function recordReceipt(
  page: Page,
  orderId: string,
  kind: string,
  open: Locator,
): Promise<void> {
  await open.click();
  const dialog = page.getByRole("dialog", { name: m.receiptTitle });
  await expect(dialog.getByRole("radio", { name: kind })).toBeChecked();
  await expect(dialog.getByLabel(m.amountLabel)).toHaveValue(
    kopToInput(UNIT_KOP),
  );
  const written = page.waitForResponse(
    (res) =>
      res.request().method() === "POST" &&
      new URL(res.url()).pathname.endsWith(`/admin/orders/${orderId}/money/in`),
  );
  const reread = refetched(page, orderId, ["transitions"]);
  await dialog
    .getByRole("button", {
      name: exactName(m.receiptSubmit(formatKop(UNIT_KOP))),
    })
    .click();
  const response = await written;
  expect(response.ok(), await response.text()).toBe(true);
  await reread;
  await expect(dialog).toBeHidden();
  await expect(page.getByText(m.receiptToast).first()).toBeVisible();
}

/**
 * A manager with `orders:read` only opens «Довідка розділу» on an order card:
 * the «Сценарії» tab tells them which right the step `stepId` needs. In a
 * context of its own — the runner's page stays the admin's.
 */
export async function expectRightSentence(
  page: Page,
  orderId: string,
  stepId: string,
): Promise<void> {
  const index = ORDERS_SCENARIO.steps.findIndex((step) => step.id === stepId);
  const right = ORDERS_SCENARIO.steps[index]?.rights?.[0];
  expect(right, `${stepId} asks for no right`).toBeDefined();

  const browser = page.context().browser();
  expect(browser, "no browser behind the page").not.toBeNull();
  const context = await browser!.newContext({ baseURL: ADMIN_ORIGIN });
  try {
    const reader = await context.newPage();
    await loginAsStaff(reader, {
      email: E2E_MANAGER_RO_EMAIL,
      password: E2E_MANAGER_RO_PASSWORD,
    });
    await reader.goto(`/orders/${orderId}`);
    await expect(
      reader.getByRole("heading", { name: number(orderId) }),
    ).toBeVisible();

    await reader
      .getByRole("button", { name: h.sectionHelp, exact: true })
      .click();
    const sheet = reader.getByRole("dialog");
    await sheet
      .getByRole("tab", { name: h.sectionHelpTabScenarios, exact: true })
      .click();
    const toggle = region(reader, h.scenariosHere).getByRole("button", {
      name: ORDERS_SCENARIO.title,
      exact: true,
    });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");

    const listId = await toggle.getAttribute("aria-controls");
    const steps = sheet.locator(`[id="${listId}"]`).locator(":scope > li");
    await expect(steps).toHaveCount(ORDERS_SCENARIO.steps.length);
    await expect(steps.nth(index)).toContainText(
      h.scenarioNeedsRight(right!.phrase),
    );
    // Without the right the step promises nothing — no way into its screen.
    await expect(
      steps
        .nth(index)
        .getByRole("link", { name: h.scenarioOpenScreen, exact: true }),
    ).toHaveCount(0);
  } finally {
    await context.close();
  }
}

export const ORDERS_E2E: ScenarioE2E<OrdersState> = {
  async setup() {
    const run = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const customerEmail = `e2e-scenario-orders-${run}@test.com`;
    const total = (UNIT_KOP / 100).toFixed(2);
    return withPrisma(async (prisma) => {
      const product = await prisma.product.findUniqueOrThrow({
        where: { slug: E2E_PRODUCT_SLUG },
        select: { id: true },
      });
      const customer = await prisma.user.create({
        data: {
          email: customerEmail,
          firstName: "Scenario",
          lastName: "Orders",
          isActive: true,
        },
      });
      const recipient = {
        firstName: "Scenario",
        lastName: "Orders",
        phone: "+380671234567",
        city: "Київ",
      };
      const order = async (data: {
        status: "PENDING" | "CONFIRMED";
        paymentMethod: "ON_DELIVERY" | "ONLINE";
        deliveryMethod: "NOVA_POSHTA" | "PICKUP";
        shippingAddress: Record<string, string>;
      }) => {
        const created = await prisma.order.create({
          data: {
            userId: customer.id,
            ...moneyColumns({ total, status: data.status }),
            ...data,
            subtotal: total,
            total,
            items: {
              create: [{ productId: product.id, quantity: 1, price: total }],
            },
          },
          select: { id: true },
        });
        return created.id;
      };

      const npOrderId = await order({
        status: "PENDING",
        paymentMethod: "ON_DELIVERY",
        deliveryMethod: "NOVA_POSHTA",
        shippingAddress: {
          ...recipient,
          address1: "Відділення №1",
          npWarehouseName: "Відділення №1",
        },
      });
      const onlineOrderId = await order({
        status: "CONFIRMED",
        paymentMethod: "ONLINE",
        deliveryMethod: "NOVA_POSHTA",
        shippingAddress: {
          ...recipient,
          address1: "Відділення №2",
          npWarehouseName: "Відділення №2",
        },
      });
      const pickupOrderId = await order({
        status: "CONFIRMED",
        paymentMethod: "ON_DELIVERY",
        deliveryMethod: "PICKUP",
        shippingAddress: {
          ...recipient,
          address1: "вул. Тестова, 1",
          deliveryMethod: "PICKUP",
          pickupPointName: `E2E точка ${run}`,
          pickupPointAddress: "вул. Тестова, 1",
        },
      });
      return { run, customerEmail, npOrderId, onlineOrderId, pickupOrderId };
    });
  },

  async teardown(state) {
    const ids = [state.npOrderId, state.onlineOrderId, state.pickupOrderId];
    await withPrisma(async (prisma) => {
      // Journal → orders → customer: each one Restricts the next. Items and
      // the status history cascade with the order.
      await clearMoneyEntries(prisma, ids);
      await prisma.order.deleteMany({ where: { id: { in: ids } } });
      await prisma.user.deleteMany({ where: { email: state.customerEmail } });
    });
  },

  steps: {
    "orders.confirm": {
      async arrange({ page, state }) {
        // As a person would: the «Нові» tab, then the order's number.
        await page.goto("/orders");
        await page.getByRole("tab", { name: o.tabNew, exact: true }).click();
        await expect(page).toHaveURL(/[?&]status=PENDING\b/);
        await page
          .getByRole("link", { name: number(state.npOrderId), exact: true })
          .click();
        await expect(page).toHaveURL(new RegExp(`/orders/${state.npOrderId}`));
      },
      async act({ page, state, target }) {
        await moveStatus(page, state.npOrderId, () => target.click());
        await expectStatus(state.npOrderId, "CONFIRMED");
        await expect(
          page.getByRole("button", { name: s.nextShip, exact: true }),
        ).toBeVisible();

        // Not a debt yet: «До сплати», and the cash-on-delivery line.
        const block = region(page, m.heading);
        await expect(
          block.getByRole("group", { name: m.summaryAria }),
        ).toContainText(textPattern(m.toPay(formatKop(UNIT_KOP))));
        await expect(block.getByTestId("money-due")).toContainText(
          textPattern(m.dueNovaPoshta(formatKop(UNIT_KOP))),
        );

        // «Змінити статус» lists what the server allows right now.
        await page
          .getByRole("button", { name: o.updateStatus, exact: true })
          .click();
        await expect(
          page.getByRole("group", { name: s.menuAllowed, exact: true }),
        ).toBeVisible();
        await page.keyboard.press("Escape");

        // Without `orders:write` the sheet names the right this step needs.
        await expectRightSentence(page, state.npOrderId, "orders.confirm");
      },
    },

    "orders.waybill": {
      async arrange({ page, state }) {
        await ensureAt(page, `/orders/${state.npOrderId}`);
        await region(page, o.deliveryHeading)
          .getByLabel(o.trackingNumber, { exact: true })
          .fill(`20${Date.now().toString().slice(-12)}`);
      },
      async act({ page, state, target }) {
        const field = region(page, o.deliveryHeading).getByLabel(
          o.trackingNumber,
          { exact: true },
        );
        const typed = await field.inputValue();
        const written = page.waitForResponse(
          (res) =>
            res.request().method() === "PATCH" &&
            new URL(res.url()).pathname.endsWith(
              `/admin/orders/${state.npOrderId}`,
            ),
        );
        // The save moves the lock token the status picker holds.
        const reread = refetched(page, state.npOrderId, ["transitions"]);
        await target.click();
        const response = await written;
        expect(response.ok(), await response.text()).toBe(true);
        await reread;
        await expect(page.getByText(o.detailsSaved).first()).toBeVisible();

        const row = await orderRow(state.npOrderId);
        expect(row.trackingNumber).toBe(typed);
        expect(row.status).toBe("CONFIRMED");
      },
    },

    "orders.ship": {
      async arrange({ page, state }) {
        await ensureAt(page, `/orders/${state.npOrderId}`);
      },
      async act({ page, state, target }) {
        // Cash on delivery: no question asked.
        await moveStatus(page, state.npOrderId, () => target.click());
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expectStatus(state.npOrderId, "SHIPPED");

        // An online order whose payment has not come in: the question.
        await page.goto(`/orders/${state.onlineOrderId}`);
        const ship = page.getByRole("button", {
          name: s.nextShip,
          exact: true,
        });
        const dialog = page.getByRole("dialog", { name: s.unpaidShipTitle });
        await ship.click();
        await dialog
          .getByRole("button", { name: s.unpaidShipCancel, exact: true })
          .click();
        await expect(dialog).toBeHidden();
        expect((await orderRow(state.onlineOrderId)).status).toBe("CONFIRMED");

        await moveStatus(page, state.onlineOrderId, async () => {
          await ship.click();
          await dialog
            .getByRole("button", { name: s.unpaidShipConfirm, exact: true })
            .click();
        });
        await expect(dialog).toBeHidden();
        await expectStatus(state.onlineOrderId, "SHIPPED");
        await expect(
          page.getByText(s.unpaidShipHistoryNote).first(),
        ).toBeVisible();
      },
    },

    "orders.deliver": {
      async arrange({ page, state }) {
        await ensureAt(page, `/orders/${state.npOrderId}`);
      },
      async act({ page, state, target }) {
        await moveStatus(page, state.npOrderId, () => target.click());
        await expectStatus(state.npOrderId, "DELIVERED");
        await expect(
          region(page, m.heading).getByRole("group", { name: m.summaryAria }),
        ).toContainText(textPattern(m.debt(formatKop(UNIT_KOP))));
        await expect(
          page.getByText(textPattern(o.markDebt(formatKop(UNIT_KOP)))).first(),
        ).toBeVisible();
      },
    },

    "orders.debt": {
      async arrange({ page }) {
        await page.goto("/orders");
        await page
          .getByRole("button", {
            name: new RegExp(
              `^${textPattern(dict.common.registry.filters).source}`,
            ),
          })
          .click();
        await expect(page.getByRole("dialog")).toBeVisible();
      },
      async act({ page, state, target }) {
        await target.click();
        await expect(target).toBeChecked();
        await page
          .getByRole("dialog")
          .getByRole("button", {
            name: new RegExp(`^${textPattern(o.filtersApplyCount("")).source}`),
          })
          .click();
        await expect(page).toHaveURL(/[?&]hasDebt=true\b/);
        // Found there — and opened from there, as the next step does.
        const link = page.getByRole("link", {
          name: number(state.npOrderId),
          exact: true,
        });
        await expect(link).toBeVisible();
        await link.click();
        await expect(page).toHaveURL(new RegExp(`/orders/${state.npOrderId}`));
      },
    },

    "orders.receipt": {
      async arrange({ page, state }) {
        await ensureAt(page, `/orders/${state.npOrderId}`);
      },
      async act({ page, state, target }) {
        const npKind = m.receiptKinds.COD_NOVA_POSHTA;
        await recordReceipt(page, state.npOrderId, npKind, target);

        const block = region(page, m.heading);
        await expect(
          block.getByText(dict.orderStatus.paymentLabels.PAID, {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          block.getByRole("group", { name: m.summaryAria }),
        ).not.toContainText(o.debtChip);
        expect((await orderRow(state.npOrderId)).paymentStatus).toBe("PAID");

        // Gone from the «Борг» filter.
        const listed = page.waitForResponse(
          (res) =>
            res.request().method() === "GET" &&
            new URL(res.url()).pathname.endsWith("/admin/orders") &&
            new URL(res.url()).searchParams.get("hasDebt") === "true",
        );
        await page.goto("/orders?hasDebt=true");
        expect((await listed).ok()).toBe(true);
        await expect(
          page.getByRole("link", {
            name: number(state.npOrderId),
            exact: true,
          }),
        ).toHaveCount(0);
      },
    },

    "orders.pickup": {
      async arrange({ page, state }) {
        await page.goto(`/orders/${state.pickupOrderId}`);
      },
      async act({ page, state, target }) {
        const orderId = state.pickupOrderId;
        // No waybill on a pickup.
        await expect(
          region(page, o.deliveryHeading).getByLabel(o.trackingNumber),
        ).toHaveCount(0);

        await moveStatus(page, orderId, () => target.click());
        await expectStatus(orderId, "SHIPPED");

        const block = region(page, m.heading);
        await expect(block.getByTestId("money-due")).toContainText(
          textPattern(m.duePickup(formatKop(UNIT_KOP))),
        );
        await recordReceipt(
          page,
          orderId,
          m.receiptKinds.PAID_AT_POINT,
          block.getByRole("button", { name: m.receiptAction, exact: true }),
        );
        await expect(
          block.getByText(dict.orderStatus.paymentLabels.PAID, {
            exact: true,
          }),
        ).toBeVisible();

        await moveStatus(page, orderId, () =>
          page
            .getByRole("button", { name: s.nextDeliver, exact: true })
            .click(),
        );
        await expect
          .poll(async () => {
            const row = await orderRow(orderId);
            return `${row.status}/${row.paymentStatus}`;
          })
          .toBe("DELIVERED/PAID");
      },
    },
  },
};
