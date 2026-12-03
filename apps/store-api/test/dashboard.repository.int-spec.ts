import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import {
  MoneyDirection,
  MoneyEntryKind,
  NotificationChannel,
  NotificationOutboxStatus,
  OrderStatus,
  PaymentStatus,
  OrderHistoryChangeType,
  ReviewTextStatus,
  UserRole,
} from '@prisma/client';
import { UNFILLED_PLACEHOLDER_PG_PATTERN, hasUnfilledPlaceholder } from '../src/common/content';
import { ProductsReportRepository } from '../src/analytics/reports/products-report.repository';
import { lastKyivDays } from '../src/analytics/reports/report-period';
import { SalesRepository } from '../src/analytics/reports/sales.repository';
import { DashboardRepository } from '../src/dashboard/dashboard.repository';
import { LOW_STOCK_THRESHOLD } from '../src/dashboard/dashboard.types';
import {
  CUSTOMER_ORDER_CONFIRMATION_TYPE,
  CUSTOMER_ORDER_SHIPPED_TYPE,
} from '../src/notification/customer-notification.types';
import { SHOP_NEW_ORDER_TYPE } from '../src/notification/shop-notification.types';
import { PrismaService } from '../src/prisma';

/**
 * Integration tests for DashboardRepository — run the REAL repository against a
 * REAL Postgres instance (no mocks). These exercise the raw `$queryRaw` SQL the
 * mocked e2e suite (dashboard.e2e-spec.ts) cannot reach: the `generate_series`
 * gap-fill, the `SUM(price * quantity)` top-products arithmetic, and — since
 * TASK-152 — the `payment_status = 'PAID'` revenue filter (orders are counted as
 * revenue only once the admin marks them PAID, after TASK-151 decoupled payment
 * from order status). Post-TASK-142 stock lives on `Product` (no ProductVariant).
 *
 * Requires an isolated `*_test` database; DATABASE_URL is forced to it by
 * setup-int.ts. Run with `npm run test:int -w apps/store-api` (DB up + migrated).
 *
 * NOTE: dashboard metrics aggregate the whole database, so beforeAll clears all
 * orders/order-items first to make the revenue assertions deterministic. Every
 * such wipe deletes `payments` first: they are Restrict on the order, and the
 * Playwright seed (e2e/fixtures/seed-e2e.ts) leaves one in store_test (TASK-1092).
 */
