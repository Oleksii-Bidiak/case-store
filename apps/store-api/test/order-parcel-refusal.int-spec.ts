import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import {
  DeliveryMethod,
  MoneyDirection,
  MoneyEntryKind,
  OrderHistoryChangeType,
  OrderHistoryNote,
  OrderRefusalReason,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from '@prisma/client';
import { PinoLogger } from 'nestjs-pino';
import { randomUUID } from 'crypto';
import { AddonApplicabilityResolver } from '../src/addon-service';
import { CheckoutAccountService } from '../src/auth/checkout-account.service';
import { PermissionService } from '../src/auth/permissions';
import { CacheService } from '../src/cache';
import { CartService } from '../src/cart';
import { DeliveryService } from '../src/delivery';
import { DiscountService } from '../src/discount';
import { CustomerNotifier } from '../src/notification/customer-notifier.service';
import { ShopNotifier } from '../src/notification/shop-notifier.service';
import { NotificationOutboxService } from '../src/notification-outbox/notification-outbox.service';
import { OrderLookupRepository } from '../src/order/order-lookup.repository';
import { OrderMoneyRepository } from '../src/order/order-money.repository';
import { ParcelReturnRefusedError } from '../src/order/order.errors';
import { OrderRepository } from '../src/order/order.repository';
import { OrderService } from '../src/order/order.service';
import { PrismaService } from '../src/prisma';
import { ProductIndexer } from '../src/search/product-indexer';
import { UserRepository } from '../src/user';

/**
 * «Відмова / не забрав» (TASK-2050) — the REAL service and repository against a REAL
 * Postgres, because everything this action promises is a property of the committed
 * rows: the refusal and its history row land in one transaction, the stock is NOT
 * touched (the parcel is still with the carrier), the balance turns into «we owe
 * the buyer» by the ledger's own recompute, and the later «Посилку повернуто на
 * склад» (TASK-2575) credits the units exactly once.
 *
 * Requires an isolated `*_test` database (setup-int.ts forces DATABASE_URL).
 */
describe('OrderService.refuseParcel (integration, TASK-2050)', () => {
  let prisma: PrismaService;
  let orders: OrderService;
  let repo: OrderRepository;
  let money: OrderMoneyRepository;

  let userId = '';
  let categoryId = '';
  let productId = '';

  const INITIAL_STOCK = 10;
  const ORDERED_QTY = 3;
  const TOTAL = 300;
  const TOTAL_KOP = TOTAL * 100;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const logger = {
      setContext: jest.fn(),
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [
        PrismaService,
        OrderRepository,
        OrderMoneyRepository,
        OrderService,
        { provide: CartService, useValue: {} },
        { provide: UserRepository, useValue: { findById: jest.fn().mockResolvedValue(null) } },
        { provide: NotificationOutboxService, useValue: {} },
        { provide: DeliveryService, useValue: {} },
        { provide: DiscountService, useValue: {} },
        { provide: AddonApplicabilityResolver, useValue: {} },
        { provide: OrderLookupRepository, useValue: {} },
        { provide: ShopNotifier, useValue: {} },
        { provide: CustomerNotifier, useValue: {} },
        { provide: CheckoutAccountService, useValue: {} },
        { provide: PermissionService, useValue: {} },
        { provide: CacheService, useValue: { del: jest.fn(), delByPrefix: jest.fn() } },
        {
          provide: ProductIndexer,
          useValue: {
            index: jest.fn().mockResolvedValue(undefined),
            remove: jest.fn().mockResolvedValue(undefined),
          } satisfies ProductIndexer,
        },
        { provide: PinoLogger, useValue: logger },
      ],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    orders = moduleRef.get(OrderService);
    repo = moduleRef.get(OrderRepository);
    money = moduleRef.get(OrderMoneyRepository);
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  beforeEach(async () => {
    const suffix = randomUUID().slice(0, 8);
    const category = await prisma.category.create({
      data: { name: `refusal-cat-${suffix}`, slug: `refusal-cat-${suffix}` },
    });
    categoryId = category.id;
    const product = await prisma.product.create({
      data: {
        name: `refusal-prod-${suffix}`,
        slug: `refusal-prod-${suffix}`,
        price: 100,
        stock: INITIAL_STOCK,
        categoryId,
      },
    });
    productId = product.id;
    const user = await prisma.user.create({
      data: { email: `refusal-${suffix}@test.local`, passwordHash: 'x' },
    });
    userId = user.id;
  });

  afterEach(async () => {
    if (!prisma) return;
    if (userId) {
      await prisma.return.deleteMany({ where: { order: { userId } } });
      await prisma.orderMoneyEntry.deleteMany({ where: { order: { userId } } });
      await prisma.orderStatusHistory.deleteMany({ where: { order: { userId } } });
      await prisma.orderItem.deleteMany({ where: { order: { userId } } });
      await prisma.order.deleteMany({ where: { userId } });
    }
    if (productId) await prisma.product.deleteMany({ where: { id: productId } });
    if (categoryId) await prisma.category.deleteMany({ where: { id: categoryId } });
    if (userId) await prisma.user.deleteMany({ where: { id: userId } });
    userId = productId = categoryId = '';
  });

  // ─── Fixtures ──────────────────────────────────────────────────────────────

  /**
   * A 300 ₴ order that was placed (stock decremented) and shipped, with `paidKop`
   * received the way its payment method receives money — the totals come from the
   * ledger's own recompute, not from hand-set columns.
   */
  async function shippedOrder(paymentMethod: PaymentMethod, paidKop: number): Promise<string> {
    const order = await prisma.order.create({
      data: {
        userId,
        status: OrderStatus.SHIPPED,
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod,
        deliveryMethod: DeliveryMethod.NOVA_POSHTA,
        subtotal: TOTAL,
        total: TOTAL,
        shippingCost: 0,
        shippingAddress: { city: 'Київ', warehouse: '1' },
        items: { create: [{ productId, quantity: ORDERED_QTY, price: 100 }] },
      },
    });
    await prisma.product.update({
      where: { id: productId },
      data: { stock: { decrement: ORDERED_QTY } },
    });
    await prisma.orderStatusHistory.create({
      data: {
        orderId: order.id,
        changeType: OrderHistoryChangeType.STATUS,
        fromStatus: OrderStatus.PROCESSING,
        toStatus: OrderStatus.SHIPPED,
        changedAt: new Date(Date.now() - 60_000),
      },
    });
    if (paidKop > 0) {
      await prisma.orderMoneyEntry.create({
        data: {
          orderId: order.id,
          direction: MoneyDirection.IN,
          kind: MoneyEntryKind.BANK_TRANSFER,
          amountKop: paidKop,
          occurredAt: new Date(),
        },
      });
    }
    await money.transaction(order.id, (tx) => money.recompute(tx, order.id, null));
    return order.id;
  }

  const read = (orderId: string) => prisma.order.findUniqueOrThrow({ where: { id: orderId } });

  const stockNow = async () =>
    (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock;

  const refusalRows = (orderId: string) =>
    prisma.orderStatusHistory.findMany({
      where: { orderId, note: OrderHistoryNote.PARCEL_REFUSED },
    });

  const refuse = async (
    orderId: string,
    reason: OrderRefusalReason = OrderRefusalReason.NOT_PICKED_UP,
    note?: string,
  ) =>
    orders.refuseParcel(orderId, userId, {
      reason,
      ...(note !== undefined ? { note } : {}),
      expectedUpdatedAt: (await read(orderId)).updatedAt,
    });

  // ─── (a) the refusal itself ────────────────────────────────────────────────

  it('cancels a paid shipped order, records the refusal, keeps the stock and owes the buyer', async () => {
    const orderId = await shippedOrder(PaymentMethod.BANK_TRANSFER, TOTAL_KOP);
    const before = await read(orderId);
    expect(before).toMatchObject({ paidKop: TOTAL_KOP, balanceKop: 0 });
    expect(await stockNow()).toBe(INITIAL_STOCK - ORDERED_QTY);

    const result = await refuse(
      orderId,
      OrderRefusalReason.REFUSED_AT_PICKUP,
      'Не сподобався колір',
    );

    expect(result.status).toBe(OrderStatus.CANCELLED);
    expect(result.parcelReturning).toBe(true);

    const after = await read(orderId);
    expect(after).toMatchObject({
      status: OrderStatus.CANCELLED,
      refusalReason: OrderRefusalReason.REFUSED_AT_PICKUP,
      refusalNote: 'Не сподобався колір',
      restockedAt: null,
      paidKop: TOTAL_KOP,
      // Nothing is due on a cancelled order: all that was paid is owed back.
      balanceKop: -TOTAL_KOP,
    });
    // The parcel is still with the carrier — no unit came back.
    expect(await stockNow()).toBe(INITIAL_STOCK - ORDERED_QTY);

    const rows = await refusalRows(orderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      changeType: OrderHistoryChangeType.STATUS,
      fromStatus: OrderStatus.SHIPPED,
      toStatus: OrderStatus.CANCELLED,
      changedBy: userId,
    });
    // One move into CANCELLED, not two.
    expect(
      await prisma.orderStatusHistory.count({
        where: { orderId, toStatus: OrderStatus.CANCELLED },
      }),
    ).toBe(1);
  });

  // ─── (b) the balance follows what was actually paid ────────────────────────

  it('owes back exactly the prepaid part of a partly paid order', async () => {
    const PREPAID_KOP = 10_000;
    const orderId = await shippedOrder(PaymentMethod.BANK_TRANSFER, PREPAID_KOP);
    expect((await read(orderId)).balanceKop).toBe(TOTAL_KOP - PREPAID_KOP);

    await refuse(orderId);

    expect(await read(orderId)).toMatchObject({
      status: OrderStatus.CANCELLED,
      paidKop: PREPAID_KOP,
      refundedKop: 0,
      balanceKop: -PREPAID_KOP,
    });
  });

  it('owes nothing either way on an unpaid cash-on-delivery order', async () => {
    const orderId = await shippedOrder(PaymentMethod.ON_DELIVERY, 0);
    expect((await read(orderId)).balanceKop).toBe(TOTAL_KOP);

    await refuse(orderId);

    expect(await read(orderId)).toMatchObject({
      status: OrderStatus.CANCELLED,
      paidKop: 0,
      balanceKop: 0,
      refusalReason: OrderRefusalReason.NOT_PICKED_UP,
      refusalNote: null,
    });
    expect(await stockNow()).toBe(INITIAL_STOCK - ORDERED_QTY);
  });

  // ─── (c) the parcel comes back: «Посилку повернуто на склад» works as before ─

  it('lets the refused parcel be returned to stock exactly once when two calls race', async () => {
    const orderId = await shippedOrder(PaymentMethod.ON_DELIVERY, 0);
    await refuse(orderId);

    const results = await Promise.allSettled([
      repo.returnParcelToStock(orderId, userId),
      repo.returnParcelToStock(orderId, userId),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ParcelReturnRefusedError);
    expect(await stockNow()).toBe(INITIAL_STOCK);

    // The refusal stays on the row — it is the reason the order was cancelled.
    const after = await read(orderId);
    expect(after.restockedAt).not.toBeNull();
    expect(after.refusalReason).toBe(OrderRefusalReason.NOT_PICKED_UP);
  });

  // ─── (d) two operators click at once ───────────────────────────────────────

  it('lands one of two simultaneous refusals from the same version; the other is ORDER_STALE', async () => {
    const orderId = await shippedOrder(PaymentMethod.BANK_TRANSFER, TOTAL_KOP);
    const { updatedAt } = await read(orderId);

    const attempt = (reason: OrderRefusalReason) =>
      orders.refuseParcel(orderId, userId, { reason, expectedUpdatedAt: updatedAt }).then(
        () => ({ ok: true as const, reason }),
        (error: unknown) => ({ ok: false as const, reason, error }),
      );
    const results = await Promise.all([
      attempt(OrderRefusalReason.REFUSED_AT_PICKUP),
      attempt(OrderRefusalReason.NOT_PICKED_UP),
    ]);

    const won = results.filter((r) => r.ok);
    const lost = results.filter((r) => !r.ok);
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({ error: { response: { error: 'ORDER_STALE' } } });

    // The loser wrote nothing: one history row, and the winner's reason on the order.
    expect(await refusalRows(orderId)).toHaveLength(1);
    const after = await read(orderId);
    expect(after.refusalReason).toBe(won[0].reason);
    expect(after.balanceKop).toBe(-TOTAL_KOP);
  });

  // The service checks the version before the write, so in the test above either
  // check may stop the loser. Here both writes go straight to the repository: only
  // the guard inside the transaction is left to stop the second one.
  it('lets the status write itself stop the second refusal from the same version', async () => {
    const orderId = await shippedOrder(PaymentMethod.ON_DELIVERY, 0);
    const { updatedAt, paymentStatus } = await read(orderId);

    const write = (reason: OrderRefusalReason) =>
      repo.updateStatus(
        orderId,
        OrderStatus.SHIPPED,
        OrderStatus.CANCELLED,
        paymentStatus,
        userId,
        {
          expectedUpdatedAt: updatedAt,
          note: OrderHistoryNote.PARCEL_REFUSED,
          refusal: { reason, note: null },
        },
      );
    const results = await Promise.allSettled([
      write(OrderRefusalReason.REFUSED_AT_PICKUP),
      write(OrderRefusalReason.NOT_PICKED_UP),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({ response: { error: 'ORDER_STALE' } });
    expect(await refusalRows(orderId)).toHaveLength(1);
  });

  // ─── (e)the order comes back to life ──────────────────────────────────────

  it('clears the refusal when the order is revived before the parcel came back', async () => {
    const orderId = await shippedOrder(PaymentMethod.ON_DELIVERY, 0);
    await refuse(orderId, OrderRefusalReason.NOT_PICKED_UP, 'Просив переслати ще раз');

    await orders.updateStatus(orderId, OrderStatus.PROCESSING, userId, {
      expectedUpdatedAt: (await read(orderId)).updatedAt,
    });

    expect(await read(orderId)).toMatchObject({
      status: OrderStatus.PROCESSING,
      refusalReason: null,
      refusalNote: null,
    });
  });

  it('clears the refusal when the order is revived after the parcel was returned to stock', async () => {
    const orderId = await shippedOrder(PaymentMethod.ON_DELIVERY, 0);
    await refuse(orderId, OrderRefusalReason.REFUSED_AT_PICKUP, 'Передумав');
    await repo.returnParcelToStock(orderId, userId);
    expect(await stockNow()).toBe(INITIAL_STOCK);

    // `restockedAt` is set, so this is the re-reserving revive.
    await orders.updateStatus(orderId, OrderStatus.CONFIRMED, userId, {
      expectedUpdatedAt: (await read(orderId)).updatedAt,
    });

    expect(await read(orderId)).toMatchObject({
      status: OrderStatus.CONFIRMED,
      restockedAt: null,
      refusalReason: null,
      refusalNote: null,
    });
    expect(await stockNow()).toBe(INITIAL_STOCK - ORDERED_QTY);
  });

  // ─── the rule holds at the door ────────────────────────────────────────────

  it('refuses a delivered order with ORDER_NOT_SHIPPED and writes nothing', async () => {
    const orderId = await shippedOrder(PaymentMethod.ON_DELIVERY, 0);
    await prisma.order.update({ where: { id: orderId }, data: { status: OrderStatus.DELIVERED } });

    await expect(refuse(orderId)).rejects.toMatchObject({
      response: { error: 'ORDER_NOT_SHIPPED' },
    });

    expect(await read(orderId)).toMatchObject({
      status: OrderStatus.DELIVERED,
      refusalReason: null,
    });
    expect(await refusalRows(orderId)).toHaveLength(0);
  });
});
