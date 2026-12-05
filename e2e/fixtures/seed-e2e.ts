import * as path from "node:path";
import { config as loadEnv } from "dotenv";
import {
  PrismaClient,
  type OrderStatus,
  type PaymentStatus,
} from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import * as argon2 from "argon2";

// Playwright's globalSetup runs from the repo root, where DATABASE_URL is not
// set — load the API workspace's .env so PrismaClient can connect (the same DB
// the webServer-booted API uses).
loadEnv({ path: path.resolve(__dirname, "../../apps/store-api/.env") });

/**
 * E2E seed (Playwright `globalSetup`). Inserts a deterministic fixture set the
 * specs rely on, namespaced with an `e2e` prefix to avoid colliding with manual
 * dev data. Idempotent: upserts so repeated runs don't duplicate rows.
 *
 * Fixture contract (keep in sync with the specs):
 *   - product slug:   `test-product` (+ sold-out `test-product-sold-out`)
 *   - user login:     `e2e@test.com` / `E2ePassword1!`
 *   - admin login:    `e2e-admin@test.com` / `E2eAdminPassword1!`
 *   - read-only mgr:  `e2e-manager-ro@test.com` / `E2eManagerRo1!` — MANAGER
 *                     holding ONLY `orders:read` (TASK-715)
 *   - analytics mgr: `e2e-manager-analytics@test.com` / `E2eManagerAnalytics1!`
 *                     — MANAGER holding ONLY `analytics:read` (TASK-692)
 *   - orders:        one PROCESSING + one PENDING (ids below)
 *   - paid order:    one ONLINE + CONFIRMED + PAID order with a SUCCEEDED LiqPay
 *                    attempt of 1299.00 (TASK-371, the payment card) and the
 *                    matching LIQPAY_PAYMENT entry in the money journal (R2)
 *
 * R2 (TASK-2047): an order's payment status and «Борг» / «Винні покупцю» are
 * derived from the money journal (`order_money_entries`) into denormalised
 * columns. A row written straight to `orders` with `paymentStatus: "PAID"` and
 * no journal entry reads as unpaid — so every seeded order gets its journal
 * reset and its columns derived by {@link moneyColumns}.
 */
export const E2E_PRODUCT_SLUG = "test-product";
/** Category both catalogue fixtures are filed in (TASK-830). */
export const E2E_CATEGORY_SLUG = "e2e-category";
/** Same category as `test-product`, stock 0 (TASK-830). */
export const E2E_SOLD_OUT_PRODUCT_SLUG = "test-product-sold-out";
export const E2E_SOLD_OUT_PRODUCT_NAME = "E2E Sold Out Product";
export const E2E_USER_EMAIL = "e2e@test.com";
export const E2E_USER_PASSWORD = "E2ePassword1!";

/** Staff account for the admin-panel specs — role ADMIN, i.e. the shop owner. */
export const E2E_ADMIN_EMAIL = "e2e-admin@test.com";
export const E2E_ADMIN_PASSWORD = "E2eAdminPassword1!";

/**
 * A MANAGER who may READ orders and nothing else (TASK-715).
 *
 * The admin above holds every permission, so it cannot show what a narrower
 * session is spared. This one exists for the specs asserting that a control is
 * ABSENT without its right — the order card of someone who may look but not
 * change. Its grant set is reset to exactly `orders:read` on every run, so a
 * row added by hand on the test DB cannot quietly widen it.
 */
export const E2E_MANAGER_RO_EMAIL = "e2e-manager-ro@test.com";
export const E2E_MANAGER_RO_PASSWORD = "E2eManagerRo1!";
const E2E_MANAGER_RO_PERMISSIONS = ["orders:read"];

/**
 * A MANAGER who may read the reports and nothing else (TASK-692) — above all
 * NOT `analytics:revenue`. The /analytics spec uses it to show the money is
 * absent end to end: no «Продажі» card, no request for it, no `revenue` key in
 * the API's answer. Its grant set is reset to exactly `analytics:read` on
 * every run, like the reader's above.
 */
export const E2E_MANAGER_ANALYTICS_EMAIL = "e2e-manager-analytics@test.com";
export const E2E_MANAGER_ANALYTICS_PASSWORD = "E2eManagerAnalytics1!";
const E2E_MANAGER_ANALYTICS_PERMISSIONS = ["analytics:read"];

/**
 * Order fixtures for the admin order-filter specs (TASK-405).
 *
 * Real v4 UUIDs — version nibble `4`, variant `8` — because the API validates
 * `@IsUUID(4)` on the order id path params these rows are reachable through, and
 * the demo-run triage found non-v4 ids sitting in a seed for exactly that reason.
 *
 * The admin table prints the human number (TASK-2051) — `#900040501` — and
 * that is how a spec tells one row from the other on screen. The numbers are
 * FIXED and nine digits long: the sequence behind `Order.number` starts at
 * 10001 and will not reach them, so they can never collide with an order the
 * suite creates.
 */