describe('DashboardRepository (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let repo: DashboardRepository;

  let categoryId: string;
  let userId: string;
  let paidProductId: string; // low stock + appears in a PAID order
  let unpaidProductId: string; // healthy stock + appears only in a PENDING (unpaid) order
  let cancelledProductId: string; // healthy stock + appears only in a CANCELLED order
  let soldOutProductId: string; // stock 0, active — must appear at the top of low-stock (TASK-253)

  // Only the PAID order counts toward revenue: qty 3 @ $10 = $30.
  const EXPECTED_TOP_REVENUE = 30;

  /**
   * The ledger receipt behind a paid order, as a nested create: a sale counts
   * the money received, not `orders.total` (TASK-2492).
   */
  function receipt(amountKop: number, occurredAt: Date = new Date()) {
    return {
      create: [
        { direction: MoneyDirection.IN, kind: MoneyEntryKind.PAID_AT_POINT, amountKop, occurredAt },
      ],
    };
  }

  /**
   * Wipe every order-side row, children before parents — each of these is
   * Restrict on the next: ledger reversals → ledger rows → returns (their lines
   * and events cascade) → order lines → payment attempts → orders. The old
   * wipe started at order lines, so a `return_items` row a previous suite left
   * behind broke this whole file with an FK error (order-dependent flake, R2 A3).
   */
  async function wipeOrders(): Promise<void> {
    await prisma.orderMoneyEntry.deleteMany({ where: { reversalOfId: { not: null } } });
    await prisma.orderMoneyEntry.deleteMany({});
    await prisma.return.deleteMany({});
    await prisma.orderItem.deleteMany({});
    await prisma.payment.deleteMany({});
    await prisma.order.deleteMany({});
  }

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [PrismaService, DashboardRepository, ProductsReportRepository, SalesRepository],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();

    prisma = moduleRef.get(PrismaService);
    repo = moduleRef.get(DashboardRepository);

    // Deterministic revenue aggregates: start from zero orders.
    await wipeOrders();

    const suffix = randomUUID();

    const category = await prisma.category.create({
      data: { name: 'Dash Category', slug: `dash-cat-${suffix}` },
    });
    categoryId = category.id;

    const user = await prisma.user.create({
      data: { email: `dash-${suffix}@test.local`, passwordHash: 'x' },
    });
    userId = user.id;

    // Low-stock product, sold in a PAID order → appears in top-products + low-stock.
    const paidProduct = await prisma.product.create({
      data: {
        name: 'Dash Paid Product',
        slug: `dash-paid-${suffix}`,
        price: '10.00',
        categoryId,
        stock: LOW_STOCK_THRESHOLD - 2, // e.g. 3 — below threshold
      },
    });
    paidProductId = paidProduct.id;

    // Healthy product, only ever in an unpaid (PENDING) order → must NOT appear
    // in top-products after the TASK-152 paid-only filter.
    const unpaidProduct = await prisma.product.create({
      data: {
        name: 'Dash Unpaid Product',
        slug: `dash-unpaid-${suffix}`,
        price: '20.00',
        categoryId,
        stock: LOW_STOCK_THRESHOLD + 50, // well above threshold
      },
    });
    unpaidProductId = unpaidProduct.id;

    // Healthy product, only in a CANCELLED order → never counts.
    const cancelledProduct = await prisma.product.create({
      data: {
        name: 'Dash Cancelled Product',
        slug: `dash-cancel-${suffix}`,
        price: '20.00',
        categoryId,
        stock: LOW_STOCK_THRESHOLD + 50,
      },
    });
    cancelledProductId = cancelledProduct.id;

    // Sold-out product (stock 0, active, non-deleted) — the most urgent restock
    // signal. Must appear in low-stock and, via ascending order, sort first
    // (TASK-253: dropped the old `stock > 0` filter).
    const soldOutProduct = await prisma.product.create({
      data: {
        name: 'Dash Sold Out Product',
        slug: `dash-soldout-${suffix}`,
        price: '15.00',
        categoryId,
        stock: 0,
      },
    });
    soldOutProductId = soldOutProduct.id;

    // PAID order for the paid product (DELIVERED + PAID): qty 3 @ $10 = $30.
    await prisma.order.create({
      data: {
        userId,
        status: OrderStatus.DELIVERED,
        paymentStatus: PaymentStatus.PAID,
        subtotal: '30.00',
        total: '30.00',
        moneyEntries: receipt(3_000),
        items: { create: [{ productId: paidProductId, quantity: 3, price: '10.00' }] },
      },
    });

    // CONFIRMED but UNPAID order (TASK-151: status advanced, payment still PENDING):
    // must NOT count toward revenue or top-products.
    await prisma.order.create({
      data: {
        userId,
        status: OrderStatus.CONFIRMED,
        paymentStatus: PaymentStatus.PENDING,
        subtotal: '40.00',
        total: '40.00',
        // R2 A4: what the ledger recompute writes for an unpaid 40 ₴ order.
        balanceKop: 4_000,
        items: { create: [{ productId: unpaidProductId, quantity: 2, price: '20.00' }] },
      },
    });

    // CANCELLED order — must never count.
    await prisma.order.create({
      data: {
        userId,
        status: OrderStatus.CANCELLED,
        paymentStatus: PaymentStatus.PENDING,
        subtotal: '100.00',
        total: '100.00',
        items: { create: [{ productId: cancelledProductId, quantity: 5, price: '20.00' }] },
      },
    });
  });

  afterAll(async () => {
    if (!prisma) {
      return;
    }
    await wipeOrders();
    await prisma.product.deleteMany({
      where: {
        id: { in: [paidProductId, unpaidProductId, cancelledProductId, soldOutProductId] },
      },
    });
    await prisma.category.deleteMany({ where: { id: categoryId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await app.close();
  });

  describe('getSummary — top products', () => {
    it('uses SUM(price * quantity) and counts only PAID orders (TASK-152)', async () => {
      const summary = await repo.getSummary();
      const { topProducts } = summary.products;

      const top = topProducts.find((p) => p.productId === paidProductId);
      expect(top).toBeDefined();
      // 3 * $10 from the PAID order only — the PENDING order is excluded.
      expect(top?.totalRevenue).toBe(EXPECTED_TOP_REVENUE);

      // A product whose only order is CONFIRMED-but-UNPAID must not appear.
      expect(topProducts.find((p) => p.productId === unpaidProductId)).toBeUndefined();
      // A product whose only order is CANCELLED must not appear.
      expect(topProducts.find((p) => p.productId === cancelledProductId)).toBeUndefined();
    });

    it('keeps a product whose order was partly refunded — the report leaders’ base (TASK-688)', async () => {
      const partial = await prisma.product.create({
        data: {
          name: 'Dash Partial',
          slug: `dash-partial-${randomUUID()}`,
          price: '5.00',
          categoryId,
        },
      });
      let orderId: string | undefined;
      try {
        ({ id: orderId } = await prisma.order.create({
          data: {
            userId,
            status: OrderStatus.DELIVERED,
            paymentStatus: PaymentStatus.PARTIALLY_REFUNDED,
            subtotal: '500.00',
            total: '500.00',
            items: { create: [{ productId: partial.id, quantity: 50, price: '10.00' }] },
          },
        }));

        const { topProducts } = (await repo.getSummary({ topProductsRankedBy: 'units' })).products;
        // Before TASK-688 the PAID-only join dropped it; one refunded line
        // does not un-sell the other forty-nine.
        expect(topProducts.find((p) => p.productId === partial.id)).toMatchObject({
          unitsSold: 50,
          totalRevenue: 500,
        });
      } finally {
        if (orderId) await prisma.order.delete({ where: { id: orderId } });
        await prisma.product.delete({ where: { id: partial.id } });
      }
    });

    it('reports units sold beside the revenue (TASK-684)', async () => {
      const summary = await repo.getSummary({ topProductsRankedBy: 'revenue' });
      const top = summary.products.topProducts.find((p) => p.productId === paidProductId);

      // The PAID line is qty 3 — the operational figure a manager without
      // `analytics:revenue` is still allowed to see.
      expect(top?.unitsSold).toBe(3);
    });

    it('ranks by units when asked, so the order itself does not rank money (TASK-684)', async () => {
      // A cheap, fast-moving product: more units than the paid product (5 > 3),
      // far less money ($5 < $30). Ranked by revenue it comes second; ranked by
      // units it must come first.
      const cheap = await prisma.product.create({
        data: {
          name: 'Dash Cheap Product',
          slug: `dash-cheap-${randomUUID()}`,
          price: '1.00',
          categoryId,
          stock: LOW_STOCK_THRESHOLD + 50,
        },
      });
      const order = await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.PAID,
          subtotal: '5.00',
          total: '5.00',
          items: { create: [{ productId: cheap.id, quantity: 5, price: '1.00' }] },
        },
      });

      try {
        const byRevenue = (await repo.getSummary({ topProductsRankedBy: 'revenue' })).products
          .topProducts;
        const byUnits = (await repo.getSummary({ topProductsRankedBy: 'units' })).products
          .topProducts;

        expect(byRevenue.map((p) => p.productId)).toEqual([paidProductId, cheap.id]);
        expect(byUnits.map((p) => p.productId)).toEqual([cheap.id, paidProductId]);
      } finally {
        await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
        await prisma.order.delete({ where: { id: order.id } });
        await prisma.product.delete({ where: { id: cheap.id } });
      }
    });
  });

  describe('getSummary — carries no revenue block (TASK-684)', () => {
    it('leaves the money to getRevenueMetrics, so it is computed only on request', async () => {
      const summary = await repo.getSummary();

      expect('revenue' in summary).toBe(false);
    });
  });

  describe('getRevenueMetrics — revenue series gap-fill', () => {
    it('returns a full 30-point series with today summing the PAID orders only', async () => {
      const series = (await repo.getRevenueMetrics()).revenueByDay;

      // generate_series always yields the full window.
      expect(series).toHaveLength(30);

      // Today is the last (ascending) bucket — PAID order only (no unpaid/cancelled).
      expect(series[series.length - 1].value).toBe(EXPECTED_TOP_REVENUE);

      // At least one earlier day has no orders → gap-filled to 0.
      expect(series.some((point) => point.value === 0)).toBe(true);
    });
  });

  describe('getRevenueMetrics — unrealized revenue', () => {
    it('sums the balance still owed on active orders only, leaving earned revenue untouched (TASK-137, R2 A4)', async () => {
      const revenue = await repo.getRevenueMetrics();

      // Only the CONFIRMED + PENDING order (qty 2 @ $20 = $40) is unrealized.
      // The DELIVERED + PAID order is earned, the CANCELLED order is neither.
      expect(revenue.unrealizedRevenue).toBe(40);

      // The unpaid order was created today → inside the 30-day window.
      expect(revenue.unrealizedRevenueLast30Days).toBe(40);

      // Earned revenue (PAID only) must stay at $30 — not polluted by unrealized.
      expect(revenue.totalRevenue).toBe(EXPECTED_TOP_REVENUE);
    });
  });

  describe('getSummary — low stock', () => {
    it('includes products at/below the threshold (incl. sold-out), excludes healthy stock, ordered ascending', async () => {
      const summary = await repo.getSummary();
      const products = summary.inventory.lowStockProducts;

      expect(products.find((p) => p.productId === paidProductId)).toBeDefined();
      // Sold-out (stock 0) products now appear (TASK-253 dropped the `gt: 0` filter).
      const soldOut = products.find((p) => p.productId === soldOutProductId);
      expect(soldOut).toBeDefined();
      expect(soldOut?.stock).toBe(0);
      expect(products.find((p) => p.productId === unpaidProductId)).toBeUndefined();
      expect(products.find((p) => p.productId === cancelledProductId)).toBeUndefined();

      const stocks = products.map((p) => p.stock);
      const sorted = [...stocks].sort((a, b) => a - b);
      expect(stocks).toEqual(sorted);

      // The sold-out row sorts before every stock > 0 row (ascending on stock).
      const soldOutIndex = products.findIndex((p) => p.productId === soldOutProductId);
      const positiveStockIndexes = products
        .map((p, i) => ({ stock: p.stock, i }))
        .filter((r) => r.stock > 0)
        .map((r) => r.i);
      for (const idx of positiveStockIndexes) {
        expect(soldOutIndex).toBeLessThan(idx);
      }
    });
  });

  /**
   * Average order value (TASK-249): earned revenue in the 30-day window divided
   * by the number of PAID orders in that window. Seeds a deterministic set of
   * PAID orders (plus an unpaid order that must be ignored), then verifies the
   * divide-by-zero guard by clearing every order.
   */
  describe('getRevenueMetrics — average order value', () => {
    beforeAll(async () => {
      await wipeOrders();

      // Two PAID orders in the window: $100 + $50 = $150 over 2 orders → AOV $75.
      await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.PAID,
          subtotal: '100.00',
          total: '100.00',
          moneyEntries: receipt(10_000),
        },
      });
      await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.PAID,
          subtotal: '50.00',
          total: '50.00',
          moneyEntries: receipt(5_000),
        },
      });
      // An unpaid order must NOT inflate the count or revenue.
      await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.PENDING,
          paymentStatus: PaymentStatus.PENDING,
          subtotal: '999.00',
          total: '999.00',
        },
      });
    });

    it('divides window revenue by the paid-order count ($150 / 2 = $75)', async () => {
      const revenue = await repo.getRevenueMetrics();
      expect(revenue.averageOrderValueLast30Days).toBe(75);
    });

    it('returns 0 (no divide-by-zero) when there are no paid orders in the window', async () => {
      await wipeOrders();
      const revenue = await repo.getRevenueMetrics();
      expect(revenue.averageOrderValueLast30Days).toBe(0);
    });
  });

  /**
   * TASK-694: the dashboard's money is the `/analytics` sales report's money —
   * one formula and one Kyiv day on both screens.
   */
  describe('getRevenueMetrics — one truth with the sales report (TASK-694)', () => {
    let sales: SalesRepository;
    let partialOrderId: string;
    let earlyOrderId: string;

    beforeAll(async () => {
      sales = app.get(SalesRepository);
      await wipeOrders();

      // 1 000 ₴ with 200 ₴ returned: stays in sales in full, the 200 is a refund.
      ({ id: partialOrderId } = await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.PARTIALLY_REFUNDED,
          subtotal: '1000.00',
          total: '1000.00',
          moneyEntries: receipt(100_000),
        },
      }));
      // R2 A4: refunds are the ledger's OUT entries, dated when the money moved.
      await prisma.orderMoneyEntry.create({
        data: {
          orderId: partialOrderId,
          direction: MoneyDirection.OUT,
          kind: MoneyEntryKind.CASH_REFUND,
          amountKop: 20_000,
          occurredAt: new Date(),
        },
      });

      // A minute after Kyiv midnight today — still "yesterday" in UTC.
      const kyivMidnight = lastKyivDays(1, new Date()).start;
      const createdAt = new Date(Math.min(kyivMidnight.getTime() + 60_000, Date.now()));
      ({ id: earlyOrderId } = await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.PAID,
          subtotal: '50.00',
          total: '50.00',
          createdAt,
          moneyEntries: receipt(5_000, createdAt),
        },
      }));
    });

    afterAll(async () => {
      // Ledger rows are Restrict on the order: they go first.
      await prisma.orderMoneyEntry.deleteMany({
        where: { orderId: { in: [partialOrderId, earlyOrderId] } },
      });
      await prisma.order.deleteMany({ where: { id: { in: [partialOrderId, earlyOrderId] } } });
    });

    it('keeps a partly refunded order and subtracts only the refund', async () => {
      const revenue = await repo.getRevenueMetrics();

      expect(revenue.revenueLast30Days).toBe(850);
      expect(revenue.totalRevenue).toBe(850);
      // (1 000 + 50 − 200) ÷ 2 orders.
      expect(revenue.averageOrderValueLast30Days).toBe(425);
    });

    it('gives the same numbers as the sales report over the same days', async () => {
      const window = lastKyivDays(30, new Date());
      const [revenue, inWindow, allTime, daily] = await Promise.all([
        repo.getRevenueMetrics(),
        sales.getTotals(window),
        sales.getTotals(null),
        sales.getDaily(window),
      ]);

      expect(revenue.revenueLast30Days).toBe(inWindow.sales - inWindow.refunds);
      expect(revenue.totalRevenue).toBe(allTime.sales - allTime.refunds);
      expect(revenue.revenueByDay).toEqual(daily.map((d) => ({ date: d.date, value: d.net })));
    });

    it('puts an order placed just after Kyiv midnight on today, in money and in counts', async () => {
      const today = lastKyivDays(1, new Date()).fromDay;
      const [revenue, summary] = await Promise.all([repo.getRevenueMetrics(), repo.getSummary()]);

      const lastRevenue = revenue.revenueByDay[revenue.revenueByDay.length - 1];
      const lastOrders = summary.orders.ordersByDay[summary.orders.ordersByDay.length - 1];
      expect(lastRevenue.date).toBe(today);
      expect(lastOrders.date).toBe(today);
      // Both orders of this block were placed today (Kyiv): 1 000 + 50 − 200.
      expect(lastRevenue.value).toBe(850);
      expect(lastOrders.value).toBe(2);
      expect(summary.orders.ordersByDay).toHaveLength(30);
      expect(summary.users.newUsersByDay[summary.users.newUsersByDay.length - 1].date).toBe(today);
    });
  });

  /**
   * Repeat-buyer rate (TASK-249): the share of customers with 2+ non-CANCELLED
   * orders. CANCELLED orders are excluded from the count; the 90-day variant
   * windows both numerator and denominator to orders created in the last 90 days.
   */
  describe('getSummary — repeat buyer rate', () => {
    let repeatUserId: string;
    let mixedUserId: string;
    let singleUserId: string;

    beforeAll(async () => {
      await wipeOrders();

      const suffix = randomUUID();
      const repeatUser = await prisma.user.create({
        data: { email: `repeat-${suffix}@test.local`, passwordHash: 'x' },
      });
      const mixedUser = await prisma.user.create({
        data: { email: `mixed-${suffix}@test.local`, passwordHash: 'x' },
      });
      const singleUser = await prisma.user.create({
        data: { email: `single-${suffix}@test.local`, passwordHash: 'x' },
      });
      repeatUserId = repeatUser.id;
      mixedUserId = mixedUser.id;
      singleUserId = singleUser.id;

      const ninetyOneDaysAgo = new Date();
      ninetyOneDaysAgo.setDate(ninetyOneDaysAgo.getDate() - 91);

      // Repeat buyer: two non-CANCELLED orders, but the SECOND one is backdated
      // > 90 days so it falls out of the 90-day window (createdAt has no
      // @updatedAt auto-touch, so an explicit past date sticks).
      await prisma.order.create({
        data: {
          userId: repeatUserId,
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.PAID,
          subtotal: '10.00',
          total: '10.00',
        },
      });
      await prisma.order.create({
        data: {
          userId: repeatUserId,
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.PAID,
          subtotal: '10.00',
          total: '10.00',
          createdAt: ninetyOneDaysAgo,
        },
      });

      // Mixed buyer: 1 non-CANCELLED + 1 CANCELLED → only 1 real order, NOT a repeat.
      await prisma.order.create({
        data: {
          userId: mixedUserId,
          status: OrderStatus.CONFIRMED,
          paymentStatus: PaymentStatus.PENDING,
          subtotal: '10.00',
          total: '10.00',
        },
      });
      await prisma.order.create({
        data: {
          userId: mixedUserId,
          status: OrderStatus.CANCELLED,
          paymentStatus: PaymentStatus.PENDING,
          subtotal: '10.00',
          total: '10.00',
        },
      });

      // Single buyer: exactly one order, NOT a repeat.
      await prisma.order.create({
        data: {
          userId: singleUserId,
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.PAID,
          subtotal: '10.00',
          total: '10.00',
        },
      });
    });

    afterAll(async () => {
      await wipeOrders();
      await prisma.user.deleteMany({
        where: { id: { in: [repeatUserId, mixedUserId, singleUserId] } },
      });
    });

    it('counts only customers with 2+ non-CANCELLED orders all-time (1 of 3 = 1/3)', async () => {
      const summary = await repo.getSummary();
      // repeatUser (2 non-cancelled) is the only repeat buyer; mixedUser's
      // CANCELLED order is excluded, leaving 1 real order; singleUser has 1.
      expect(summary.customers.repeatBuyerRate).toBeCloseTo(1 / 3, 5);
    });

    it('windows the 90-day rate so a backdated second order no longer counts', async () => {
      const summary = await repo.getSummary();
      // Within 90 days repeatUser has only 1 order (the other is 91 days old), so
      // NO customer has 2+ recent orders → 0, while the all-time rate stays 1/3.
      expect(summary.customers.repeatBuyerRateLast90Days).toBe(0);
      expect(summary.customers.repeatBuyerRate).toBeCloseTo(1 / 3, 5);
    });
  });

  /**
   * getNeedsAction runs four COUNT reads over live tables (TASK-248). This block
   * clears orders/reviews/mail to a deterministic baseline (it runs last, after
   * the getSummary assertions above), seeds one of each in/out-of-scope row, and
   * asserts every counter is exact. Reuses the module-scope user/products for FKs.
   */
  describe('getNeedsAction', () => {
    beforeAll(async () => {
      // Deterministic baseline — wipe every table the four counters read.
      await wipeOrders();
      await prisma.review.deleteMany({});
      await prisma.notificationOutbox.deleteMany({});

      // Orders: 1 PENDING (new + in-transit), 1 CONFIRMED-unpaid (in-transit),
      // 1 CANCELLED-unpaid (excluded from both counters).
      await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.PENDING,
          paymentStatus: PaymentStatus.PENDING,
          subtotal: '10.00',
          total: '10.00',
          balanceKop: 1_000,
        },
      });
      await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.CONFIRMED,
          paymentStatus: PaymentStatus.PENDING,
          subtotal: '20.00',
          total: '20.00',
          balanceKop: 2_000,
        },
      });
      // R2 A4: a delivered order paid in full with part of it refunded owes
      // nothing (balance 0) — not "in transit", whatever its payment label.
      await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.PARTIALLY_REFUNDED,
          subtotal: '25.00',
          total: '25.00',
          balanceKop: 0,
        },
      });
      await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.CANCELLED,
          paymentStatus: PaymentStatus.PENDING,
          subtotal: '30.00',
          total: '30.00',
        },
      });

      // Reviews: 1 text awaiting moderation (PENDING), 1 already read (APPROVED,
      // excluded). Since TASK-585 the counter is about the TEXT queue, not about
      // whether a rating counts — `ratingVisible` is deliberately left at its
      // default on both rows to prove the counter does not look at it.
      // Both rows carry a comment: since TASK-598 the queue (`moderationQueueWhere`)
      // counts only rows with text to moderate, so a star-only PENDING row would be
      // excluded, and the APPROVED row must be excluded by its status alone (TASK-617).
      // Unique per (userId, productId), so two distinct products.
      await prisma.review.create({
        data: {
          userId,
          productId: paidProductId,
          rating: 4,
          comment: 'Awaiting moderation',
          textStatus: ReviewTextStatus.PENDING,
        },
      });
      await prisma.review.create({
        data: {
          userId,
          productId: unpaidProductId,
          rating: 5,
          comment: 'Already moderated',
          textStatus: ReviewTextStatus.APPROVED,
        },
      });

      // Mail outbox: 1 FAILED (counted), 1 SENT (excluded).
      await prisma.notificationOutbox.create({
        data: {
          type: 'ORDER_CONFIRMATION',
          recipientAddress: 'buyer@test.local',
          payload: {},
          status: NotificationOutboxStatus.FAILED,
        },
      });
      await prisma.notificationOutbox.create({
        data: {
          type: 'ORDER_CONFIRMATION',
          recipientAddress: 'buyer@test.local',
          payload: {},
          status: NotificationOutboxStatus.SENT,
        },
      });
      // Telegram outbox (TASK-1090): 2 FAILED (counted as failedTelegram, NOT as
      // failedMails), 1 SENT (excluded from both).
      for (const status of [
        NotificationOutboxStatus.FAILED,
        NotificationOutboxStatus.FAILED,
        NotificationOutboxStatus.SENT,
      ]) {
        await prisma.notificationOutbox.create({
          data: {
            type: SHOP_NEW_ORDER_TYPE,
            channel: NotificationChannel.TELEGRAM,
            recipientAddress: '-1001234567890',
            payload: {},
            status,
          },
        });
      }
      // A buyer's Telegram rows (TASK-680) that failed — the buyer disconnected or
      // blocked the bot. Neither counter may see them: the owner can fix nothing,
      // and the «Сповіщення» screen the card links to lists shop chats only.
      for (const type of [CUSTOMER_ORDER_CONFIRMATION_TYPE, CUSTOMER_ORDER_SHIPPED_TYPE]) {
        await prisma.notificationOutbox.create({
          data: {
            type,
            channel: NotificationChannel.TELEGRAM,
            recipientAddress: '555000111',
            payload: {},
            status: NotificationOutboxStatus.FAILED,
          },
        });
      }
    });

    afterAll(async () => {
      await prisma.review.deleteMany({});
      await prisma.notificationOutbox.deleteMany({});
    });

    it('counts PENDING orders, unmoderated reviews, in-transit orders, failed mail (EMAIL only) and failed Telegram exactly (TASK-1090)', async () => {
      const needsAction = await repo.getNeedsAction();

      // Only the PENDING order.
      expect(needsAction.newOrders).toBe(1);
      // Only the review whose TEXT is still PENDING. Both rows have an invisible
      // rating; if the counter still looked at rating visibility it would say 2.
      expect(needsAction.pendingReviews).toBe(1);
      // PENDING + CONFIRMED-unpaid (balance > 0); the CANCELLED and the settled
      // partly refunded orders are excluded.
      expect(needsAction.unpaidInTransit).toBe(2);
      // Only the FAILED EMAIL outbox row; the SENT row and the FAILED Telegram
      // rows are excluded (TASK-1090 — before it this said 3).
      expect(needsAction.failedMails).toBe(1);
      // Only the two FAILED shop Telegram rows — the two FAILED buyer rows
      // (order-confirmation, order-shipped) are not the owner's to fix (TASK-680).
      expect(needsAction.failedTelegram).toBe(2);
    });
  });

  /**
   * TASK-251 — the ">48h in PENDING" counter. Pins the exact 48-hour boundary:
   * a 49h-old PENDING order counts, a 47h-old one does not. Uses its own
   * order baseline (getNeedsAction's afterAll leaves its orders in place).
   */
  describe('getNeedsAction — pendingOver48h boundary (TASK-251)', () => {
    beforeAll(async () => {
      await prisma.orderStatusHistory.deleteMany({});
      await wipeOrders();

      const now = Date.now();
      // 49h old → past the 48h threshold, counts.
      await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.PENDING,
          paymentStatus: PaymentStatus.PENDING,
          subtotal: '10.00',
          total: '10.00',
          createdAt: new Date(now - 49 * 60 * 60 * 1000),
        },
      });
      // 47h old → still within the threshold, does NOT count.
      await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.PENDING,
          paymentStatus: PaymentStatus.PENDING,
          subtotal: '10.00',
          total: '10.00',
          createdAt: new Date(now - 47 * 60 * 60 * 1000),
        },
      });
    });

    afterAll(async () => {
      await wipeOrders();
    });

    it('counts only PENDING orders older than 48 hours (49h yes, 47h no)', async () => {
      const needsAction = await repo.getNeedsAction();

      // Both are PENDING (subset semantics), only the 49h-old one is stale.
      expect(needsAction.newOrders).toBe(2);
      expect(needsAction.pendingOver48h).toBe(1);
    });
  });

  /**
   * TASK-251 — the processing-speed stat. Pins the raw-SQL LATERAL join against
   * real Postgres: the average is taken from order creation to the FIRST SHIPPED
   * history row, and orders that never shipped are excluded entirely (not counted
   * as 0). A second case asserts 0 when nothing has shipped.
   */
  describe('getSummary — average processing hours (TASK-251)', () => {
    beforeAll(async () => {
      await prisma.orderStatusHistory.deleteMany({});
      await wipeOrders();

      // (a) Order created 10 days ago, first shipped exactly 48h later.
      const created = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
      const shipped = await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.SHIPPED,
          paymentStatus: PaymentStatus.PAID,
          subtotal: '10.00',
          total: '10.00',
          createdAt: created,
        },
      });
      await prisma.orderStatusHistory.create({
        data: {
          orderId: shipped.id,
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus: OrderStatus.PROCESSING,
          toStatus: OrderStatus.SHIPPED,
          changedAt: new Date(created.getTime() + 48 * 60 * 60 * 1000),
        },
      });

      // (b) Order created 5 days ago with NO SHIPPED history row → excluded from
      // both numerator and denominator (must not count as 0 hours).
      await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.PENDING,
          paymentStatus: PaymentStatus.PENDING,
          subtotal: '10.00',
          total: '10.00',
          createdAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
        },
      });
    });

    afterAll(async () => {
      await prisma.orderStatusHistory.deleteMany({});
      await wipeOrders();
    });

    it('averages creation→first-SHIPPED only for shipped orders (48h)', async () => {
      const summary = await repo.getSummary();

      expect(summary.operations.averageProcessingHoursLast30Days).toBeCloseTo(48, 1);
    });

    it('returns 0 when no order has shipped yet', async () => {
      await prisma.orderStatusHistory.deleteMany({});
      await wipeOrders();
      await prisma.order.create({
        data: {
          userId,
          status: OrderStatus.PENDING,
          paymentStatus: PaymentStatus.PENDING,
          subtotal: '10.00',
          total: '10.00',
          createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
        },
      });

      const summary = await repo.getSummary();

      expect(summary.operations.averageProcessingHoursLast30Days).toBe(0);
    });
  });

  /**
   * The launch checklist «Запуск магазину» (TASK-2528). Every count runs on the real
   * schema: the singletons are snapshotted and restored, the whole-table counts are read
   * as deltas over whatever store_test already holds.
   */
  describe('launch checklist (TASK-2528)', () => {
    const SITE_CONTACT_ID = '00000000-0000-0000-0000-000000000001';
    const SEO_ID = '00000000-0000-0000-0000-000000000002';
    const DELIVERY_ID = '00000000-0000-0000-0000-000000000003';
    const OWNER_LOGO =
      'https://shop.example/uploads/branding/3f2b8c1e-0d6a-4d7e-9b1a-2c4e6f8a0b1c.webp';
    const SEED_LOGO = 'http://localhost:3001/uploads/products/seed-0123456789abcdef.webp';

    const suffix = randomUUID().slice(0, 8);
    let contactSnapshot: Awaited<ReturnType<typeof prisma.siteContactSettings.findUnique>>;
    let seoSnapshot: Awaited<ReturnType<typeof prisma.seoSettings.findUnique>>;
    let deliverySnapshot: Awaited<ReturnType<typeof prisma.deliverySetting.findUnique>>;
    /** Pre-existing required legal pages, moved aside so the suite owns those slugs. */
    let movedLegalPages: { id: string; slug: string }[] = [];
    const createdCategoryIds: string[] = [];
    const createdProductIds: string[] = [];
    const createdPageIds: string[] = [];
    const createdPickupPointIds: string[] = [];
    const createdUserIds: string[] = [];

    beforeAll(async () => {
      contactSnapshot = await prisma.siteContactSettings.findUnique({
        where: { id: SITE_CONTACT_ID },
      });
      seoSnapshot = await prisma.seoSettings.findUnique({ where: { id: SEO_ID } });
      deliverySnapshot = await prisma.deliverySetting.findUnique({ where: { id: DELIVERY_ID } });

      movedLegalPages = await prisma.page.findMany({
        where: { kind: 'LEGAL', slug: { in: ['offer', 'privacy-policy'] } },
        select: { id: true, slug: true },
      });
      for (const page of movedLegalPages) {
        await prisma.page.update({
          where: { id: page.id },
          data: { slug: `${page.slug}-moved-${suffix}` },
        });
      }
    });

    afterAll(async () => {
      await prisma.page.deleteMany({ where: { id: { in: createdPageIds } } });
      for (const page of movedLegalPages) {
        await prisma.page.update({ where: { id: page.id }, data: { slug: page.slug } });
      }
      await prisma.order.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      await prisma.product.deleteMany({ where: { id: { in: createdProductIds } } });
      await prisma.category.deleteMany({ where: { id: { in: createdCategoryIds } } });
      await prisma.pickupPoint.deleteMany({ where: { id: { in: createdPickupPointIds } } });

      await prisma.siteContactSettings.deleteMany({ where: { id: SITE_CONTACT_ID } });
      if (contactSnapshot) await prisma.siteContactSettings.create({ data: contactSnapshot });
      await prisma.seoSettings.deleteMany({ where: { id: SEO_ID } });
      if (seoSnapshot) await prisma.seoSettings.create({ data: seoSnapshot });
      await prisma.deliverySetting.deleteMany({ where: { id: DELIVERY_ID } });
      if (deliverySnapshot) await prisma.deliverySetting.create({ data: deliverySnapshot });
    });

    describe('contacts', () => {
      const filled = {
        email: 'hello@my-shop.ua',
        phone: '+380 67 123 4567',
        workingHours: 'Пн–Пт 10:00–19:00',
      };

      async function contactsWith(
        data: { email?: string | null; phone?: string | null; workingHours?: string | null } | null,
      ): Promise<number> {
        await prisma.siteContactSettings.deleteMany({ where: { id: SITE_CONTACT_ID } });
        if (data) {
          await prisma.siteContactSettings.create({ data: { id: SITE_CONTACT_ID, ...data } });
        }
        return (await repo.getLaunchChecklistCounts()).contactsFilled;
      }

      it('counts contacts the owner filled in', async () => {
        expect(await contactsWith(filled)).toBe(1);
      });

      it('does not count a missing row', async () => {
        expect(await contactsWith(null)).toBe(0);
      });

      it.each([
        ['the seed email, recased and padded', { email: '  Support@CaseStore.UA ' }],
        ['the seed phone, formatted differently', { phone: '+38 (044) 000-00-00' }],
        ['the seed phone without the country code', { phone: '044 000 0000' }],
        ['an empty email', { email: '   ' }],
        ['no email', { email: null }],
        ['a phone without digits', { phone: 'call us' }],
        ['no phone', { phone: null }],
        ['blank working hours', { workingHours: ' \n ' }],
        ['no working hours', { workingHours: null }],
      ])('does not count %s', async (_label, override) => {
        expect(await contactsWith({ ...filled, ...override })).toBe(0);
      });
    });

    describe('storeIdentity', () => {
      async function identityWith(siteName: string | null, logoUrl: string | null) {
        await prisma.seoSettings.deleteMany({ where: { id: SEO_ID } });
        await prisma.seoSettings.create({ data: { id: SEO_ID, siteName, logoUrl } });
        return (await repo.getLaunchChecklistCounts()).storeIdentityFilled;
      }

      it('counts a store name with a logo the owner uploaded — even the seed name', async () => {
        expect(await identityWith('CaseStore', OWNER_LOGO)).toBe(1);
      });

      it('does not count the seeded monogram as a logo', async () => {
        expect(await identityWith('CaseStore', SEED_LOGO)).toBe(0);
      });

      it('does not count a missing logo', async () => {
        expect(await identityWith('CaseStore', null)).toBe(0);
      });

      it('does not count a blank store name', async () => {
        expect(await identityWith('   ', OWNER_LOGO)).toBe(0);
      });

      it('does not count a missing row', async () => {
        await prisma.seoSettings.deleteMany({ where: { id: SEO_ID } });

        expect((await repo.getLaunchChecklistCounts()).storeIdentityFilled).toBe(0);
      });
    });

    describe('legal pages', () => {
      async function createPage(data: {
        slug: string;
        kind?: 'LEGAL' | 'INFO';
        status?: 'PUBLISHED' | 'DRAFT';
        content?: string;
        excerpt?: string | null;
      }) {
        const page = await prisma.page.create({
          data: {
            slug: data.slug,
            kind: data.kind ?? 'LEGAL',
            status: data.status ?? 'PUBLISHED',
            title: data.slug,
            content: data.content ?? '<p>Усе заповнено.</p>',
            excerpt: data.excerpt ?? null,
          },
        });
        createdPageIds.push(page.id);
        return page;
      }

      it('counts the required slugs only when LEGAL and PUBLISHED', async () => {
        expect((await repo.getLaunchChecklistCounts()).requiredLegalPagesPublished).toBe(0);

        await createPage({ slug: 'offer' });
        await createPage({ slug: 'privacy-policy', status: 'DRAFT' });
        await createPage({ slug: 'privacy-policy', kind: 'INFO' });
        expect((await repo.getLaunchChecklistCounts()).requiredLegalPagesPublished).toBe(1);

        await prisma.page.updateMany({
          where: { kind: 'LEGAL', slug: 'privacy-policy' },
          data: { status: 'PUBLISHED' },
        });
        expect((await repo.getLaunchChecklistCounts()).requiredLegalPagesPublished).toBe(2);
      });

      it('counts published legal pages with a placeholder in the content or the excerpt', async () => {
        const before = (await repo.getLaunchChecklistCounts()).legalPagesWithPlaceholders;

        await createPage({ slug: `ph-content-${suffix}`, content: '<p>Код: [ЄДРПОУ або ІПН]</p>' });
        await createPage({ slug: `ph-excerpt-${suffix}`, excerpt: 'Пишіть на [email]' });
        await createPage({ slug: `ph-footnote-${suffix}`, content: '<p>Див. [1]</p>' });
        await createPage({ slug: `ph-draft-${suffix}`, status: 'DRAFT', content: '[N] років' });
        await createPage({ slug: `ph-info-${suffix}`, kind: 'INFO', content: '[вартість]' });

        const after = (await repo.getLaunchChecklistCounts()).legalPagesWithPlaceholders;
        expect(after - before).toBe(2);
      });

      it.each([
        ['[вартість]', true],
        ['<strong>[N]</strong> років', true],
        ['[email]', true],
        ['[ЄДРПОУ або ІПН]', true],
        ['Див. примітку [1]', false],
        ['Без дужок', false],
        ['<a href="[x">link</a>]', false],
      ])('Postgres agrees with the JS detector on %s', async (text, expected) => {
        const [row] = await prisma.$queryRaw<[{ matches: boolean }]>`
          SELECT ${text}::text ~ ${UNFILLED_PLACEHOLDER_PG_PATTERN}::text AS "matches"`;

        expect(row.matches).toBe(expected);
        expect(hasUnfilledPlaceholder(text)).toBe(expected);
      });
    });

    describe('delivery', () => {
      it('reports a never-written settings row as null', async () => {
        await prisma.deliverySetting.deleteMany({ where: { id: DELIVERY_ID } });

        expect((await repo.getLaunchChecklistCounts()).deliveryMethods).toBeNull();
      });

      it('reports the four switches of a written row', async () => {
        await prisma.deliverySetting.deleteMany({ where: { id: DELIVERY_ID } });
        await prisma.deliverySetting.create({
          data: {
            id: DELIVERY_ID,
            npEnabled: false,
            pickupEnabled: true,
            courierEnabled: true,
            otherEnabled: false,
          },
        });

        expect((await repo.getLaunchChecklistCounts()).deliveryMethods).toEqual({
          npEnabled: false,
          pickupEnabled: true,
          courierEnabled: true,
          otherEnabled: false,
        });
      });

      it('counts active pickup points only', async () => {
        const before = (await repo.getLaunchChecklistCounts()).activePickupPoints;
        for (const isActive of [true, false]) {
          const point = await prisma.pickupPoint.create({
            data: { name: `Point ${suffix}`, city: 'Київ', address: 'вул. Тестова, 1', isActive },
          });
          createdPickupPointIds.push(point.id);
        }

        expect((await repo.getLaunchChecklistCounts()).activePickupPoints - before).toBe(1);
      });
    });

    describe('catalogue, orders and staff', () => {
      it('counts only categories the storefront shows', async () => {
        const before = (await repo.getLaunchChecklistCounts()).liveCategories;
        const variants = [
          {},
          { isActive: false },
          { ancestorsActive: false },
          { deletedAt: new Date() },
        ];
        for (const [index, variant] of variants.entries()) {
          const category = await prisma.category.create({
            data: {
              name: `Launch cat ${index}`,
              slug: `launch-cat-${index}-${suffix}`,
              ...variant,
            },
          });
          createdCategoryIds.push(category.id);
        }

        expect((await repo.getLaunchChecklistCounts()).liveCategories - before).toBe(1);
      });

      it('counts only public products with a price, stock and a photo', async () => {
        const before = (await repo.getLaunchChecklistCounts()).sellableProducts;
        const photo = { images: { create: [{ url: OWNER_LOGO }] } };
        const variants = [
          { price: '10.00', stock: 5, ...photo },
          { price: '10.00', stock: 5 }, // no photo
          { price: '0.00', stock: 5, ...photo }, // no price
          { price: '10.00', stock: 0, ...photo }, // out of stock
          { price: '10.00', stock: 5, isActive: false, ...photo }, // hidden
          { price: '10.00', stock: 5, deletedAt: new Date(), ...photo }, // tombstoned
        ];
        for (const [index, variant] of variants.entries()) {
          const product = await prisma.product.create({
            data: {
              name: `Launch product ${index}`,
              slug: `launch-product-${index}-${suffix}`,
              categoryId,
              ...variant,
            },
          });
          createdProductIds.push(product.id);
        }

        expect((await repo.getLaunchChecklistCounts()).sellableProducts - before).toBe(1);
      });

      it('counts orders in any status, but not tombstoned ones', async () => {
        const customer = await prisma.user.create({
          data: { email: `launch-buyer-${suffix}@test.local`, passwordHash: 'x' },
        });
        createdUserIds.push(customer.id);
        const before = (await repo.getLaunchChecklistCounts()).orders;
        const base = { userId: customer.id, subtotal: '10.00', total: '10.00' };
        await prisma.order.create({ data: { ...base, status: OrderStatus.CANCELLED } });
        await prisma.order.create({ data: { ...base, deletedAt: new Date() } });

        expect((await repo.getLaunchChecklistCounts()).orders - before).toBe(1);
      });

      it('counts active staff other than the owner', async () => {
        const before = (await repo.getLaunchChecklistCounts()).activeNonOwnerStaff;
        const variants = [
          { role: UserRole.MANAGER },
          { role: UserRole.ADMIN },
          { role: UserRole.MANAGER, isActive: false },
          { role: UserRole.MANAGER, deletedAt: new Date() },
          { role: UserRole.CUSTOMER },
        ];
        for (const [index, variant] of variants.entries()) {
          const user = await prisma.user.create({
            data: {
              email: `launch-staff-${index}-${suffix}@test.local`,
              passwordHash: 'x',
              ...variant,
            },
          });
          createdUserIds.push(user.id);
        }

        expect((await repo.getLaunchChecklistCounts()).activeNonOwnerStaff - before).toBe(2);
      });
    });

    describe('the hidden flag', () => {
      it('reads false while the SEO row does not exist', async () => {
        await prisma.seoSettings.deleteMany({ where: { id: SEO_ID } });

        expect(await repo.getLaunchChecklistHidden()).toBe(false);
      });

      it('creates the SEO row when it has to, and stores the flag', async () => {
        await prisma.seoSettings.deleteMany({ where: { id: SEO_ID } });

        await repo.setLaunchChecklistHidden(true);

        expect(await repo.getLaunchChecklistHidden()).toBe(true);
        await repo.setLaunchChecklistHidden(false);
        expect(await repo.getLaunchChecklistHidden()).toBe(false);
      });

      it('leaves updatedAt and every other SEO field alone, so an open SEO form is not made stale', async () => {
        await prisma.seoSettings.deleteMany({ where: { id: SEO_ID } });
        const written = await prisma.seoSettings.create({
          data: {
            id: SEO_ID,
            siteName: 'My Shop',
            logoUrl: OWNER_LOGO,
            updatedAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        });

        await repo.setLaunchChecklistHidden(true);

        const row = await prisma.seoSettings.findUniqueOrThrow({ where: { id: SEO_ID } });
        expect(row.launchChecklistHidden).toBe(true);
        expect(row.updatedAt.toISOString()).toBe(written.updatedAt.toISOString());
        expect({ ...row, launchChecklistHidden: false }).toEqual(written);
      });
    });
  });
});
