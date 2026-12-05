import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { dict } from "../../apps/store-admin/src/shared/config";
import {
  formatKop,
  kopToInput,
} from "../../apps/store-admin/src/shared/lib/money-kop";
import {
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
 * Сц5 «Повернення з виплатою, заміна й ремонт» in a browser
 * (`apps/store-admin/src/features/return-decide/scenario.ts`).
 *
 * Arrange, as in admin-returns-r1 / admin-order-money: a throwaway customer
 * and a paid, DELIVERED order of ONE line × 2 units of the in-stock e2e
 * product — so the main return (1 unit) is partial and the order's payment
 * ends «Частково повернуто», and the second unit is left for the
 * «Заміна» / «Ремонт» branch, whose request is written straight to the DB
 * (filing one from the card is step 1's job, proven once).
 *
 * Restocking puts units back on `test-product`; the seed resets its stock to
 * 100 on every run.
 */

/** 499 ₴ a unit, 998 ₴ the order. */
const UNIT_KOP = 49_900;

export interface ReturnsState {
  run: string;
  customerEmail: string;
  orderId: string;
  orderItemId: string;
  productName: string;
  /** Filed in step `returns.create`. */
  returnId: string | null;
  /** Written in step `returns.replace` for the branches. */
  branchReturnId: string | null;
}

const r = dict.returns;
const m = dict.orderMoney;
const money = dict.returnMoney;

function number(id: string): string {
  return `#${id.slice(0, 8).toUpperCase()}`;
}

function need(id: string | null, what: string): string {
  expect(id, `${what} — an earlier step did not record it`).toBeTruthy();
  return id!;
}

/** The return's own status badge in its page header. */
function returnStatus(page: Page, returnId: string): Locator {
  return page
    .getByRole("main")
    .locator("header")
    .filter({ has: page.getByRole("heading", { name: number(returnId) }) })
    .locator('[data-slot="badge"]');
}

function region(page: Page, name: string): Locator {
  return page.getByRole("region", { name, exact: true });
}

/** Resolves once `POST …<suffix>` answered, failing on a refusal. */
async function expectPost(page: Page, suffix: RegExp): Promise<void> {
  const response = await page.waitForResponse(
    (res) => res.request().method() !== "GET" && suffix.test(res.url()),
  );
  expect(response.ok(), await response.text()).toBe(true);
}

/** Choose a decision in «Рішення» and save it, a reason when one is given. */
async function decide(
  page: Page,
  decision: string,
  reason?: string,
): Promise<void> {
  const card = region(page, r.decisionHeading);
  const reopen = card.getByRole("button", { name: r.decideOpen, exact: true });
  // The form is open while nothing is decided, folded behind «Змінити
  // рішення…» once something is — wait for either before choosing.
  await expect(card.getByRole("radio").first().or(reopen)).toBeVisible();
  if (await reopen.isVisible()) await reopen.click();
  await card.getByRole("radio", { name: decision, exact: true }).click();
  if (reason) await card.getByLabel(r.decideReason).fill(reason);
  const saved = expectPost(page, /\/decision$/);
  await card.getByRole("button", { name: r.decideSubmit, exact: true }).click();
  await saved;
}

export const RETURNS_E2E: ScenarioE2E<ReturnsState> = {
  async setup() {
    const run = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const customerEmail = `e2e-scenario-returns-${run}@test.com`;
    const orderId = randomUUID();
    return withPrisma(async (prisma) => {
      const product = await prisma.product.findUniqueOrThrow({
        where: { slug: E2E_PRODUCT_SLUG },
        select: { id: true, name: true },
      });
      const customer = await prisma.user.create({
        data: {
          email: customerEmail,
          firstName: "Scenario",
          lastName: "Returns",
          isActive: true,
        },
      });
      const deliveredAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      const total = ((2 * UNIT_KOP) / 100).toFixed(2);
      const order = await prisma.order.create({
        data: {
          id: orderId,
          userId: customer.id,
          status: "DELIVERED",
          // R2: paid = a journal entry, the columns derived from it.
          ...moneyColumns({
            total,
            status: "DELIVERED",
            paidKop: 2 * UNIT_KOP,
          }),
          paymentMethod: "ON_DELIVERY",
          paidAt: deliveredAt,
          subtotal: total,
          total,
          createdAt: deliveredAt,
          items: {
            create: [
              {
                productId: product.id,
                quantity: 2,
                price: (UNIT_KOP / 100).toFixed(2),
              },
            ],
          },
          moneyEntries: {
            create: [
              {
                direction: "IN",
                kind: "COD_NOVA_POSHTA",
                amountKop: 2 * UNIT_KOP,
                occurredAt: deliveredAt,
              },
            ],
          },
        },
        select: { items: { select: { id: true } } },
      });
      return {
        run,
        customerEmail,
        orderId,
        orderItemId: order.items[0]!.id,
        productName: product.name,
        returnId: null,
        branchReturnId: null,
      };
    });
  },

  async teardown(state) {
    await withPrisma(async (prisma) => {
      // Journal → returns → order → customer: each one Restricts the next.
      // Return items, decisions and repair steps cascade with the return.
      await clearMoneyEntries(prisma, [state.orderId]);
      await prisma.return.deleteMany({ where: { orderId: state.orderId } });
      await prisma.order.deleteMany({ where: { id: state.orderId } });
      await prisma.user.deleteMany({ where: { email: state.customerEmail } });
    });
  },

  steps: {
    "returns.create": {
      async arrange({ page, state }) {
        await page.goto(`/orders/${state.orderId}`);
      },
      async act({ page, state, target }) {
        await target.click();
        const dialog = page.getByRole("dialog");
        await dialog
          .getByRole("button", {
            name: r.createIncrease(state.productName),
            exact: true,
          })
          .click();
        await dialog
          .getByRole("button", { name: r.createSubmit, exact: true })
          .click();
        await expect(dialog.getByText(r.createDone)).toBeVisible();

        const href = await dialog
          .getByRole("link", {
            name: new RegExp(`^${textPattern(r.createOpenReturn("")).source}`),
          })
          .getAttribute("href");
        const returnId = href?.match(/\/returns\/([0-9a-f-]{36})$/)?.[1];
        expect(returnId, `unexpected return link: ${href}`).toBeTruthy();
        state.returnId = returnId!;

        // The footer «Закрити», not the corner ✕ of the same name.
        await dialog
          .getByRole("button", { name: r.createClose })
          .and(dialog.locator('[data-slot="button"]'))
          .click();
        await expect(dialog).toBeHidden();

        // In the card's «Повернення» block; the order's status did not move.
        const block = page.locator("section").filter({
          has: page.getByRole("heading", {
            name: dict.orders.returnsForOrder,
            exact: true,
          }),
        });
        await expect(
          block.getByRole("link", { name: number(returnId!) }),
        ).toBeVisible();
        const order = await withPrisma((prisma) =>
          prisma.order.findUniqueOrThrow({
            where: { id: state.orderId },
            select: { status: true },
          }),
        );
        expect(order.status).toBe("DELIVERED");
      },
    },

    "returns.decide": {
      async arrange({ page, state }) {
        await page.goto(`/returns/${need(state.returnId, "returnId")}`);
      },
      async act({ page, state }) {
        const returnId = need(state.returnId, "returnId");
        await decide(page, r.decisionREFUND);
        await expect(returnStatus(page, returnId)).toHaveText(r.statusAPPROVED);
        const card = region(page, money.heading);
        await expect(card.getByText(money.awaitingGoods)).toBeVisible();
        await expect(
          card.getByRole("button", {
            name: m.payoutForReturnAction,
            exact: true,
          }),
        ).toHaveCount(0);

        // The order already owes the customer — before the goods are back.
        await page.goto(`/orders/${state.orderId}`);
        await expect(region(page, m.heading)).toContainText(
          textPattern(m.owedToCustomer(formatKop(UNIT_KOP))),
        );
      },
    },

    "returns.receive": {
      async arrange({ page, state }) {
        await ensureAt(page, `/returns/${need(state.returnId, "returnId")}`);
      },
      async act({ page, state, target }) {
        const returnId = need(state.returnId, "returnId");
        // Ticked by default: most parcels come back sellable.
        await expect(
          page.getByRole("checkbox", { name: r.restockUnits(1), exact: true }),
        ).toBeChecked();
        await target.click();
        await expect(returnStatus(page, returnId)).toHaveText(r.statusRECEIVED);

        const card = region(page, money.heading);
        await expect(card.getByText(money.awaitingGoods)).toHaveCount(0);
        await expect(card.getByTestId("return-money-due")).toContainText(
          textPattern(money.owedToCustomer(formatKop(UNIT_KOP))),
        );
        await expect(
          card.getByRole("button", {
            name: m.payoutForReturnAction,
            exact: true,
          }),
        ).toBeVisible();

        const rma = await withPrisma((prisma) =>
          prisma.return.findUniqueOrThrow({
            where: { id: returnId },
            select: { status: true, restockedAt: true },
          }),
        );
        expect(rma.status).toBe("RECEIVED");
        expect(rma.restockedAt).not.toBeNull();
      },
    },

    "returns.payout": {
      async arrange({ page, state }) {
        await ensureAt(page, `/returns/${need(state.returnId, "returnId")}`);
      },
      async act({ page, state, target }) {
        const returnId = need(state.returnId, "returnId");
        await target.click();
        const dialog = page.getByRole("dialog", {
          name: m.payoutForReturnTitle,
        });
        await expect(dialog.getByLabel(m.amountLabel)).toHaveValue(
          kopToInput(UNIT_KOP),
        );
        const paid = expectPost(page, /\/money\/out$/);
        await dialog
          .getByRole("button", {
            name: exactName(m.payoutForReturnSubmit(formatKop(UNIT_KOP))),
          })
          .click();
        await paid;
        await expect(dialog).toBeHidden();
        await expect(page.getByText(m.payoutToast).first()).toBeVisible();
        await expect(returnStatus(page, returnId)).toHaveText(r.statusREFUNDED);

        // One unit of two went back: the order's payment is partly refunded.
        const order = await withPrisma((prisma) =>
          prisma.order.findUniqueOrThrow({
            where: { id: state.orderId },
            select: { paymentStatus: true },
          }),
        );
        expect(order.paymentStatus).toBe("PARTIALLY_REFUNDED");
        await page.goto(`/orders/${state.orderId}`);
        await expect(
          page
            .getByRole("main")
            .getByText(dict.orderStatus.paymentLabels.PARTIALLY_REFUNDED, {
              exact: true,
            })
            .filter({ visible: true })
            .first(),
        ).toBeVisible();
      },
    },

    "returns.reverse": {
      async arrange({ page, state }) {
        await ensureAt(page, `/returns/${need(state.returnId, "returnId")}`);
      },
      async act({ page, state, target }) {
        const returnId = need(state.returnId, "returnId");
        await target.click();
        const dialog = page.getByRole("dialog", { name: m.reverseTitle });
        await dialog
          .getByLabel(m.reasonLabel)
          .fill(`Помилкова виплата (${state.run})`);
        const reversed = expectPost(page, /\/entries\/[^/]+\/reversal$/);
        await dialog
          .getByRole("button", { name: m.reverseSubmit, exact: true })
          .click();
        await reversed;
        await expect(page.getByText(m.reverseToast).first()).toBeVisible();

        const card = region(page, money.heading);
        await expect(
          card
            .getByTestId("return-payout")
            .getByText(money.reversedChip, { exact: true }),
        ).toBeVisible();
        await expect(returnStatus(page, returnId)).toHaveText(r.statusRECEIVED);
        await expect(card.getByTestId("return-money-due")).toBeVisible();
      },
    },

    "returns.replace": {
      async arrange({ page, state }) {
        // The second unit, filed as the customer would from the storefront.
        const branch = await withPrisma((prisma) =>
          prisma.return.create({
            data: {
              orderId: state.orderId,
              reason: `Не той колір (${state.run})`,
              items: {
                create: [{ orderItemId: state.orderItemId, quantity: 1 }],
              },
            },
            select: { id: true },
          }),
        );
        state.branchReturnId = branch.id;
        await page.goto(`/returns/${branch.id}`);
      },
      async act({ page, state }) {
        const returnId = need(state.branchReturnId, "branchReturnId");
        await decide(page, r.decisionREPLACEMENT);
        await expect(returnStatus(page, returnId)).toHaveText(r.statusAPPROVED);
        // TASK-2049: a replacement carries its credit, labelled as an offset.
        await expect(
          region(page, money.heading).getByText(money.replacementCreditLabel),
        ).toBeVisible();

        await page
          .getByRole("button", { name: r.markReceived, exact: true })
          .click();
        await expect(returnStatus(page, returnId)).toHaveText(r.statusRECEIVED);
        await expect(
          page.getByText(r.nextReceivedReplacement(false)),
        ).toBeVisible();
        await expect(
          region(page, r.replacementHeading).getByRole("link", {
            name: r.replacementCreate,
          }),
        ).toBeVisible();
      },
    },

    "returns.repair": {
      async arrange({ page, state }) {
        const returnId = need(state.branchReturnId, "branchReturnId");
        await ensureAt(page, `/returns/${returnId}`);
        // A change of decision needs a reason the customer reads.
        await decide(
          page,
          r.decisionREPAIR,
          `Заміни немає — ремонтуємо (${state.run})`,
        );
      },
      async act({ page, target }) {
        await target.click();
        await expect(
          page.getByText(r.repairSuccess(r.repairStepACCEPTED)).first(),
        ).toBeVisible();
        // Strictly in order: the next step is offered only now.
        await expect(
          region(page, r.repairHeading).getByRole("button", {
            name: r.repairSubmit(r.repairStepSENT_TO_SERVICE),
            exact: true,
          }),
        ).toBeVisible();
      },
    },
  },
};
