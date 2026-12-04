import { ConfigModule, ConfigService } from '@nestjs/config';
import type { SchedulerRegistry } from '@nestjs/schedule';
import { Test, TestingModule } from '@nestjs/testing';
import { OrderStatus, PaymentAttemptStatus, PaymentMethod, PaymentStatus } from '@prisma/client';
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
 * A refused card and the reservation deadline (TASK-2081) against a REAL Postgres.
 *
 * LiqPay `failure`/`error`/`expired` mark the attempt FAILED and the ledger
 * recompute derives `order.paymentStatus = FAILED`. Before TASK-2081 the expiry
 * selection only knew PENDING, so such an order kept its stock forever and the
 * customer never got the «оплату не отримано» letter. The FAILED status here is
 * produced the real way — a `failure` event through PaymentService →
 * OrderService → the ledger — never written by hand.
 *
 * Requires an isolated `*_test` database (setup-int.ts forces DATABASE_URL).
 */
describe('Reservation expiry of a refused online payment (integration, TASK-2081)', () => {
  let prisma: PrismaService;
  let payments: PaymentService;
  let orders: OrderService;
  let paymentRepository: PaymentRepository;

  const provider = {
    key: 'liqpay',
    isConfigured: () => true,
    refund: jest.fn(),
    // The worker polls PENDING attempts first: "no answer" leaves them alone.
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

  const INITIAL_STOCK = 10;
  const ORDERED_QTY = 3;
  const TOTAL = 300;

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
        { provide: ShopNotifier, useValue: { enqueueNewOrder: jest.fn().mockResolvedValue(0) } },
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
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  beforeEach(async () => {
    mailOutbox.enqueueOrderPaymentExpired.mockClear();
    const suffix = randomUUID().slice(0, 8);
    const category = await prisma.category.create({
      data: { name: `exp-cat-${suffix}`, slug: `exp-cat-${suffix}` },
    });
    categoryId = category.id;
    const product = await prisma.product.create({
      data: {
        name: `exp-prod-${suffix}`,
        slug: `exp-prod-${suffix}`,
        price: 100,
        stock: INITIAL_STOCK,
        categoryId,
      },
    });
    productId = product.id;
    const user = await prisma.user.create({
      data: { email: `expiry-${suffix}@test.local`, passwordHash: 'x' },
    });
    userId = user.id;
  });

  afterEach(async () => {
    // Scoped to THIS test's rows — never an unset id (Prisma drops `undefined`).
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
  async function placeOrder(
    options: { deadlineOffsetMs?: number | null; paymentMethod?: PaymentMethod } = {},
  ): Promise<string> {
    const { deadlineOffsetMs = -5 * 60_000, paymentMethod = PaymentMethod.ONLINE } = options;
    const order = await prisma.order.create({
      data: {
        userId,
        status: OrderStatus.PENDING,
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod,
        reservationExpiresAt:
          deadlineOffsetMs === null ? null : new Date(Date.now() + deadlineOffsetMs),
        subtotal: TOTAL,
        total: TOTAL,
        shippingCost: 0,
        balanceKop: TOTAL * 100,
        shippingAddress: { city: 'Київ', warehouse: '1' },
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

  /** Every due id — a large limit so rows left by other suites cannot crowd ours out. */
  const dueIds = async () =>
    (await paymentRepository.findExpiredReservations(new Date(), 10_000)).map((o) => o.id);

  function buildWorker(expiry: 'cancel' | 'release'): PaymentReconcileWorker {
    const values: Record<string, string> = { ORDER_RESERVATION_EXPIRY: expiry };
    const config = { get: (key: string, def?: unknown) => values[key] ?? def };
    return new PaymentReconcileWorker(
      paymentRepository,
      payments,
      provider as unknown as PaymentProvider,
      orders,
      config as unknown as ConfigService,
      {} as SchedulerRegistry,
      clock,
      logger as unknown as PinoLogger,
    );
  }

  // ─── The selection ─────────────────────────────────────────────────────────

  describe('PaymentRepository.findExpiredReservations', () => {
    it('returns an overdue order whose card was refused (paymentStatus FAILED)', async () => {
      const orderId = await placeOrder();
      await refuseCard(orderId);
      // The precondition is the real derivation, not a hand-set column.
      expect((await orderNow(orderId)).paymentStatus).toBe(PaymentStatus.FAILED);

      expect(await dueIds()).toContain(orderId);
    });

    it('still returns an overdue order that is simply unpaid (PENDING)', async () => {
      const orderId = await placeOrder();
      await openAttempt(orderId);

      expect(await dueIds()).toContain(orderId);
    });

    it('does not return a refused order whose deadline has not passed yet', async () => {
      const orderId = await placeOrder({ deadlineOffsetMs: 30 * 60_000 });
      await refuseCard(orderId);

      expect(await dueIds()).not.toContain(orderId);
    });

    it('does not return a PAID order, even with a deadline left in the past', async () => {
      const orderId = await placeOrder();
      const paymentId = await openAttempt(orderId);
      await payments.applyEvent(event(paymentId, PaymentOutcome.SUCCEEDED, 'success'));
      // Success lifts the deadline; put one back so only the payment filter decides.
      await prisma.order.update({
        where: { id: orderId },
        data: { reservationExpiresAt: new Date(Date.now() - 60_000) },
      });
      expect((await orderNow(orderId)).paymentStatus).toBe(PaymentStatus.PAID);

      expect(await dueIds()).not.toContain(orderId);
    });

    it('does not return a cash-on-delivery order (no deadline)', async () => {
      const orderId = await placeOrder({
        deadlineOffsetMs: null,
        paymentMethod: PaymentMethod.ON_DELIVERY,
      });

      expect(await dueIds()).not.toContain(orderId);
    });
  });

  describe('PaymentRepository.markExpiredByOrderId', () => {
    it('expires the open attempt and leaves the refused one FAILED', async () => {
      const orderId = await placeOrder();
      const refused = await refuseCard(orderId);
      const open = await openAttempt(orderId);

      await expect(paymentRepository.markExpiredByOrderId(orderId)).resolves.toBe(1);

      // The bank's refusal stays true in the history.
      expect(await attemptStatus(refused)).toBe(PaymentAttemptStatus.FAILED);
      expect(await attemptStatus(open)).toBe(PaymentAttemptStatus.EXPIRED);
    });
  });

  // ─── The worker, end to end ─────────────────────────────────────────────────

  describe('reconcile worker tick on an overdue refused order', () => {
    it('ORDER_RESERVATION_EXPIRY=cancel: cancels it, returns the stock once, sends one letter', async () => {
      const orderId = await placeOrder();
      const refused = await refuseCard(orderId);
      const worker = buildWorker('cancel');

      await worker.tick();
      await worker.tick();

      const order = await orderNow(orderId);
      expect(order.status).toBe(OrderStatus.CANCELLED);
      expect(await stockNow()).toBe(INITIAL_STOCK);
      expect(await attemptStatus(refused)).toBe(PaymentAttemptStatus.FAILED);
      const letters = mailOutbox.enqueueOrderPaymentExpired.mock.calls.filter(
        ([notice]) => notice.order.id === orderId,
      );
      expect(letters).toHaveLength(1);
    });

    it('ORDER_RESERVATION_EXPIRY=release: gives the stock back once and lifts the deadline', async () => {
      const orderId = await placeOrder();
      await refuseCard(orderId);
      const worker = buildWorker('release');

      await worker.tick();
      await worker.tick();

      const order = await orderNow(orderId);
      expect(order.status).toBe(OrderStatus.PENDING);
      expect(order.paymentStatus).toBe(PaymentStatus.FAILED);
      expect(order.restockedAt).not.toBeNull();
      expect(order.reservationExpiresAt).toBeNull();
      expect(await stockNow()).toBe(INITIAL_STOCK);
      expect(
        mailOutbox.enqueueOrderPaymentExpired.mock.calls.some(
          ([notice]) => notice.order.id === orderId,
        ),
      ).toBe(false);
    });
  });

  // ─── A retry after the deadline ─────────────────────────────────────────────

  describe('PaymentService.createCheckout', () => {
    it('opens no attempt for an overdue refused order', async () => {
      const orderId = await placeOrder();
      await refuseCard(orderId);
      const order = await orders.getOrder(userId, orderId);
      const before = await prisma.payment.count({ where: { orderId } });

      await expect(payments.createCheckout(order)).rejects.toMatchObject({
        status: 409,
        response: { error: 'PAYMENT_CHECKOUT_RESERVATION_EXPIRED' },
      });

      expect(await prisma.payment.count({ where: { orderId } })).toBe(before);
      expect(provider.createCheckout).not.toHaveBeenCalled();
    });
  });
});