export const E2E_ORDER_PROCESSING_ID = "e2e40501-0000-4000-8000-000000000001";
export const E2E_ORDER_PENDING_ID = "e2e40502-0000-4000-8000-000000000002";
export const E2E_ORDER_PROCESSING_NUMBER = 900040501;
export const E2E_ORDER_PENDING_NUMBER = 900040502;

/**
 * A human order number for an order a spec creates itself: random, nine digits,
 * far above the sequence — the counterpart of `randomUUID()` for the id.
 */
export function randomOrderNumber(): number {
  return 800_000_000 + Math.floor(Math.random() * 99_999_999);
}
const E2E_ORDER_PROCESSING_ITEM_ID = "e2e40511-0000-4000-8000-000000000011";
const E2E_ORDER_PENDING_ITEM_ID = "e2e40512-0000-4000-8000-000000000012";

/**
 * An ONLINE order paid by card, with one SUCCEEDED LiqPay attempt (TASK-371) —
 * the minimum the payment card needs to offer «Повернути кошти». CONFIRMED, so
 * it never shows up in the PENDING/PROCESSING filter specs above. The refund
 * spec intercepts the POST in the browser, so this row is never refunded for
 * real and stays SUCCEEDED run after run; the upsert resets it anyway.
 */
export const E2E_ORDER_ONLINE_PAID_ID = "e2e37101-0000-4000-8000-000000000371";
const E2E_ORDER_ONLINE_PAID_ITEM_ID = "e2e37111-0000-4000-8000-000000000371";
export const E2E_PAYMENT_SUCCEEDED_ID = "e2e37121-0000-4000-8000-000000000371";
/** What the seeded attempt charged — the refund dialog's ceiling. */
export const E2E_PAYMENT_SUCCEEDED_AMOUNT = "1299.00";

/** "1299.00" → 129900, split as a string: never `1299 * 100` on a float. */
export function toKop(amount: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount);
  if (!match) throw new RangeError(`Not a money amount: "${amount}"`);
  const [, whole, fraction = ""] = match;
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

/**
 * The money columns `OrderMoneyRepository.recompute` keeps on an order, for a
 * fixture written straight to the DB — integer kopecks, mirroring
 * `derivePaymentStatus` / `deriveBalance` in
 * `apps/store-api/src/order/order-money.ts` for the subset fixtures use: no
 * return credit, no failed attempt, no legacy label, never a REFUNDED order.
 *
 * Mirrored, not imported: Playwright transpiles an imported store-api file with
 * the API's own tsconfig, whose `extends` does not resolve from the repo root.
 * Specs that make their own orders use it too.
 */
export function moneyColumns(input: {
  total: string;
  status: Exclude<OrderStatus, "REFUNDED">;
  paidKop?: number;
  refundedKop?: number;
}): {
  paidKop: number;
  refundedKop: number;
  returnCreditKop: number;
  balanceKop: number;
  paymentStatus: PaymentStatus;
} {
  const totalKop = toKop(input.total);
  const paidKop = input.paidKop ?? 0;
  const refundedKop = input.refundedKop ?? 0;
  // A cancelled order is not a debt: what is due on it is 0, money kept is owed back.
  const dueKop = input.status === "CANCELLED" ? 0 : totalKop;
  const paymentStatus: PaymentStatus =
    paidKop <= 0
      ? "PENDING"
      : refundedKop <= 0
        ? paidKop < totalKop
          ? "PARTIALLY_PAID"
          : "PAID"
        : refundedKop >= paidKop
          ? "REFUNDED"
          : "PARTIALLY_REFUNDED";
  return {
    paidKop,
    refundedKop,
    returnCreditKop: 0,
    balanceKop: dueKop - paidKop + refundedKop,
    paymentStatus,
  };
}

/**
 * Remove orders' journals. Reversals first: `reversal_of_id` is Restrict, so the
 * row a reversal points at cannot go before it.
 */
export async function clearMoneyEntries(
  prisma: PrismaClient,
  orderIds: string[],
): Promise<void> {
  await prisma.orderMoneyEntry.deleteMany({
    where: { orderId: { in: orderIds }, reversalOfId: { not: null } },
  });
  await prisma.orderMoneyEntry.deleteMany({
    where: { orderId: { in: orderIds } },
  });
}

