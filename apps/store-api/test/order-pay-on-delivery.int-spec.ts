import { ConfigModule, ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';
import { Test, TestingModule } from '@nestjs/testing';
import {
  NotificationChannel,
  OrderHistoryNote,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentMethod,
  PaymentStatus,
  type Prisma,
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
import type { ShopNewOrderPayload } from '../src/notification/shop-notification.types';
import { NotificationOutboxService } from '../src/notification-outbox/notification-outbox.service';
import { OrderLookupRepository } from '../src/order/order-lookup.repository';
import { OrderMoneyRepository } from '../src/order/order-money.repository';
import { OrderRepository } from '../src/order/order.repository';
import { OrderService } from '../src/order/order.service';
import { PaymentReconcileWorker } from '../src/payment/payment-reconcile.worker';
import { PAYMENT_CLOCK, type Clock } from '../src/payment/payment.clock';
import { PAYMENT_PROVIDER, type PaymentProvider } from '../src/payment/payment.port';
import { PaymentRepository } from '../src/payment/payment.repository';
import { PaymentService } from '../src/payment/payment.service';
import { PaymentOutcome, type PaymentEventInput } from '../src/payment/payment.types';
import { PrismaService } from '../src/prisma';
import { ProductIndexer } from '../src/search/product-indexer';
import { UserRepository } from '../src/user';

/**
 * «Оплачу при отриманні» (TASK-2083) against a REAL Postgres.
 *
 * An unpaid card order, before its reservation deadline, is switched by its
 * customer to cash on delivery: the method changes, the deadline is lifted, open
 * attempts expire, one history row and one shop ping are written — all in the
 * order's transaction, under the order-row lock, so the reservation worker's
 * cancel and the switch can never both win.
 *
 * Requires an isolated `*_test` database (setup-int.ts forces DATABASE_URL).
 */
describe('Switch an unpaid card order to pay on delivery (integration, TASK-2083)', () => {
  let prisma: PrismaService;
  let payments: PaymentService;
  let orders: OrderService;
  let paymentRepository: PaymentRepository;
  let orderRepository: OrderRepository;

  const provider = {
    key: 'liqpay',
    isConfigured: () => true,
    refund: jest.fn(),
    fetchStatus: jest.fn().mockResolvedValue(null),
    parseCallback: jest.fn(),
    createCheckout: jest.fn(),
  };
  const mailOutbox = { enqueueOrderPaymentExpired: jest.fn().mockResolvedValue(undefined) };
  const logger = {
    setContext: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const clock: Clock = { now: () => new Date() };

  // The real notifier resolves the shop's chats first; this one queues exactly
  // one row through the caller's `tx`, so a rolled-back switch leaves none.
  const chat = `pod-2083-${randomUUID().slice(0, 8)}`;
  const shopNotifier = {
    enqueueNewOrder: jest.fn(async (order: ShopNewOrderPayload, tx: Prisma.TransactionClient) => {
      await tx.notificationOutbox.create({
        data: {
          type: 'shop-new-order',
          channel: NotificationChannel.TELEGRAM,
          recipientAddress: chat,
          payload: { orderId: order.orderId, paymentMethod: order.paymentMethod },
        },
      });
      return 1;
    }),
  };

  const INITIAL_STOCK = 50;
  const ORDERED_QTY = 3;
  const TOTAL = 300;
  const HOLD_MS = 30 * 60_000;

  let userId = '';
  let categoryId = '';
  let productId = '';

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [
        PrismaService,
        PaymentRepository,
        PaymentService,
        OrderRepository,
        OrderMoneyRepository,
        OrderService,
        { provide: PAYMENT_PROVIDER, useValue: provider },
        { provide: PAYMENT_CLOCK, useValue: clock },
        { provide: CartService, useValue: {} },
        { provide: UserRepository, useValue: { findById: jest.fn().mockResolvedValue(null) } },
        { provide: NotificationOutboxService, useValue: mailOutbox },
        { provide: DeliveryService, useValue: {} },
        { provide: DiscountService, useValue: {} },
        { provide: AddonApplicabilityResolver, useValue: {} },
        { provide: OrderLookupRepository, useValue: {} },
        { provide: ShopNotifier, useValue: shopNotifier },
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
    payments = moduleRef.get(PaymentService);
    orders = moduleRef.get(OrderService);
    paymentRepository = moduleRef.get(PaymentRepository);
    orderRepository = moduleRef.get(OrderRepository);
    await prisma.$connect();
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.notificationOutbox.deleteMany({ where: { recipientAddress: chat } });
      await prisma.$disconnect();
    }
  });

  beforeEach(async () => {
    shopNotifier.enqueueNewOrder.mockClear();
    const suffix = randomUUID().slice(0, 8);
    const category = await prisma.category.create({
      data: { name: `pod-cat-${suffix}`, slug: `pod-cat-${suffix}` },
    });
    categoryId = category.id;
    const product = await prisma.product.create({
      data: {
        name: `pod-prod-${suffix}`,
        slug: `pod-prod-${suffix}`,
        price: 100,
        stock: INITIAL_STOCK,
        categoryId,
      },
    });
    productId = product.id;
    const user = await prisma.user.create({
      data: { email: `pod-${suffix}@test.local`, passwordHash: 'x' },
    });
    userId = user.id;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (!prisma) return;
    if (userId) {
      await prisma.paymentEvent.deleteMany({ where: { payment: { order: { userId } } } });
      await prisma.orderMoneyEntry.deleteMany({ where: { order: { userId } } });
      await prisma.payment.deleteMany({ where: { order: { userId } } });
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

  /** A card order holding its units; the deadline is `deadlineOffsetMs` from now. */
  async function placeOrder(deadlineOffsetMs = HOLD_MS): Promise<string> {
    const order = await prisma.order.create({
      data: {
        userId,
        status: OrderStatus.PENDING,
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.ONLINE,
        reservationExpiresAt: new Date(Date.now() + deadlineOffsetMs),
        subtotal: TOTAL,
        total: TOTAL,
        shippingCost: 0,
        balanceKop: TOTAL * 100,
        shippingAddress: { city: 'Київ', warehouse: '1', firstName: 'Олена' },
        items: { create: [{ productId, quantity: ORDERED_QTY, price: 100 }] },
      },
    });
    // Mirror the reservation createFromCart makes.
    await prisma.product.update({
      where: { id: productId },
      data: { stock: { decrement: ORDERED_QTY } },
    });
    return order.id;
  }

  async function openAttempt(orderId: string): Promise<string> {
    const payment = await prisma.payment.create({
      data: { orderId, provider: 'liqpay', amount: TOTAL, currency: 'UAH' },
    });
    return payment.id;
  }

  const event = (
    paymentId: string,
    outcome: PaymentOutcome,
    providerStatus: string,
  ): PaymentEventInput => ({
    paymentId,
    providerStatus,
    providerPaymentId: `lp-${paymentId.slice(0, 8)}`,
    outcome,
    amount: `${TOTAL}.00`,
    currency: 'UAH',
    payload: { status: providerStatus },
  });

  /** LiqPay refused the card: attempt FAILED, order FAILED by the ledger recompute. */
  async function refuseCard(orderId: string): Promise<string> {
    const paymentId = await openAttempt(orderId);
    await payments.applyEvent(event(paymentId, PaymentOutcome.FAILED, 'failure'));
    return paymentId;
  }

  const orderNow = (orderId: string) => prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const stockNow = async () =>
    (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stock;
  const attemptStatus = async (paymentId: string) =>
    (await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status;
  const choiceRows = (orderId: string) =>
    prisma.orderStatusHistory.findMany({
      where: { orderId, note: OrderHistoryNote.PAY_ON_DELIVERY_CHOSEN },
    });
  const pings = (orderId: string) =>
    prisma.notificationOutbox.findMany({
      where: {
        recipientAddress: chat,
        type: 'shop-new-order',
        payload: { path: ['orderId'], equals: orderId },
      },
    });

  /** A clock just past a fresh order's deadline. */
  const pastDeadline: Clock = { now: () => new Date(Date.now() + HOLD_MS + 60_000) };
  const dueIds = async () =>
    (await paymentRepository.findExpiredReservations(pastDeadline.now(), 10_000)).map((o) => o.id);

  function buildWorker(workerClock: Clock): PaymentReconcileWorker {
    const values: Record<string, string> = { ORDER_RESERVATION_EXPIRY: 'cancel' };
    const config = { get: (key: string, def?: unknown) => values[key] ?? def };
    return new PaymentReconcileWorker(
      paymentRepository,
      payments,
      provider as unknown as PaymentProvider,
      orders,
      config as unknown as ConfigService,
      {} as SchedulerRegistry,
      workerClock,
      logger as unknown as PinoLogger,
    );
  }

  // ─── The switch ────────────────────────────────────────────────────────────

  describe('after a refused card, before the deadline', () => {
    it('makes the order cash on delivery with no deadline, PENDING payment, one note row, one ping', async () => {
      const orderId = await placeOrder();
      const refused = await refuseCard(orderId);
      expect((await orderNow(orderId)).paymentStatus).toBe(PaymentStatus.FAILED);

      const result = await orders.switchToPayOnDelivery(userId, orderId);

      const order = await orderNow(orderId);
      expect(order.paymentMethod).toBe(PaymentMethod.ON_DELIVERY);
      expect(order.reservationExpiresAt).toBeNull();
      // Decision 3: the newest attempt is still the refused one, and it no longer
      // labels a cash-on-delivery order «Оплата не пройшла».
      expect(order.paymentStatus).toBe(PaymentStatus.PENDING);
      expect(order.status).toBe(OrderStatus.PENDING);
      expect(await attemptStatus(refused)).toBe(PaymentAttemptStatus.FAILED);
      expect(await stockNow()).toBe(INITIAL_STOCK - ORDERED_QTY);

      const rows = await choiceRows(orderId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        fromStatus: OrderStatus.PENDING,
        toStatus: OrderStatus.PENDING,
        changedBy: userId,
      });

      const queued = await pings(orderId);
      expect(queued).toHaveLength(1);
      expect(queued[0].payload).toMatchObject({ paymentMethod: PaymentMethod.ON_DELIVERY });

      expect(result.paymentMethod).toBe(PaymentMethod.ON_DELIVERY);
      expect(result.paymentStatus).toBe(PaymentStatus.PENDING);
    });

    it('expires the open attempt and leaves the refused one FAILED', async () => {
      const orderId = await placeOrder();
      const refused = await refuseCard(orderId);
      const open = await openAttempt(orderId);

      await orders.switchToPayOnDelivery(userId, orderId);

      expect(await attemptStatus(refused)).toBe(PaymentAttemptStatus.FAILED);
      expect(await attemptStatus(open)).toBe(PaymentAttemptStatus.EXPIRED);
      expect((await orderNow(orderId)).paymentStatus).toBe(PaymentStatus.PENDING);
    });

    it('is out of the reservation worker’s reach afterwards', async () => {
      const orderId = await placeOrder();
      await refuseCard(orderId);
      expect(await dueIds()).toContain(orderId);

      await orders.switchToPayOnDelivery(userId, orderId);

      expect(await dueIds()).not.toContain(orderId);
      await buildWorker(pastDeadline).tick();
      const order = await orderNow(orderId);
      expect(order.status).toBe(OrderStatus.PENDING);
      expect(await stockNow()).toBe(INITIAL_STOCK - ORDERED_QTY);
    });

    it('refuses a second switch (the order is no longer a card order) and pings once', async () => {
      const orderId = await placeOrder();
      await refuseCard(orderId);
      await orders.switchToPayOnDelivery(userId, orderId);

      await expect(orders.switchToPayOnDelivery(userId, orderId)).rejects.toMatchObject({
        status: 409,
        response: { error: 'PAY_ON_DELIVERY_NOT_ONLINE' },
      });
      expect(await choiceRows(orderId)).toHaveLength(1);
      expect(await pings(orderId)).toHaveLength(1);
    });
  });

  describe('after the deadline', () => {
    it('answers 409 PAY_ON_DELIVERY_DEADLINE_PASSED and changes nothing', async () => {
      const orderId = await placeOrder(-60_000);
      const refused = await refuseCard(orderId);
      const open = await openAttempt(orderId);
      const before = await orderNow(orderId);

      await expect(orders.switchToPayOnDelivery(userId, orderId)).rejects.toMatchObject({
        status: 409,
        response: { error: 'PAY_ON_DELIVERY_DEADLINE_PASSED' },
      });

      const after = await orderNow(orderId);
      expect(after.paymentMethod).toBe(PaymentMethod.ONLINE);
      expect(after.reservationExpiresAt).toEqual(before.reservationExpiresAt);
      expect(after.paymentStatus).toBe(before.paymentStatus);
      expect(after.updatedAt).toEqual(before.updatedAt);
      expect(await attemptStatus(refused)).toBe(PaymentAttemptStatus.FAILED);
      expect(await attemptStatus(open)).toBe(PaymentAttemptStatus.PENDING);
      expect(await choiceRows(orderId)).toHaveLength(0);
      expect(await pings(orderId)).toHaveLength(0);
    });
  });

  // ─── The switch against the reservation worker ─────────────────────────────

  describe('against the worker’s cancel-on-expiry', () => {
    it('a switch that commits between the worker’s read and its cancel wins; the cancel does nothing', async () => {
      const orderId = await placeOrder();
      await refuseCard(orderId);
      const read = paymentRepository.findExpiredReservations.bind(paymentRepository);
      jest
        .spyOn(paymentRepository, 'findExpiredReservations')
        .mockImplementationOnce(async (now, limit) => {
          const due = await read(now, limit);
          await orders.switchToPayOnDelivery(userId, orderId);
          return due;
        });

      await buildWorker(pastDeadline).tick();

      const order = await orderNow(orderId);
      expect(order.status).toBe(OrderStatus.PENDING);
      expect(order.paymentMethod).toBe(PaymentMethod.ON_DELIVERY);
      expect(await stockNow()).toBe(INITIAL_STOCK - ORDERED_QTY);
      expect(await choiceRows(orderId)).toHaveLength(1);
    });

    it('run concurrently, exactly one of the two wins every round and the stock agrees', async () => {
      let held = 0;
      for (let round = 0; round < 5; round += 1) {
        const orderId = await placeOrder();
        await refuseCard(orderId);
        held += ORDERED_QTY;

        const [switched] = await Promise.allSettled([
          orders.switchToPayOnDelivery(userId, orderId),
          buildWorker(pastDeadline).tick(),
        ]);

        const order = await orderNow(orderId);
        const cancelled = order.status === OrderStatus.CANCELLED;
        const onDelivery = order.paymentMethod === PaymentMethod.ON_DELIVERY;
        expect(cancelled !== onDelivery).toBe(true);
        if (cancelled) {
          expect(switched.status).toBe('rejected');
          expect(await choiceRows(orderId)).toHaveLength(0);
          expect(await pings(orderId)).toHaveLength(0);
          held -= ORDERED_QTY;
        } else {
          expect(switched.status).toBe('fulfilled');
          expect(order.status).toBe(OrderStatus.PENDING);
          expect(await choiceRows(orderId)).toHaveLength(1);
        }
        expect(await stockNow()).toBe(INITIAL_STOCK - held);
      }
    });
  });

  // ─── A late LiqPay success ─────────────────────────────────────────────────

  describe('a LiqPay success on the expired attempt after the switch', () => {
    it('records the money (never lost) and does not ping the shop a second time', async () => {
      const orderId = await placeOrder();
      const open = await openAttempt(orderId);
      await orders.switchToPayOnDelivery(userId, orderId);
      expect(await attemptStatus(open)).toBe(PaymentAttemptStatus.EXPIRED);

      await payments.applyEvent(event(open, PaymentOutcome.SUCCEEDED, 'success'));

      const order = await orderNow(orderId);
      expect(order.paidKop).toBe(TOTAL * 100);
      expect(order.paymentStatus).toBe(PaymentStatus.PAID);
      expect(await pings(orderId)).toHaveLength(1);
    });

    it('does not ping twice when the switch commits between the callback’s read and its write', async () => {
      const orderId = await placeOrder();
      const open = await openAttempt(orderId);
      const read = orderRepository.findPaymentWithOrder.bind(orderRepository);
      jest.spyOn(orderRepository, 'findPaymentWithOrder').mockImplementationOnce(async (id) => {
        const row = await read(id);
        await orders.switchToPayOnDelivery(userId, orderId);
        return row;
      });

      await payments.applyEvent(event(open, PaymentOutcome.SUCCEEDED, 'success'));

      const order = await orderNow(orderId);
      expect(order.paymentMethod).toBe(PaymentMethod.ON_DELIVERY);
      expect(order.paidKop).toBe(TOTAL * 100);
      expect(await pings(orderId)).toHaveLength(1);
    });
  });
});