export default async function globalSetup(): Promise<void> {
  // The generated client uses the pg driver adapter (see prisma/seed.ts) — a
  // bare `new PrismaClient()` throws instead of reading DATABASE_URL itself.
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    const category = await prisma.category.upsert({
      where: { slug: E2E_CATEGORY_SLUG },
      update: {},
      create: { name: "E2E Category", slug: E2E_CATEGORY_SLUG },
    });

    // Stock lives on the Product row itself (no variant model — sibling
    // positions in a ProductGroup are separate Products). Keep it in stock so
    // add-to-cart always succeeds.
    const product = await prisma.product.upsert({
      where: { slug: E2E_PRODUCT_SLUG },
      update: { isActive: true, deletedAt: null, stock: 100 },
      create: {
        name: "E2E Test Product",
        slug: E2E_PRODUCT_SLUG,
        description: "Deterministic product for Playwright E2E.",
        price: "499.00",
        sku: "E2E-SKU-1",
        stock: 100,
        categoryId: category.id,
        isActive: true,
      },
    });

    // A sold-out sibling in the same category (TASK-830): the one row that lets
    // a spec prove «Тільки в наявності» actually removes something. Stock is
    // forced back to 0 on every run so a manual restock cannot turn it green.
    await prisma.product.upsert({
      where: { slug: E2E_SOLD_OUT_PRODUCT_SLUG },
      update: {
        isActive: true,
        deletedAt: null,
        stock: 0,
        categoryId: category.id,
      },
      create: {
        name: E2E_SOLD_OUT_PRODUCT_NAME,
        slug: E2E_SOLD_OUT_PRODUCT_SLUG,
        description: "Deterministic sold-out product for Playwright E2E.",
        price: "399.00",
        sku: "E2E-SKU-SOLD-OUT",
        stock: 0,
        categoryId: category.id,
        isActive: true,
      },
    });

    const passwordHash = await argon2.hash(E2E_USER_PASSWORD);
    const user = await prisma.user.upsert({
      where: { email: E2E_USER_EMAIL },
      update: { passwordHash, isActive: true, deletedAt: null },
      create: {
        email: E2E_USER_EMAIL,
        passwordHash,
        firstName: "E2E",
        lastName: "User",
        isActive: true,
      },
    });

    // Staff account for the admin projects. ADMIN, not MANAGER: the owner role
    // needs no permission rows, so the fixture stays independent of whatever the
    // RBAC matrix currently grants a manager.
    const adminPasswordHash = await argon2.hash(E2E_ADMIN_PASSWORD);
    await prisma.user.upsert({
      where: { email: E2E_ADMIN_EMAIL },
      update: {
        passwordHash: adminPasswordHash,
        role: "ADMIN",
        isActive: true,
        deletedAt: null,
      },
      create: {
        email: E2E_ADMIN_EMAIL,
        passwordHash: adminPasswordHash,
        firstName: "E2E",
        lastName: "Admin",
        role: "ADMIN",
        isActive: true,
        emailVerifiedAt: new Date(),
      },
    });

    // TASK-715: a MANAGER's rights are exactly its `user_permissions` rows
    // (plan 181 — no role matrix any more), so the grant set is replaced, not
    // merged: every other row is removed before the rights are written.
    // TASK-692: the same for every seeded manager, hence the helper.
    const seedManager = async (
      email: string,
      password: string,
      lastName: string,
      permissions: readonly string[],
    ) => {
      const managerPasswordHash = await argon2.hash(password);
      const manager = await prisma.user.upsert({
        where: { email },
        update: {
          passwordHash: managerPasswordHash,
          role: "MANAGER",
          isActive: true,
          deletedAt: null,
        },
        create: {
          email,
          passwordHash: managerPasswordHash,
          firstName: "E2E",
          lastName,
          role: "MANAGER",
          isActive: true,
          emailVerifiedAt: new Date(),
        },
      });
      await prisma.userPermission.deleteMany({
        where: {
          userId: manager.id,
          permission: { notIn: [...permissions] },
        },
      });
      for (const permission of permissions) {
        await prisma.userPermission.upsert({
          where: { userId_permission: { userId: manager.id, permission } },
          update: {},
          create: { userId: manager.id, permission },
        });
      }
    };

    await seedManager(
      E2E_MANAGER_RO_EMAIL,
      E2E_MANAGER_RO_PASSWORD,
      "Reader",
      E2E_MANAGER_RO_PERMISSIONS,
    );
    await seedManager(
      E2E_MANAGER_ANALYTICS_EMAIL,
      E2E_MANAGER_ANALYTICS_PASSWORD,
      "Analyst",
      E2E_MANAGER_ANALYTICS_PERMISSIONS,
    );

    // Two orders that differ only in status — the minimum needed to prove a
    // status filter actually filters. `createdAt` is stamped on every run (the
    // list sorts by it, desc, and pages at 20) so these two rows are always on
    // page one no matter how much other data the test DB has accumulated.
    const orderFixtures = [
      {
        id: E2E_ORDER_PROCESSING_ID,
        number: E2E_ORDER_PROCESSING_NUMBER,
        itemId: E2E_ORDER_PROCESSING_ITEM_ID,
        status: "PROCESSING" as const,
      },
      {
        id: E2E_ORDER_PENDING_ID,
        number: E2E_ORDER_PENDING_NUMBER,
        itemId: E2E_ORDER_PENDING_ITEM_ID,
        status: "PENDING" as const,
      },
    ];

    await clearMoneyEntries(
      prisma,
      orderFixtures.map((fixture) => fixture.id),
    );
    for (const fixture of orderFixtures) {
      const now = new Date();
      // Nothing paid yet: «До сплати» is the whole total.
      const money = moneyColumns({ total: "499.00", status: fixture.status });
      await prisma.order.upsert({
        where: { id: fixture.id },
        update: {
          number: fixture.number,
          status: fixture.status,
          ...money,
          deletedAt: null,
          createdAt: now,
        },
        create: {
          id: fixture.id,
          number: fixture.number,
          userId: user.id,
          status: fixture.status,
          ...money,
          paymentMethod: "ON_DELIVERY",
          subtotal: "499.00",
          total: "499.00",
          createdAt: now,
          items: {
            create: [
              {
                id: fixture.itemId,
                productId: product.id,
                quantity: 1,
                price: "499.00",
              },
            ],
          },
        },
      });
    }

    // TASK-371: the paid ONLINE order and its successful attempt. Both upserts
    // put the rows back to exactly this state, so a hand-made change on the test
    // DB (or a refund callback that somehow landed) cannot leak into the next run.
    const paidAt = new Date(Date.now() - 60 * 60 * 1000);
    // R2: the payment is a LIQPAY_PAYMENT entry of the attempt's amount; the
    // columns follow from it (PAID, nothing owed either way).
    const paidKop = toKop(E2E_PAYMENT_SUCCEEDED_AMOUNT);
    const paidMoney = moneyColumns({
      total: E2E_PAYMENT_SUCCEEDED_AMOUNT,
      status: "CONFIRMED",
      paidKop,
    });
    await clearMoneyEntries(prisma, [E2E_ORDER_ONLINE_PAID_ID]);
    await prisma.order.upsert({
      where: { id: E2E_ORDER_ONLINE_PAID_ID },
      update: {
        status: "CONFIRMED",
        ...paidMoney,
        paymentMethod: "ONLINE",
        paidAt,
        deletedAt: null,
      },
      create: {
        id: E2E_ORDER_ONLINE_PAID_ID,
        userId: user.id,
        status: "CONFIRMED",
        ...paidMoney,
        paymentMethod: "ONLINE",
        paidAt,
        subtotal: E2E_PAYMENT_SUCCEEDED_AMOUNT,
        total: E2E_PAYMENT_SUCCEEDED_AMOUNT,
        createdAt: paidAt,
        items: {
          create: [
            {
              id: E2E_ORDER_ONLINE_PAID_ITEM_ID,
              productId: product.id,
              quantity: 1,
              price: E2E_PAYMENT_SUCCEEDED_AMOUNT,
            },
          ],
        },
      },
    });
    await prisma.payment.upsert({
      where: { id: E2E_PAYMENT_SUCCEEDED_ID },
      update: {
        status: "SUCCEEDED",
        amount: E2E_PAYMENT_SUCCEEDED_AMOUNT,
        settledAt: paidAt,
      },
      create: {
        id: E2E_PAYMENT_SUCCEEDED_ID,
        orderId: E2E_ORDER_ONLINE_PAID_ID,
        provider: "liqpay",
        providerPaymentId: "e2e-liqpay-371",
        amount: E2E_PAYMENT_SUCCEEDED_AMOUNT,
        currency: "UAH",
        status: "SUCCEEDED",
        settledAt: paidAt,
      },
    });
    // The provider's own row, keyed as the LiqPay callback writes it
    // (`providerRef: "success"`, unique per attempt).
    await prisma.orderMoneyEntry.create({
      data: {
        orderId: E2E_ORDER_ONLINE_PAID_ID,
        direction: "IN",
        kind: "LIQPAY_PAYMENT",
        amountKop: paidKop,
        paymentId: E2E_PAYMENT_SUCCEEDED_ID,
        providerRef: "success",
        occurredAt: paidAt,
      },
    });
  } finally {
    await prisma.$disconnect();
  }
}
