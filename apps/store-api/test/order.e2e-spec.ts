import { Test, TestingModule } from '@nestjs/testing';
import { ConflictException, INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule, ThrottlerStorage } from '@nestjs/throttler';
import { JwtService } from '@nestjs/jwt';
import {
  OrderStatus,
  PaymentStatus,
  PaymentMethod,
  OrderHistoryChangeType,
  OrderHistoryNote,
  OrderRefusalReason,
  Prisma,
} from '@prisma/client';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from '../src/app.module';
import { AuthRepository } from '../src/auth/auth.repository';
import { UserRepository } from '../src/user/user.repository';
import { CartRepository, CartWithItems } from '../src/cart/cart.repository';
import { createCartRepositoryMock } from './cart-repository.mock';
import { OrderRepository } from '../src/order/order.repository';
import { OrderLookupRepository } from '../src/order/order-lookup.repository';
// TASK-425: the export's row cap, asserted rather than restated as a literal.
import { ORDER_EXPORT_MAX_ROWS } from '../src/order/order.service';
import { DiscountRepository } from '../src/discount/discount.repository';
import { MailService } from '../src/mail/mail.service';
import { NotificationOutboxService } from '../src/notification-outbox';
import { ShopNotifier } from '../src/notification/shop-notifier.service';
import { NovaPoshtaClient } from '../src/delivery';
import {
  OrderBalanceChangeUnconfirmedException,
  orderPaymentInProgressError,
  orderPriceChangeForbiddenError,
  stockTakenByRaceError,
} from '../src/order/order.errors';
import type { OrderWithItems } from '../src/order/order.types';
import { PrismaService } from '../src/prisma';
import { PermissionRepository } from '../src/auth/permissions';
import { createPermissionRepositoryMock } from './permission-repository.mock';
import { ParcelReturnRefusedError, PayOnDeliveryRefusedError } from '../src/order/order.errors';
import { HttpExceptionFilter } from '../src/common/filters';
import { createGlobalValidationPipe } from '../src/common/pipes';

/**
 * E2E tests for the Order module.
 *
 * Order endpoints are protected by JwtAuthGuard, so every request mints a JWT
 * directly via JwtService (bypassing the rate-limited auth endpoints) and sets
 * an `Authorization: Bearer` header. OrderRepository and CartRepository — the
 * clean-architecture boundary — are mocked, so no real database is needed.
 * AuthRepository, UserRepository, and PrismaService are also mocked to let
 * AppModule bootstrap without a DB.
 *
 * Rate limiting is disabled by replacing the throttler's STORAGE, not its guard —
 * see the override below for why the guard-shaped spellings silently do nothing.
 */

describe('OrderController (e2e)', () => {
  let app: INestApplication;
  let jwtService: JwtService;

  const orderRepositoryMock = {
    createFromCart: jest.fn(),
    findByUserId: jest.fn(),
    findAll: jest.fn(),
    findById: jest.fn(),
    findByIdForAdmin: jest.fn(),
    updateStatus: jest.fn(),
    cancelAndRestock: jest.fn(),
    reviveAndReserve: jest.fn(),
    findHistoryByOrderId: jest.fn(),
    // TASK-338: guest order access by emailed token, and claiming on registration.
    findByAccessTokenHash: jest.fn(),
    claimGuestOrders: jest.fn(),
    // TASK-2010: the one-click account from the guest success page.
    assignGuestOrderToNewAccount: jest.fn(),
    // TASK-341 / TASK-426: the operator-created ("phone") order, and the
    // tracking-number / internal-notes write beside it.
    findOrderableProducts: jest.fn(),
    createManual: jest.fn(),
    updateDetails: jest.fn(),
    // TASK-425: the CSV export reads a slim, unpaginated row set of its own.
    findAllForExport: jest.fn(),
    // TASK-484 / TASK-623: the operator re-issues a buyer link.
    rotateAccessToken: jest.fn(),
    // TASK-335: who the «відправлено» letter goes to.
    findRecipient: jest.fn(),
    // TASK-2048: «Створити копію».
    findCopySource: jest.fn(),
    createManualCopy: jest.fn(),
    // TASK-2575: «Посилку повернуто на склад» and the detail's canReturnParcel.
    returnParcelToStock: jest.fn(),
    readParcelReturnFacts: jest.fn(),
    // TASK-2083: «Оплачу при отриманні».
    switchToPayOnDelivery: jest.fn(),
  };

  // TASK-2575: kept in a variable so a test can grant a staff member orders:write.
  // A plain object, so the suite's resetAllMocks does not wipe it.
  const permissionRepositoryMock = createPermissionRepositoryMock();

  // TASK-483: the public "check my order" form has its own narrow repository, so
  // the wide order read can never leak into it. Mocked separately for the same
  // reason it exists separately.
  const orderLookupRepositoryMock = {
    findByNumberAndPhone: jest.fn(),
  };

  // TASK-079: DiscountRepository is mocked so the order-with-discount path can
  // recompute a code without a real DB. createFromCart itself is mocked, so the
  // redeem closure is not invoked here (the redeem-in-transaction path is
  // covered by the order.service unit spec + the integration runner).
  const discountRepositoryMock = {
    findByCode: jest.fn(),
    findById: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    softDeactivate: jest.fn(),
    countUserRedemptions: jest.fn(),
    tryIncrementRedeemed: jest.fn(),
    createRedemption: jest.fn(),
  };

  const cartRepositoryMock = createCartRepositoryMock();

  const authRepositoryMock = {
    findByEmail: jest.fn(),
    findById: jest.fn(),
    createUser: jest.fn(),
    findRefreshToken: jest.fn(),
    saveRefreshToken: jest.fn(),
    revokeToken: jest.fn(),
    revokeAllUserTokens: jest.fn(),
    // TASK-2010: the checkout sign-up writes the account and its setup link.
    createPasswordlessUser: jest.fn(),
    saveEmailVerificationToken: jest.fn(),
    // TASK-2010 review: one setup letter per address per hour.
    hasRecentUnusedEmailToken: jest.fn(),
  };

  const userRepositoryMock = {
    findById: jest.fn(),
    findByEmail: jest.fn(),
    findAll: jest.fn(),
    update: jest.fn(),
    deactivate: jest.fn(),
    activate: jest.fn(),
  };

  // MailService is mocked so nothing ever attempts a real SMTP connection.
  const mailServiceMock = {
    sendOrderConfirmation: jest.fn().mockResolvedValue(undefined),
    sendOrderConfirmationPayload: jest.fn().mockResolvedValue(undefined),
    isEnabled: jest.fn().mockReturnValue(false),
  };

  // TASK-103-F: order creation enqueues the confirmation email into the mail
  // outbox (inside the order transaction) instead of sending synchronously.
  // Mock the outbox service so the assertion targets the enqueue, and stub
  // dispatchDue so a stray worker tick is a harmless no-op.
  const mailOutboxServiceMock = {
    enqueueOrderConfirmation: jest.fn().mockResolvedValue(undefined),
    // TASK-335: the «відправлено» letter.
    enqueueOrderShipped: jest.fn(),
    dispatchDue: jest.fn().mockResolvedValue({ sent: 0, retried: 0, failed: 0 }),
    // TASK-2010: «Задайте пароль».
    enqueueAccountSetup: jest.fn(),
    // TASK-2048: «Замовлення #старе замінено на #нове».
    enqueueOrderReplaced: jest.fn(),
  };

  const prismaServiceMock = {
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    // The add-on applicability resolver (TASK-174) runs on every cart read via the
    // real CategoryRepository / AddonServiceRepository. No add-on services exist in
    // this suite's fixture, so every lookup answers empty — the resolver must yield
    // an empty set, not blow up on a missing mock member.
    $queryRaw: jest.fn().mockResolvedValue([]),
    addonService: { findMany: jest.fn().mockResolvedValue([]) },
    categoryAddonTemplate: { findMany: jest.fn().mockResolvedValue([]) },
    addonServiceDelta: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findUnique: jest.fn(), create: jest.fn() },
    refreshToken: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    // TASK-643: DeliveryService is REAL here, so checkout reads the delivery
    // settings singleton and, for PICKUP, the point through these.
    deliverySetting: { findUnique: jest.fn() },
    pickupPoint: { findMany: jest.fn(), findFirst: jest.fn() },
    // TASK-680: «відправлено» picks the buyer's chats and queues their rows on
    // the base client — after the shipment committed, like the letter.
    notificationBinding: { findMany: jest.fn() },
    notificationOutbox: { create: jest.fn() },
  };

  // TASK-643: the Nova Poshta client is the network edge — mocked like
  // delivery.e2e does, so the NP branch of checkout runs through the REAL
  // DeliveryService (origin resolution, caching, 2dp mapping).
  const NP_COST = 65;
  const novaPoshtaClientMock = {
    isConfigured: jest.fn(),
    searchCities: jest.fn(),
    searchWarehouses: jest.fn(),
    estimateShipping: jest.fn(),
  };

  // ─── Test data ──────────────────────────────────────────────────────────────

  const userA = { id: 'user-a-e2e-1', role: 'CUSTOMER' as const };
  const userB = { id: 'user-b-e2e-1', role: 'CUSTOMER' as const };
  const admin = { id: 'admin-e2e-1', role: 'ADMIN' as const };

  const validAddress = {
    firstName: 'Olena',
    lastName: 'Shevchenko',
    phone: '+380501234567',
    address1: 'Нова Пошта, відділення №12',
    city: 'Kyiv',
    country: 'UA',
  };

  const cartItem: CartWithItems['items'][number] = {
    id: 'cart-item-e2e-1',
    productId: 'prod-e2e-1',
    quantity: 2,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    addons: [],
    product: {
      id: 'prod-e2e-1',
      name: 'iPhone 15 Pro Case',
      slug: 'iphone-15-pro-case',
      price: { toString: () => '29.99' },
      compareAtPrice: null,
      stock: 50,
      isActive: true,
      categoryId: 'cat-e2e-1',
      // TASK-297: checkout re-checks the owning category's status, so the cart
      // fixture must carry it (mirrors CART_ITEMS_INCLUDE's category select).
      category: { isActive: true, ancestorsActive: true },
      // Match the CartWithItems contract: CART_ITEMS_INCLUDE always selects
      // product.images, so the cart fixture must carry it too.
      images: [],
    },
  };

  const makeCart = (userId: string, items: CartWithItems['items'] = [cartItem]): CartWithItems => ({
    id: 'cart-e2e-1',
    userId,
    token: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    items,
  });

  // Primary-image URL the order line should surface — mirrors the `images`
  // relation that `ORDERS_INCLUDE` always selects (isPrimary-first, take: 1).
  const ORDER_ITEM_IMAGE_URL = 'https://cdn.example.com/iphone-15-pro-case.jpg';

  /** `makeOrder()`'s updatedAt — the version an admin write echoes back (TASK-2537). */
  const ORDER_VERSION = '2026-01-01T00:00:00.000Z';

  const makeOrder = (overrides: Partial<OrderWithItems> = {}): OrderWithItems => ({
    id: 'order-e2e-1',
    number: 10045,
    userId: userA.id,
    status: OrderStatus.PENDING,
    paymentStatus: PaymentStatus.PENDING,
    subtotal: { toString: () => '59.98' },
    discount: { toString: () => '0' },
    discountCode: null,
    shippingCost: { toString: () => '0' },
    tax: { toString: () => '0' },
    addonsTotal: { toString: () => '0' },
    total: { toString: () => '59.98' },
    shippingAddress: validAddress as never,
    billingAddress: validAddress as never,
    notes: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    restockedAt: null,
    items: [
      {
        id: 'order-item-e2e-1',
        orderId: 'order-e2e-1',
        productId: 'prod-e2e-1',
        quantity: 2,
        price: { toString: () => '29.99' },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        product: {
          id: 'prod-e2e-1',
          name: 'iPhone 15 Pro Case',
          slug: 'iphone-15-pro-case',
          images: [{ url: ORDER_ITEM_IMAGE_URL }],
        },
        addons: [],
      },
    ],
    ...overrides,
  });

  function generateAccessToken(userId: string, role: string): string {
    return jwtService.sign(
      { sub: userId, role },
      { secret: process.env.JWT_SECRET, expiresIn: '15m' },
    );
  }

  function expectOrderShape(body: Record<string, unknown>): void {
    expect(body).toHaveProperty('data');
    const data = body.data as Record<string, unknown>;
    expect(data).toHaveProperty('id');
    expect(data).toHaveProperty('userId');
    expect(data).toHaveProperty('status');
    expect(data).toHaveProperty('paymentStatus');
    expect(data).toHaveProperty('total');
    expect(data).toHaveProperty('items');
    // Each line surfaces the product's primary image for the order-detail thumbnail.
    const items = data.items as Array<Record<string, unknown>>;
    expect(items[0]).toHaveProperty('imageUrl', ORDER_ITEM_IMAGE_URL);
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env'] }),
        ThrottlerModule.forRoot([{ ttl: 60000, limit: 100000 }]),
        AppModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaServiceMock)
      .overrideProvider(PermissionRepository)
      .useValue(permissionRepositoryMock)
      .overrideProvider(AuthRepository)
      .useValue(authRepositoryMock)
      .overrideProvider(UserRepository)
      .useValue(userRepositoryMock)
      .overrideProvider(CartRepository)
      .useValue(cartRepositoryMock)
      .overrideProvider(OrderRepository)
      .useValue(orderRepositoryMock)
      .overrideProvider(OrderLookupRepository)
      .useValue(orderLookupRepositoryMock)
      .overrideProvider(DiscountRepository)
      .useValue(discountRepositoryMock)
      .overrideProvider(MailService)
      .useValue(mailServiceMock)
      .overrideProvider(NotificationOutboxService)
      .useValue(mailOutboxServiceMock)
      .overrideProvider(NovaPoshtaClient)
      .useValue(novaPoshtaClientMock)
      // Rate limiting is disabled by replacing the COUNTER, not the guard.
      //
      // The obvious spellings do not work and fail silently, which is how every
      // e2e suite here ended up running through the real rate limiter while
      // believing it was disabled: .overrideProvider(APP_GUARD) does not reach
      // a global enhancer, and .overrideGuard() does not either. It stayed
      // invisible until TASK-338 lowered the guest order limit to 3/min and this
      // suite started 429-ing on its fourth POST.
      //
      // Overriding the storage works whatever the route declares, because every
      // limit — global, @Throttle, or the per-request resolver TASK-338 added —
      // is enforced through this one counter. Reporting one hit makes every
      // request look like the first.
      .overrideProvider(ThrottlerStorage)
      .useValue({
        increment: async () => ({
          totalHits: 1,
          timeToExpire: 60,
          isBlocked: false,
          timeToBlockExpire: 0,
        }),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    jwtService = moduleFixture.get<JwtService>(JwtService);

    // main.ts registers this; a test app does not inherit it. Without it
    // `request.cookies` is undefined, so CartIdentityInterceptor treats every guest
    // as brand new and mints a fresh cart token — the guest-checkout assertions
    // then compare against a UUID nobody sent (TASK-338).
    app.use(cookieParser());

    app.useGlobalPipes(createGlobalValidationPipe());
    // The production error envelope (main.ts), so a pass-through key such as the
    // refused `lines` (TASK-2442) is asserted as clients receive it.
    app.useGlobalFilters(moduleFixture.get(HttpExceptionFilter));

    app.setGlobalPrefix('api', { exclude: ['health'] });

    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  // `resetAllMocks` above wipes implementations, so the add-on resolver's
  // empty-catalog defaults must be re-armed before every test — otherwise its
  // queries resolve to `undefined` and checkout 500s (TASK-174).
  beforeEach(() => {
    prismaServiceMock.$queryRaw.mockResolvedValue([]);
    prismaServiceMock.addonService.findMany.mockResolvedValue([]);
    prismaServiceMock.categoryAddonTemplate.findMany.mockResolvedValue([]);
    prismaServiceMock.addonServiceDelta.findMany.mockResolvedValue([]);
    // TASK-643: a shop that never opened the delivery settings (schema
    // defaults: NP + OTHER on), no pickup points, and a reachable NP.
    prismaServiceMock.deliverySetting.findUnique.mockResolvedValue(null);
    prismaServiceMock.pickupPoint.findMany.mockResolvedValue([]);
    prismaServiceMock.pickupPoint.findFirst.mockResolvedValue(null);
    novaPoshtaClientMock.isConfigured.mockReturnValue(true);
    novaPoshtaClientMock.estimateShipping.mockResolvedValue({ cost: NP_COST, etaDays: 2 });
    // TASK-2575: the admin detail reads the parcel-return facts; none by default.
    orderRepositoryMock.readParcelReturnFacts.mockResolvedValue(null);
  });

  // ─── POST /api/orders ────────────────────────────────────────────────────────

  // ─── POST /api/orders — delivery methods (TASK-643) ──────────────────────────
  // The server resolves, validates, prices and snapshots the delivery method;
  // the client never sends a price. The two LEGACY cases are the wave's
  // acceptance: today's storefront (no method field) must keep producing exactly
  // the orders it produced before.

  describe('POST /api/orders — delivery methods (TASK-643)', () => {
    const POINT_ID = '6f1c1f4e-6d8c-4c86-9d57-2a3f5f0c9a11';
    const point = {
      id: POINT_ID,
      name: 'Магазин на Хрещатику',
      city: 'Київ',
      address: 'вул. Хрещатик, 1',
      phone: null,
      workingHours: 'Пн–Пт 10:00–19:00',
      mapUrl: null,
    };

    /** A configured settings row with every method on. */
    const allMethodsRow = {
      id: '00000000-0000-0000-0000-000000000003',
      senderCityRef: null,
      senderCityName: null,
      senderWarehouseRef: null,
      defaultWeightKg: 0.5,
      npEnabled: true,
      pickupEnabled: true,
      courierEnabled: true,
      otherEnabled: true,
      courierCityName: 'Київ',
      courierPrice: new Prisma.Decimal('120'),
      // Above the 59.98 fixture subtotal, so the courier is charged.
      courierFreeFrom: new Prisma.Decimal('1000'),
      createdAt: new Date('2026-09-26T00:00:00Z'),
      updatedAt: new Date('2026-09-26T00:00:00Z'),
    };

    const createdParams = () =>
      orderRepositoryMock.createFromCart.mock.calls.at(-1)?.[0] as Record<string, unknown> & {
        shippingAddress: Record<string, unknown>;
      };

    const placeOrder = (body: Record<string, unknown>) =>
      request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${generateAccessToken(userA.id, userA.role)}`)
        .send(body);

    beforeEach(() => {
      userRepositoryMock.findById.mockResolvedValue({
        id: userA.id,
        email: 'usera@example.com',
        firstName: 'User',
        isActive: true,
      });
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());
    });

    // ── Legacy clients (no deliveryMethod) ──────────────────────────────────

    // TASK-2054 (owner decision B-13): the recipient pays Nova Poshta at the
    // branch. The estimate the checkout summary showed is kept as a reference in
    // the snapshot — never in `shippingCost`, so never in the total LiqPay signs
    // or the cash-on-delivery the operator collects.
    it('LEGACY: an NP-picked city becomes NOVA_POSHTA at 0, the NP estimate in the snapshot', async () => {
      const cityRef = 'city-ref-legacy';
      // What the storefront's checkout summary shows before submit.
      const estimate = await request(app.getHttpServer())
        .get('/api/delivery/estimate')
        .query({ cityRef })
        .expect(200);

      await placeOrder({
        shippingAddress: { ...validAddress, npCityRef: cityRef, npWarehouseRef: 'wh-1' },
      }).expect(201);

      expect(createdParams()).toMatchObject({ deliveryMethod: 'NOVA_POSHTA', shippingCost: 0 });
      expect(createdParams().shippingAddress).toMatchObject({
        npCityRef: cityRef,
        deliveryMethod: 'NOVA_POSHTA',
        carrier: 'NOVA_POSHTA',
        npShippingEstimate: estimate.body.data.cost,
      });
      expect(createdParams().shippingAddress).toMatchObject({
        npShippingEstimate: NP_COST.toFixed(2),
      });
    });

    it('LEGACY: a free-text city paid on delivery becomes OTHER, booked at 0 and marked pending', async () => {
      await placeOrder({ shippingAddress: validAddress, paymentMethod: 'ON_DELIVERY' }).expect(201);

      expect(novaPoshtaClientMock.estimateShipping).not.toHaveBeenCalled();
      expect(createdParams()).toMatchObject({ deliveryMethod: 'OTHER', shippingCost: 0 });
      expect(createdParams().shippingAddress).toMatchObject({
        deliveryMethod: 'OTHER',
        carrier: null,
        shippingCostPending: true,
      });
    });

    // ── Each method, explicitly ─────────────────────────────────────────────

    describe('with every method enabled', () => {
      beforeEach(() => {
        prismaServiceMock.deliverySetting.findUnique.mockResolvedValue(allMethodsRow);
      });

      it('NOVA_POSHTA → 201 at 0: the card pays the goods, the estimate is a reference', async () => {
        await placeOrder({
          shippingAddress: { ...validAddress, npCityRef: 'city-ref-explicit' },
          deliveryMethod: 'NOVA_POSHTA',
          paymentMethod: 'ONLINE',
        }).expect(201);

        expect(createdParams()).toMatchObject({
          deliveryMethod: 'NOVA_POSHTA',
          shippingCost: 0,
          paymentMethod: 'ONLINE',
        });
        expect(createdParams().shippingAddress).toMatchObject({
          npShippingEstimate: NP_COST.toFixed(2),
        });
      });

      it('NOVA_POSHTA → 201 without the estimate when Nova Poshta fails', async () => {
        novaPoshtaClientMock.estimateShipping.mockRejectedValue(new Error('NP down'));

        await placeOrder({
          shippingAddress: { ...validAddress, npCityRef: 'city-ref-np-down' },
          deliveryMethod: 'NOVA_POSHTA',
        }).expect(201);

        expect(createdParams()).toMatchObject({ deliveryMethod: 'NOVA_POSHTA', shippingCost: 0 });
        expect(createdParams().shippingAddress).not.toHaveProperty('npShippingEstimate');
      });

      it('PICKUP → 201 at 0, linked to the active point and snapshotting it', async () => {
        prismaServiceMock.pickupPoint.findFirst.mockResolvedValue(point);

        await placeOrder({
          shippingAddress: { ...validAddress, city: point.city, address1: point.address },
          deliveryMethod: 'PICKUP',
          pickupPointId: POINT_ID,
        }).expect(201);

        expect(prismaServiceMock.pickupPoint.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({ where: { id: POINT_ID, isActive: true } }),
        );
        expect(createdParams()).toMatchObject({
          deliveryMethod: 'PICKUP',
          pickupPointId: POINT_ID,
          shippingCost: 0,
        });
        expect(createdParams().shippingAddress).toMatchObject({
          pickupPointName: point.name,
          pickupPointAddress: point.address,
          carrier: null,
        });
      });

      it('COURIER → 201 at the courier price below the threshold', async () => {
        await placeOrder({
          shippingAddress: validAddress,
          deliveryMethod: 'COURIER',
          paymentMethod: 'INSTALLMENTS',
        }).expect(201);

        expect(novaPoshtaClientMock.estimateShipping).not.toHaveBeenCalled();
        expect(createdParams()).toMatchObject({ deliveryMethod: 'COURIER', shippingCost: 120 });
      });

      it('OTHER → 201 at 0', async () => {
        await placeOrder({ shippingAddress: validAddress, deliveryMethod: 'OTHER' }).expect(201);

        expect(createdParams()).toMatchObject({ deliveryMethod: 'OTHER', shippingCost: 0 });
      });

      it('OTHER + ONLINE → 400 with a Ukrainian message the storefront can show', async () => {
        const res = await placeOrder({
          shippingAddress: validAddress,
          deliveryMethod: 'OTHER',
          paymentMethod: 'ONLINE',
        }).expect(400);

        expect(res.body.error).toBe('DELIVERY_PAYMENT_NOT_ALLOWED');
        expect(typeof res.body.message).toBe('string');
        expect(res.body.message).toMatch(/оплат/i);
        expect(res.body.message).toMatch(/при отриманні/);
        expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
      });

      it('PICKUP with a deactivated point → 400, nothing written', async () => {
        prismaServiceMock.pickupPoint.findFirst.mockResolvedValue(null);

        const res = await placeOrder({
          shippingAddress: validAddress,
          deliveryMethod: 'PICKUP',
          pickupPointId: POINT_ID,
        }).expect(400);

        expect(res.body.error).toBe('DELIVERY_PICKUP_POINT_UNAVAILABLE');
        expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
      });

      it('explicit NOVA_POSHTA without an NP city → 400, never a silent 0', async () => {
        const res = await placeOrder({
          shippingAddress: validAddress,
          deliveryMethod: 'NOVA_POSHTA',
        }).expect(400);

        expect(res.body.error).toBe('DELIVERY_NP_CITY_REQUIRED');
        expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
      });
    });

    it('a method the shop switched off → 400 DELIVERY_METHOD_UNAVAILABLE', async () => {
      // Schema defaults: courier is off.
      const res = await placeOrder({
        shippingAddress: validAddress,
        deliveryMethod: 'COURIER',
      }).expect(400);

      expect(res.body.error).toBe('DELIVERY_METHOD_UNAVAILABLE');
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    // ── TASK-1097: the manual-city fallback while NP is down ────────────────
    // The storefront omits `deliveryMethod` on exactly that path; the request
    // carries a hand-typed city and no npCityRef, so the server infers OTHER.
    describe('«Інша доставка» switched off (TASK-1097)', () => {
      beforeEach(() => {
        prismaServiceMock.deliverySetting.findUnique.mockResolvedValue({
          ...allMethodsRow,
          otherEnabled: false,
        });
      });

      it('an INFERRED OTHER (manual city, no method sent) still → 201, quoted later', async () => {
        await placeOrder({ shippingAddress: validAddress }).expect(201);

        expect(createdParams()).toMatchObject({ deliveryMethod: 'OTHER', shippingCost: 0 });
        expect(createdParams().shippingAddress).toMatchObject({
          deliveryMethod: 'OTHER',
          shippingCostPending: true,
        });
      });

      it('an INFERRED OTHER paid ONLINE → 400 DELIVERY_PAYMENT_NOT_ALLOWED (the matrix still applies)', async () => {
        const res = await placeOrder({
          shippingAddress: validAddress,
          paymentMethod: 'ONLINE',
        }).expect(400);

        expect(res.body.error).toBe('DELIVERY_PAYMENT_NOT_ALLOWED');
        expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
      });

      it('an EXPLICIT OTHER → 400 DELIVERY_METHOD_UNAVAILABLE', async () => {
        const res = await placeOrder({
          shippingAddress: validAddress,
          deliveryMethod: 'OTHER',
        }).expect(400);

        expect(res.body.error).toBe('DELIVERY_METHOD_UNAVAILABLE');
        expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
      });
    });

    it.each([
      ['an unknown delivery method', { deliveryMethod: 'DRONE' }],
      ['a malformed pickup point id', { deliveryMethod: 'PICKUP', pickupPointId: 'not-a-uuid' }],
    ])('rejects %s at validation (400)', async (_label, extra) => {
      await placeOrder({ shippingAddress: validAddress, ...extra }).expect(400);

      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/orders', () => {
    // The order ban guard (TASK-150) fetches the placing user first; seed an
    // active account by default so the cart/validation paths are reachable.
    // Tests that exercise the ban itself override this.
    beforeEach(() => {
      userRepositoryMock.findById.mockResolvedValue({
        id: userA.id,
        email: 'usera@example.com',
        firstName: 'User',
        isActive: true,
      });
    });

    it('should create an order from the cart and return 201', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));
      // Drive the in-transaction afterCreate hook so the outbox enqueue runs,
      // mirroring the real repository (TASK-103-F).
      const createdOrder = makeOrder();
      // TASK-677: the shop ping reads the SHOP chats through the same tx — none here.
      const txStub = {
        notificationOutbox: { create: jest.fn() },
        notificationBinding: { findMany: jest.fn().mockResolvedValue([]) },
      };
      orderRepositoryMock.createFromCart.mockImplementation(
        async (
          _params: unknown,
          afterCreate?: (tx: unknown, created: OrderWithItems) => Promise<void>,
        ) => {
          if (afterCreate) await afterCreate(txStub, createdOrder);
          return createdOrder;
        },
      );

      const response = await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shippingAddress: validAddress })
        .expect(201);

      expectOrderShape(response.body);
      expect(response.body.data.status).toBe(OrderStatus.PENDING);
      expect(response.body.data.items).toHaveLength(1);
      expect(response.body.data.total).toBe('59.98');
      // The confirmation email is enqueued into the outbox (in-transaction),
      // NOT sent synchronously over SMTP.
      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'usera@example.com' }),
        txStub,
      );
      expect(mailServiceMock.sendOrderConfirmation).not.toHaveBeenCalled();
    });

    // TASK-229: `country` is optional in the payload but must be snapshotted —
    // the ValidationPipe (transform: true) applies the DTO's server-side 'UA'
    // default, so the mail renderer always has a country to print.
    it('defaults the shipping-address country to UA when omitted (201)', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());

      const minimalAddress = {
        firstName: 'Проба',
        lastName: '229',
        phone: '+380501234567',
        address1: 'вул. Тестова, 1',
        city: 'Київ',
      };

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shippingAddress: minimalAddress })
        .expect(201);

      expect(orderRepositoryMock.createFromCart).toHaveBeenCalledWith(
        expect.objectContaining({
          shippingAddress: expect.objectContaining({ country: 'UA' }),
        }),
        expect.any(Function),
      );
    });

    // TASK-650: the storefront never sent `paymentMethod`, so every card order
    // landed as ON_DELIVERY with no deadline and the 30-minute auto-release never
    // fired. The storefront now sends it; these pin what the API does with it.
    it('gives an ONLINE order a reservation deadline about 30 minutes out (TASK-650)', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());

      const before = Date.now();
      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        // An NP-routed order: since TASK-643 a free-text (OTHER) order cannot be
        // paid online at all — see the delivery-method block below.
        .send({
          shippingAddress: { ...validAddress, npCityRef: 'city-ref-online' },
          paymentMethod: 'ONLINE',
        })
        .expect(201);

      const params = orderRepositoryMock.createFromCart.mock.calls.at(-1)?.[0] as {
        paymentMethod: string;
        reservationExpiresAt: Date | null;
      };
      expect(params.paymentMethod).toBe('ONLINE');
      expect(params.reservationExpiresAt).toBeInstanceOf(Date);
      const minutesOut = (params.reservationExpiresAt!.getTime() - before) / 60_000;
      expect(minutesOut).toBeGreaterThan(29);
      expect(minutesOut).toBeLessThanOrEqual(31);
    });

    it('holds stock indefinitely for a cash-on-delivery order (no deadline, TASK-650)', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shippingAddress: validAddress, paymentMethod: 'ON_DELIVERY' })
        .expect(201);

      expect(orderRepositoryMock.createFromCart).toHaveBeenLastCalledWith(
        expect.objectContaining({ paymentMethod: 'ON_DELIVERY', reservationExpiresAt: null }),
        expect.any(Function),
      );
    });

    it('recomputes and applies a promo code at checkout (TASK-079)', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));
      // Subtotal is 59.98 (29.99 × 2); a 10% PERCENT code discounts 6.00.
      discountRepositoryMock.findByCode.mockResolvedValue({
        id: 'd-e2e-1',
        code: 'SUMMER10',
        type: 'PERCENT',
        value: new Prisma.Decimal('10'),
        minSpend: null,
        maxRedemptions: null,
        redeemedCount: 0,
        perUserLimit: null,
        startsAt: null,
        expiresAt: null,
        isActive: true,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      orderRepositoryMock.createFromCart.mockResolvedValue(
        makeOrder({
          discount: { toString: () => '6.00' },
          discountCode: 'SUMMER10',
          total: { toString: () => '53.98' },
        }),
      );

      const response = await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shippingAddress: validAddress, discountCode: 'summer10' })
        .expect(201);

      expect(discountRepositoryMock.findByCode).toHaveBeenCalledWith('SUMMER10');
      // The recomputed discount (amount + code) is forwarded into the order tx.
      expect(orderRepositoryMock.createFromCart).toHaveBeenCalledWith(
        expect.objectContaining({
          discount: expect.objectContaining({ amount: '6.00', code: 'SUMMER10' }),
        }),
        // TASK-103: createFromCart also receives the in-transaction afterCreate
        // callback (mail-outbox enqueue) as a second argument.
        expect.any(Function),
      );
      expect(response.body.data.discountCode).toBe('SUMMER10');
      expect(response.body.data.discount).toBe('6.00');
      expect(response.body.data.total).toBe('53.98');
    });

    // ── TASK-338: the guard is gone from this route on purpose ────────────────
    // A guest could always fill a cart; the barrier stood exactly here, which is
    // what made the storefront's "order in two minutes, no registration" promise
    // untrue. An anonymous request is no longer rejected for being anonymous —
    // it is rejected only if it does not say who to deliver to.

    it('should return 400, not 401, for an anonymous request with no contact details', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/orders')
        .send({ shippingAddress: validAddress })
        .expect(400);

      expect(response.body.message).toMatch(/contact details/i);
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('should create a guest order from the cookie cart (201)', async () => {
      cartRepositoryMock.findByToken.mockResolvedValue(makeCart(userA.id));
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Cookie', ['cartToken=guest-cart-token-e2e'])
        .send({
          shippingAddress: validAddress,
          contact: {
            email: 'guest@example.com',
            phone: '+380671112233',
            name: 'Гість Гостьович',
          },
        })
        .expect(201);

      // The guest's cart is found by the cookie, never by a user id, and no
      // account lookup happens at all.
      expect(cartRepositoryMock.findByToken).toHaveBeenCalledWith('guest-cart-token-e2e');
      expect(userRepositoryMock.findById).not.toHaveBeenCalled();
      expect(orderRepositoryMock.createFromCart).toHaveBeenCalledWith(
        expect.objectContaining({ userId: null, guest: expect.any(Object) }),
        expect.any(Function),
      );
    });

    it('should reject guest contact details that are not a real email (400)', async () => {
      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Cookie', ['cartToken=guest-cart-token-e2e'])
        .send({
          shippingAddress: validAddress,
          contact: { email: 'not-an-email', phone: '+380671112233', name: 'Гість' },
        })
        .expect(400);

      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    // TASK-426 made email OPTIONAL for an order an OPERATOR takes by phone. This
    // case is the fence around that change: the public guest-checkout path still
    // demands an address, because the confirmation letter carries the
    // order-status link and is a guest's only way back to their own order.
    it('still refuses a guest checkout with no email at all (400)', async () => {
      cartRepositoryMock.findByToken.mockResolvedValue(makeCart(userA.id));

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Cookie', ['cartToken=guest-cart-token-e2e'])
        .send({
          shippingAddress: validAddress,
          contact: { phone: '+380671112233', name: 'Гість' },
        })
        .expect(400);

      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('ignores a contact block from a SIGNED-IN shopper (no email redirection)', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));
      const createdOrder = makeOrder();
      // TASK-677: the shop ping reads the SHOP chats through the same tx — none here.
      const txStub = {
        notificationOutbox: { create: jest.fn() },
        notificationBinding: { findMany: jest.fn().mockResolvedValue([]) },
      };
      orderRepositoryMock.createFromCart.mockImplementation(
        async (
          _params: unknown,
          afterCreate?: (tx: unknown, created: OrderWithItems) => Promise<void>,
        ) => {
          if (afterCreate) await afterCreate(txStub, createdOrder);
          return createdOrder;
        },
      );

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          shippingAddress: validAddress,
          contact: { email: 'attacker@evil.example', phone: '+380671112233', name: 'X' },
        })
        .expect(201);

      // The confirmation email — which carries an order-access link — must go to
      // the ACCOUNT's address, never to one supplied in the request body.
      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'usera@example.com' }),
        txStub,
      );
      expect(orderRepositoryMock.createFromCart).toHaveBeenCalledWith(
        expect.objectContaining({ userId: userA.id }),
        expect.any(Function),
      );
      // Checked separately rather than as `guest: undefined` inside
      // objectContaining: that form requires the KEY to be present holding
      // undefined, and the service simply omits it — so the original assertion
      // failed on a behaviour that was correct. What actually matters is the
      // property: a signed-in order must never carry an attacker-supplied contact
      // block, or the confirmation mail could be redirected to any address.
      const [createParams] = orderRepositoryMock.createFromCart.mock.calls[0] as [
        { guest?: unknown },
      ];
      expect(createParams.guest).toBeUndefined();
    });

    it('should return 403 when the placing account is deactivated (banned)', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      // A still-valid access token, but the account was banned after issuance.
      userRepositoryMock.findById.mockResolvedValue({
        id: userA.id,
        email: 'usera@example.com',
        firstName: 'User',
        isActive: false,
      });
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shippingAddress: validAddress })
        .expect(403);

      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    // TASK-2442: a refused line reaches the client coded, in Ukrainian, with `lines`.
    it('400 PRODUCT_UNAVAILABLE with `lines` for a line withdrawn from sale', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      cartRepositoryMock.findByUserId.mockResolvedValue(
        makeCart(userA.id, [{ ...cartItem, product: { ...cartItem.product, isActive: false } }]),
      );

      const res = await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shippingAddress: validAddress })
        .expect(400);

      expect(res.body).toMatchObject({
        error: 'PRODUCT_UNAVAILABLE',
        message: 'Товар «iPhone 15 Pro Case» більше не продається — приберіть його з кошика',
        lines: [{ productId: 'prod-e2e-1', name: 'iPhone 15 Pro Case', reason: 'UNAVAILABLE' }],
      });
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('409 INSUFFICIENT_STOCK with the one line when a racing order took the stock', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));
      orderRepositoryMock.createFromCart.mockRejectedValue(
        stockTakenByRaceError('prod-e2e-1', 'iPhone 15 Pro Case'),
      );

      const res = await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shippingAddress: validAddress })
        .expect(409);

      expect(res.body).toMatchObject({
        error: 'INSUFFICIENT_STOCK',
        message: 'Товар «iPhone 15 Pro Case» щойно закінчився — приберіть його з кошика',
        lines: [
          { productId: 'prod-e2e-1', name: 'iPhone 15 Pro Case', reason: 'INSUFFICIENT_STOCK' },
        ],
      });
      expect(res.body.lines[0]).not.toHaveProperty('available');
    });

    it('should return 400 when shippingAddress is missing', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ notes: 'no address' })
        .expect(400);

      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('should return 400 when the nested shippingAddress is incomplete', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        // shippingAddress is present but missing required nested fields
        // (lastName, phone, address1, city) — nested validation must reject it.
        .send({ shippingAddress: { firstName: 'Olena' } })
        .expect(400);

      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('should return 400 when shippingAddress is missing the required phone', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      const addressWithoutPhone = {
        firstName: validAddress.firstName,
        lastName: validAddress.lastName,
        address1: validAddress.address1,
        city: validAddress.city,
        country: validAddress.country,
      };

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shippingAddress: addressWithoutPhone })
        .expect(400);

      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('should return 404 when the user has no cart', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      cartRepositoryMock.findByUserId.mockResolvedValue(null);

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shippingAddress: validAddress })
        .expect(404);
    });

    it('should return 400 when the cart is empty', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id, []));

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shippingAddress: validAddress })
        .expect(400);

      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });
  });

  // ─── GET /api/orders ─────────────────────────────────────────────────────────

  describe('GET /api/orders', () => {
    it('should return 200 with a paginated list of orders', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findByUserId.mockResolvedValue({ orders: [makeOrder()], total: 1 });

      const response = await request(app.getHttpServer())
        .get('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data).toHaveLength(1);
      expect(response.body.meta).toEqual({ total: 1, page: 1, limit: 10, totalPages: 1 });
    });

    it('should pass a single status filter to the repository as a one-element array', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findByUserId.mockResolvedValue({ orders: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/orders?status=PENDING')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(orderRepositoryMock.findByUserId).toHaveBeenCalledWith(
        userA.id,
        expect.objectContaining({ status: [OrderStatus.PENDING] }),
      );
    });

    it('should accept several statuses as CSV (TASK-217)', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findByUserId.mockResolvedValue({ orders: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/orders?status=PENDING,SHIPPED')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(orderRepositoryMock.findByUserId).toHaveBeenCalledWith(
        userA.id,
        expect.objectContaining({ status: [OrderStatus.PENDING, OrderStatus.SHIPPED] }),
      );
    });

    it('should accept several statuses as repeated params (TASK-217)', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findByUserId.mockResolvedValue({ orders: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/orders?status=CANCELLED&status=REFUNDED')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(orderRepositoryMock.findByUserId).toHaveBeenCalledWith(
        userA.id,
        expect.objectContaining({ status: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] }),
      );
    });

    it('should return 400 when one of several statuses is invalid', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .get('/api/orders?status=PENDING,BOGUS')
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      expect(orderRepositoryMock.findByUserId).not.toHaveBeenCalled();
    });

    it('should return 401 without a JWT', async () => {
      await request(app.getHttpServer()).get('/api/orders').expect(401);
    });
  });

  // ─── GET /api/orders/:orderId ──────────────────────────────────────────────────

  describe('GET /api/orders/:orderId', () => {
    it('should return 200 for an order owned by the user', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder());

      const response = await request(app.getHttpServer())
        .get('/api/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expectOrderShape(response.body);
      expect(response.body.data.id).toBe('order-e2e-1');
    });

    // R2 A4 (TASK-2047 / TASK-2340): the storefront renders «Сплачено X з Y» for a
    // partly paid order from these totals — integer kopecks, never the journal.
    it('carries the ledger totals in kopecks for the storefront (R2 A4)', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({
          paymentStatus: PaymentStatus.PARTIALLY_PAID,
          paidKop: 2_000,
          refundedKop: 0,
          returnCreditKop: 0,
          balanceKop: 3_998,
        }),
      );

      const response = await request(app.getHttpServer())
        .get('/api/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data).toMatchObject({
        paymentStatus: PaymentStatus.PARTIALLY_PAID,
        total: '59.98',
        paidKop: 2_000,
        refundedKop: 0,
        balanceKop: 3_998,
        refundedAfterCancel: false,
      });
      expect(response.body.data).not.toHaveProperty('moneyEntries');
      expect(response.body.data).not.toHaveProperty('refundedTotal');
    });

    it('should return 404 when the order belongs to another user (IDOR)', async () => {
      const token = generateAccessToken(userB.id, userB.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ userId: userA.id }));

      await request(app.getHttpServer())
        .get('/api/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });

    it('should return 404 when the order does not exist', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .get('/api/orders/nonexistent-uuid')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });

    it('should return 401 without a JWT', async () => {
      await request(app.getHttpServer()).get('/api/orders/order-e2e-1').expect(401);
    });
  });

  // ─── PATCH /api/orders/:orderId/cancel ──────────────────────────────────────────

  describe('PATCH /api/orders/:orderId/cancel', () => {
    it('should cancel a PENDING order and return 200', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status: OrderStatus.PENDING }));
      orderRepositoryMock.cancelAndRestock.mockResolvedValue(
        makeOrder({ status: OrderStatus.CANCELLED }),
      );

      const response = await request(app.getHttpServer())
        .patch('/api/orders/order-e2e-1/cancel')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.status).toBe(OrderStatus.CANCELLED);
      expect(orderRepositoryMock.cancelAndRestock).toHaveBeenCalledWith('order-e2e-1', userA.id);
    });

    it('should return 409 when cancelling a CONFIRMED order', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status: OrderStatus.CONFIRMED }));

      await request(app.getHttpServer())
        .patch('/api/orders/order-e2e-1/cancel')
        .set('Authorization', `Bearer ${token}`)
        .expect(409);

      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
    });

    it('should return 404 when the order does not exist', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .patch('/api/orders/nonexistent-uuid/cancel')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });

    it('should return 401 without a JWT', async () => {
      await request(app.getHttpServer()).patch('/api/orders/order-e2e-1/cancel').expect(401);
    });
  });

  // ─── GET /api/admin/orders (admin) ──────────────────────────────────────────────

  describe('GET /api/admin/orders', () => {
    it('should return 200 with all users orders for an admin', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findAll.mockResolvedValue({
        orders: [makeOrder(), makeOrder({ id: 'order-e2e-2', userId: userB.id })],
        total: 2,
      });

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data).toHaveLength(2);
      expect(response.body.meta).toEqual({ total: 2, page: 1, limit: 10, totalPages: 1 });
    });

    it('should pass status, userId and date filters to the repository', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findAll.mockResolvedValue({ orders: [], total: 0 });
      // userId filter is validated as a UUID, so use a real UUID here.
      const filterUserId = '550e8400-e29b-41d4-a716-446655440000';

      await request(app.getHttpServer())
        .get(`/api/admin/orders?status=SHIPPED&userId=${filterUserId}&dateFrom=2026-01-01`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(orderRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          // TASK-250: admin order `status` is now multi-value — a single
          // `?status=SHIPPED` is transformed to a one-element array.
          status: [OrderStatus.SHIPPED],
          userId: filterUserId,
          dateFrom: '2026-01-01',
        }),
      );
    });

    it('should pass the payment + overdue filters to the repository (TASK-425)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findAll.mockResolvedValue({ orders: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/admin/orders?paymentStatus=FAILED&paymentMethod=ONLINE&pendingOverdue=true')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(orderRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          paymentStatus: PaymentStatus.FAILED,
          paymentMethod: 'ONLINE',
          pendingOverdue: true,
        }),
      );
    });

    it('should search by an order number pasted as "#0871A795" (TASK-1976)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findAll.mockResolvedValue({ orders: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/admin/orders')
        .query({ search: '  #0871A795 ' })
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      // The "#" and the spaces never reach the repository, whose id arm then
      // lowercases "0871A795" for its `startsWith` on the uuid column.
      expect(orderRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ search: '0871A795' }),
      );
    });

    it('should return 400 for an unknown payment status (TASK-425)', async () => {
      const token = generateAccessToken(admin.id, admin.role);

      await request(app.getHttpServer())
        .get('/api/admin/orders?paymentStatus=BOGUS')
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      expect(orderRepositoryMock.findAll).not.toHaveBeenCalled();
    });

    it('should read ?pendingOverdue=false as false, not as true (TASK-425)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findAll.mockResolvedValue({ orders: [], total: 0 });

      await request(app.getHttpServer())
        .get('/api/admin/orders?pendingOverdue=false')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(orderRepositoryMock.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ pendingOverdue: false }),
      );
    });

    it('should return 400 for an invalid userId filter', async () => {
      const token = generateAccessToken(admin.id, admin.role);

      await request(app.getHttpServer())
        .get('/api/admin/orders?userId=not-a-uuid')
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      expect(orderRepositoryMock.findAll).not.toHaveBeenCalled();
    });

    it('should return 403 for a non-admin user', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .get('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);

      expect(orderRepositoryMock.findAll).not.toHaveBeenCalled();
    });

    it('should return 401 without a JWT', async () => {
      await request(app.getHttpServer()).get('/api/admin/orders').expect(401);
    });
  });

  // ─── GET /api/admin/orders/export (admin) (TASK-425) ────────────────────────────

  describe('GET /api/admin/orders/export', () => {
    /** One row of the slim export read (see ORDER_EXPORT_SELECT). */
    const makeExportRow = (overrides: Record<string, unknown> = {}) => ({
      id: 'abc12345-0000-0000-0000-000000000001',
      number: 10045,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      status: OrderStatus.PENDING,
      paymentStatus: PaymentStatus.PENDING,
      paymentMethod: 'ON_DELIVERY',
      // TASK-648: the «Спосіб доставки» column.
      deliveryMethod: 'NOVA_POSHTA',
      paidAt: null,
      subtotal: { toString: () => '1000.00' },
      discount: { toString: () => '100.00' },
      discountCode: 'SUMMER10',
      addonsTotal: '499.00',
      shippingCost: { toString: () => '70.00' },
      tax: { toString: () => '0.00' },
      total: { toString: () => '1469.00' },
      trackingNumber: null,
      guestEmail: null,
      guestPhone: null,
      guestName: null,
      shippingAddress: { city: 'Київ' },
      user: {
        email: 'buyer@example.com',
        firstName: 'Іван',
        lastName: 'Петренко',
        phone: '380501234567',
      },
      _count: { items: 2 },
      ...overrides,
    });

    it('should return a CSV of the current selection for an admin', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findAllForExport.mockResolvedValue([makeExportRow()]);

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/export')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.headers['content-type']).toContain('text/csv');
      expect(response.headers['content-disposition']).toContain('attachment');

      // A UTF-8 BOM, without which Excel on Windows renders every Ukrainian name
      // as mojibake and it looks like OUR data is broken.
      expect(response.text.startsWith('\uFEFF')).toBe(true);

      const [header, row] = response.text.replace('\uFEFF', '').split('\r\n');
      expect(header.split(',')).toEqual([
        'orderNumber',
        'orderId',
        'createdAt',
        'status',
        'paymentStatus',
        'paymentMethod',
        'Спосіб доставки',
        'paidAt',
        'customerType',
        'customerName',
        'customerEmail',
        'customerPhone',
        'city',
        'itemLines',
        'subtotal',
        'addonsTotal',
        'discount',
        'discountCode',
        'shippingCost',
        'tax',
        'total',
        'trackingNumber',
      ]);
      // The order NUMBER is the human one the customer reads off their email
      // (TASK-2051), and the full uuid is beside it for support.
      expect(row.startsWith('10045,abc12345-0000-0000-0000-000000000001,')).toBe(true);
      expect(row).toContain('ON_DELIVERY,Нова Пошта,');
      expect(row).toContain('ACCOUNT');
      expect(row).toContain('buyer@example.com');
      expect(row).toContain('SUMMER10');
      expect(row).toContain('499.00');
    });

    it('should carry the guest contact for a guest order, typed as GUEST', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findAllForExport.mockResolvedValue([
        makeExportRow({
          user: null,
          guestEmail: 'olena@example.com',
          guestPhone: '380671112233',
          // A comma in the name must not shift every later column by one.
          guestName: 'Шевченко, Олена',
        }),
      ]);

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/export')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      const row = response.text.replace('\uFEFF', '').split('\r\n')[1];
      expect(row).toContain('GUEST');
      expect(row).toContain('"Шевченко, Олена"');
      expect(row).toContain('olena@example.com');
    });

    it('should neutralise a customer name a spreadsheet would EXECUTE (CWE-1236)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findAllForExport.mockResolvedValue([
        makeExportRow({
          user: null,
          guestEmail: 'olena@example.com',
          guestPhone: '380671112233',
          // Nothing stops a shopper typing this into the checkout name field —
          // guest-contact.dto.ts imposes a max length and a trim, no character
          // rules — and the operator who opens the export is who it runs on.
          guestName: "=cmd|'/c calc.exe'!A0",
        }),
      ]);

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/export')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      const row = response.text.replace('﻿', '').split('\r\n')[1];
      // Prefixed with an apostrophe, which every spreadsheet reads as "this cell
      // is literal text". RFC-4180 quoting is NOT a mitigation on its own: the
      // quotes are stripped while parsing and the formula is evaluated anyway.
      expect(row).toContain("'=cmd|'/c calc.exe'!A0");
      expect(row).not.toContain(",=cmd|'/c calc.exe'!A0");
    });

    it('should keep one order on ONE physical line even with a newline in a name', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findAllForExport.mockResolvedValue([
        makeExportRow({
          user: null,
          guestEmail: 'olena@example.com',
          guestPhone: '380671112233',
          guestName: 'Olena\r\nShevchenko',
          shippingAddress: { city: 'Kyiv\nregion' },
        }),
      ]);

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/export')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      // Header + exactly one row. RFC 4180 would happily let a quoted field span
      // three lines, and the escape quotes it correctly — but the admin table
      // counts exported rows by splitting this text on `\r\n` to detect a capped
      // export, so a multi-line field inflates that count until it reaches
      // `meta.total`, the truncation warning is skipped, and the operator gets a
      // green "done" toast over a file missing every order past the cap.
      const lines = response.text.replace('﻿', '').split('\r\n');
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain('Olena Shevchenko');
      expect(lines[1]).toContain('Kyiv region');
    });

    it('should apply the list filters and cap the row count', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findAllForExport.mockResolvedValue([]);

      await request(app.getHttpServer())
        .get('/api/admin/orders/export?status=PENDING&paymentStatus=PENDING&search=ABC12345')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(orderRepositoryMock.findAllForExport).toHaveBeenCalledWith(
        expect.objectContaining({
          status: [OrderStatus.PENDING],
          paymentStatus: PaymentStatus.PENDING,
          search: 'ABC12345',
        }),
        ORDER_EXPORT_MAX_ROWS,
      );
    });

    it('should refuse a paged export rather than return an ambiguous file', async () => {
      const token = generateAccessToken(admin.id, admin.role);

      // The export is the whole selection; `page`/`limit` are not part of its DTO,
      // and the global pipe whitelists, so asking for one is a 400 rather than a
      // file that is neither the page nor the selection.
      await request(app.getHttpServer())
        .get('/api/admin/orders/export?page=2')
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      expect(orderRepositoryMock.findAllForExport).not.toHaveBeenCalled();
    });

    it('should return 403 for a non-admin user', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .get('/api/admin/orders/export')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);

      expect(orderRepositoryMock.findAllForExport).not.toHaveBeenCalled();
    });

    it('should return 401 without a JWT', async () => {
      await request(app.getHttpServer()).get('/api/admin/orders/export').expect(401);
    });
  });

  // ─── GET /api/admin/orders/:orderId (admin) ─────────────────────────────────────

  describe('GET /api/admin/orders/:orderId', () => {
    it('should return 200 for any order regardless of owner (admin)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      // adminGetOrder reads via findByIdForAdmin (customer-joined, TASK-125).
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(makeOrder({ userId: userB.id }));

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expectOrderShape(response.body);
      expect(response.body.data.userId).toBe(userB.id);
    });

    // R2 A4 (TASK-1969 / TASK-1970): the admin card reads money from the ledger.
    it('carries the ledger money and «Скасовано · кошти повернено» (R2 A4)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(
        makeOrder({
          status: OrderStatus.CANCELLED,
          paymentStatus: PaymentStatus.REFUNDED,
          paidKop: 5_998,
          refundedKop: 5_998,
          returnCreditKop: 0,
          balanceKop: 0,
          returns: [],
        }),
      );

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data).toMatchObject({
        status: OrderStatus.CANCELLED,
        paidKop: 5_998,
        refundedKop: 5_998,
        returnCreditKop: 0,
        balanceKop: 0,
        refundedAfterCancel: true,
        refundedTotal: '59.98',
      });
    });

    it('should still identify a guest order that has no email (TASK-426)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      // The order an operator takes over the phone: a name and a number, no
      // email — which `ManualOrderContactDto` explicitly allows. While the entity
      // gated the whole guest block on `guestEmail`, this response carried
      // `userId: null`, no `customer` and no `guest`: it identified NOBODY, and
      // both admin screens rendered "—" over the phone number the operator had
      // just typed in.
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(
        makeOrder({
          userId: null,
          guestEmail: null,
          guestPhone: '+380671112233',
          guestName: 'Олена Шевченко',
        }),
      );

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.guest).toEqual({
        // Explicit null, not a missing key: the response contract now admits
        // what the request contract already accepted.
        email: null,
        phone: '+380671112233',
        name: 'Олена Шевченко',
      });
    });

    it('should return 404 when the order does not exist', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(null);

      await request(app.getHttpServer())
        .get('/api/admin/orders/nonexistent-uuid')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });

    it('should return 403 for a non-admin user', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    });

    it('should return 401 without a JWT', async () => {
      await request(app.getHttpServer()).get('/api/admin/orders/order-e2e-1').expect(401);
    });
  });

  // ─── GET /api/admin/orders/:orderId/history (admin) (TASK-251) ───────────────────

  describe('GET /api/admin/orders/:orderId/history', () => {
    const historyRows = [
      {
        id: 'hist-1',
        orderId: 'order-e2e-1',
        changeType: OrderHistoryChangeType.STATUS,
        fromStatus: null,
        toStatus: OrderStatus.PENDING,
        fromPaymentStatus: null,
        toPaymentStatus: null,
        changedBy: null,
        changedAt: new Date('2026-07-08T10:00:00.000Z'),
      },
      {
        id: 'hist-2',
        orderId: 'order-e2e-1',
        changeType: OrderHistoryChangeType.STATUS,
        fromStatus: OrderStatus.PENDING,
        toStatus: OrderStatus.CONFIRMED,
        fromPaymentStatus: null,
        toPaymentStatus: null,
        changedBy: admin.id,
        changedAt: new Date('2026-07-08T11:00:00.000Z'),
      },
    ];

    it('should return 200 with the timeline oldest-first for an existing order (admin)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder());
      orderRepositoryMock.findHistoryByOrderId.mockResolvedValue(historyRows);

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1/history')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data).toHaveLength(2);
      expect(response.body.data[0].toStatus).toBe(OrderStatus.PENDING);
      expect(response.body.data[0].changedBy).toBeNull();
      expect(response.body.data[1].fromStatus).toBe(OrderStatus.PENDING);
      expect(response.body.data[1].changedBy).toBe(admin.id);
      expect(orderRepositoryMock.findHistoryByOrderId).toHaveBeenCalledWith('order-e2e-1');
    });

    it('exposes the row note — PAID_AFTER_CANCEL and SHIPPED_UNPAID (TASK-932 / TASK-788)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder());
      orderRepositoryMock.findHistoryByOrderId.mockResolvedValue([
        { ...historyRows[1], note: null },
        {
          ...historyRows[1],
          id: 'hist-3',
          fromStatus: OrderStatus.PROCESSING,
          toStatus: OrderStatus.SHIPPED,
          note: OrderHistoryNote.SHIPPED_UNPAID,
        },
        {
          ...historyRows[1],
          id: 'hist-4',
          changeType: OrderHistoryChangeType.PAYMENT_STATUS,
          fromStatus: null,
          toStatus: null,
          fromPaymentStatus: PaymentStatus.PENDING,
          toPaymentStatus: PaymentStatus.PAID,
          changedBy: null,
          note: OrderHistoryNote.PAID_AFTER_CANCEL,
        },
      ]);

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1/history')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.map((row: { note: unknown }) => row.note)).toEqual([
        null,
        OrderHistoryNote.SHIPPED_UNPAID,
        OrderHistoryNote.PAID_AFTER_CANCEL,
      ]);
    });

    it('names who changed it — actor {id, name}, null for a system row (TASK-1975)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder());
      orderRepositoryMock.findHistoryByOrderId.mockResolvedValue([
        { ...historyRows[0], actor: null },
        {
          ...historyRows[1],
          actor: {
            id: admin.id,
            email: 'olena@example.com',
            originalEmail: null,
            firstName: 'Олена',
            lastName: 'Коваль',
          },
        },
      ]);

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1/history')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data[0].actor).toBeNull();
      // {id, name} only — the history does not hand out the operator's email.
      expect(response.body.data[1].actor).toEqual({ id: admin.id, name: 'Олена Коваль' });
    });

    it('should return 404 when the order does not exist', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .get('/api/admin/orders/nonexistent-uuid/history')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);

      expect(orderRepositoryMock.findHistoryByOrderId).not.toHaveBeenCalled();
    });

    it('should return 403 for a non-admin user', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1/history')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);

      expect(orderRepositoryMock.findHistoryByOrderId).not.toHaveBeenCalled();
    });

    it('should return 401 without a JWT', async () => {
      await request(app.getHttpServer()).get('/api/admin/orders/order-e2e-1/history').expect(401);
    });
  });

  // ─── GET /api/orders/guest/:token (TASK-338) ────────────────────────────────────
  // Public by necessity — there is no account to authenticate against. The token
  // IS the credential.

  // ─── TASK-2010: account creation at checkout ────────────────────────────────

  describe('POST /api/orders — checkout sign-up (TASK-2010)', () => {
    const contact = {
      email: 'olena@example.com',
      phone: '+380671112233',
      name: 'Олена Шевченко',
    };
    const NEW_USER_ID = 'user-new-e2e-1';

    const getSetCookies = (headers: Record<string, unknown>): string[] => {
      const raw = headers['set-cookie'];
      if (!raw) return [];
      return Array.isArray(raw) ? (raw as string[]) : [String(raw)];
    };

    /** The transaction the mocked repository hands every closure. */
    const txStub = {
      notificationOutbox: { create: jest.fn() },
      notificationBinding: { findMany: jest.fn().mockResolvedValue([]) },
    };

    /** createFromCart as the real one runs its closures: account → order → hook. */
    const runCreateFromCart = (order: OrderWithItems) =>
      orderRepositoryMock.createFromCart.mockImplementation(
        async (
          params: {
            account?: { create: (tx: unknown) => Promise<string> };
            discount?: { redeem: (id: string, tx: unknown, owner: string | null) => Promise<void> };
          },
          afterCreate?: (tx: unknown, created: OrderWithItems) => Promise<void>,
        ) => {
          const owner = params.account ? await params.account.create(txStub) : order.userId;
          const created = { ...order, userId: owner };
          if (params.discount) await params.discount.redeem(created.id, txStub, owner);
          if (afterCreate) await afterCreate(txStub, created);
          return created;
        },
      );

    beforeEach(() => {
      cartRepositoryMock.findByToken.mockResolvedValue(makeCart(userA.id));
      authRepositoryMock.findByEmail.mockResolvedValue(null);
      authRepositoryMock.createPasswordlessUser.mockResolvedValue({
        id: NEW_USER_ID,
        email: contact.email,
        role: 'CUSTOMER',
      });
      authRepositoryMock.saveRefreshToken.mockResolvedValue({ id: 'rt-new-1' });
      txStub.notificationBinding.findMany.mockResolvedValue([]);
      runCreateFromCart(makeOrder({ userId: null }));
    });

    it('creates the account in the order transaction, signs the buyer in, and sends «Задайте пароль»', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/orders')
        .set('Cookie', ['cartToken=guest-cart-token-e2e'])
        .send({ shippingAddress: validAddress, contact: { ...contact, createAccount: true } })
        .expect(201);

      // The order belongs to the account: a session, and no guest token.
      expect(response.body.data.userId).toBe(NEW_USER_ID);
      expect(response.body.data.session).toEqual({ accessToken: expect.any(String) });
      expect(response.body.data.guestAccessToken).toBeUndefined();
      expect(JSON.stringify(response.body)).not.toContain('refreshToken');

      const refreshCookie = getSetCookies(response.headers).find((c) =>
        c.startsWith('refreshToken='),
      );
      expect(refreshCookie).toContain('HttpOnly');
      expect(refreshCookie).toContain('SameSite=Strict');
      expect(refreshCookie).toContain('Path=/api/auth/refresh');

      expect(authRepositoryMock.createPasswordlessUser).toHaveBeenCalledWith(
        {
          email: contact.email,
          firstName: 'Олена',
          lastName: 'Шевченко',
          phone: '380671112233',
        },
        txStub,
      );
      expect(authRepositoryMock.saveEmailVerificationToken).toHaveBeenCalledWith(
        NEW_USER_ID,
        contact.email,
        expect.any(String),
        expect.any(Date),
        { purpose: 'ACCOUNT_SETUP' },
        txStub,
      );
      expect(mailOutboxServiceMock.enqueueAccountSetup).toHaveBeenCalledWith(
        expect.objectContaining({
          to: contact.email,
          setupUrl: expect.stringContaining('/account-setup?token='),
        }),
        txStub,
      );
      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledWith(
        expect.objectContaining({ to: contact.email }),
        txStub,
      );
    });

    // Review of S5-API: the app's ValidationPipe runs with
    // `enableImplicitConversion`, which turned "true" and 1 into `true` and let
    // them through @IsBoolean — while the sign-up throttler, reading the raw
    // body, did not count them. The box must be a real JSON boolean.
    it.each([
      ['"true"', 'true'],
      ['1', 1],
      ['"false"', 'false'],
    ])(
      'refuses a non-boolean createAccount (%s) with 400 — nothing written',
      async (_label, createAccount) => {
        await request(app.getHttpServer())
          .post('/api/orders')
          .set('Cookie', ['cartToken=guest-cart-token-e2e'])
          .send({ shippingAddress: validAddress, contact: { ...contact, createAccount } })
          .expect(400);

        expect(authRepositoryMock.createPasswordlessUser).not.toHaveBeenCalled();
        expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
      },
    );

    it('409 ACCOUNT_EXISTS when the address already has an account — nothing written', async () => {
      authRepositoryMock.findByEmail.mockResolvedValue({ id: 'existing', email: contact.email });

      const response = await request(app.getHttpServer())
        .post('/api/orders')
        .set('Cookie', ['cartToken=guest-cart-token-e2e'])
        .send({ shippingAddress: validAddress, contact: { ...contact, createAccount: true } })
        .expect(409);

      expect(response.body.error).toBe('ACCOUNT_EXISTS');
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
      expect(getSetCookies(response.headers).some((c) => c.startsWith('refreshToken='))).toBe(
        false,
      );
    });

    it('201 with the order and no session when signing in fails after the commit', async () => {
      authRepositoryMock.saveRefreshToken.mockRejectedValue(new Error('refresh insert failed'));

      const response = await request(app.getHttpServer())
        .post('/api/orders')
        .set('Cookie', ['cartToken=guest-cart-token-e2e'])
        .send({ shippingAddress: validAddress, contact: { ...contact, createAccount: true } })
        .expect(201);

      expect(response.body.data.userId).toBe(NEW_USER_ID);
      expect(response.body.data.session).toBeUndefined();
    });

    it('a guest order WITHOUT the box on a taken address goes through as before', async () => {
      authRepositoryMock.findByEmail.mockResolvedValue({ id: 'existing', email: contact.email });

      const response = await request(app.getHttpServer())
        .post('/api/orders')
        .set('Cookie', ['cartToken=guest-cart-token-e2e'])
        .send({ shippingAddress: validAddress, contact })
        .expect(201);

      expect(response.body.data.guestAccessToken).toMatch(/^[0-9a-f]{64}$/);
      expect(response.body.data.session).toBeUndefined();
      expect(authRepositoryMock.createPasswordlessUser).not.toHaveBeenCalled();
    });

    it('400 DISCOUNT_ACCOUNT_REQUIRED for a guest promo code without the box', async () => {
      const response = await request(app.getHttpServer())
        .post('/api/orders')
        .set('Cookie', ['cartToken=guest-cart-token-e2e'])
        .send({ shippingAddress: validAddress, contact, discountCode: 'SUMMER10' })
        .expect(400);

      expect(response.body.error).toBe('DISCOUNT_ACCOUNT_REQUIRED');
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it.each(['ONLINE', 'INSTALLMENTS'])(
      '400 PAYMENT_ACCOUNT_REQUIRED for a guest paying %s without the box',
      async (paymentMethod) => {
        const response = await request(app.getHttpServer())
          .post('/api/orders')
          .set('Cookie', ['cartToken=guest-cart-token-e2e'])
          .send({ shippingAddress: validAddress, contact, paymentMethod })
          .expect(400);

        expect(response.body.error).toBe('PAYMENT_ACCOUNT_REQUIRED');
        expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
      },
    );

    it('applies a promo code to the new account and records the order phone on the redemption', async () => {
      discountRepositoryMock.findByCode.mockResolvedValue({
        id: 'disc-1',
        code: 'SUMMER10',
        type: 'PERCENT',
        value: new Prisma.Decimal('10'),
        minSpend: null,
        maxRedemptions: null,
        redeemedCount: 0,
        perUserLimit: 1,
        startsAt: null,
        expiresAt: null,
        isActive: true,
      });
      discountRepositoryMock.findById.mockResolvedValue({
        id: 'disc-1',
        isActive: true,
        perUserLimit: 1,
      });
      discountRepositoryMock.countUserRedemptions.mockResolvedValue(0);
      discountRepositoryMock.tryIncrementRedeemed.mockResolvedValue(1);

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Cookie', ['cartToken=guest-cart-token-e2e'])
        .send({
          shippingAddress: validAddress,
          contact: { ...contact, createAccount: true },
          discountCode: 'SUMMER10',
        })
        .expect(201);

      // Validation: no account row yet — the phone alone.
      expect(discountRepositoryMock.countUserRedemptions).toHaveBeenCalledWith(
        'disc-1',
        null,
        '380501234567',
      );
      // Redemption, inside the tx: the new account AND the phone.
      expect(discountRepositoryMock.createRedemption).toHaveBeenCalledWith(
        {
          discountId: 'disc-1',
          userId: NEW_USER_ID,
          orderId: 'order-e2e-1',
          phone: '380501234567',
        },
        txStub,
      );
    });

    it('ignores the box for a SIGNED-IN shopper — no second account, no new session', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      userRepositoryMock.findById.mockResolvedValue({
        id: userA.id,
        email: 'usera@example.com',
        firstName: 'User',
        isActive: true,
      });
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));
      runCreateFromCart(makeOrder());

      const response = await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ shippingAddress: validAddress, contact: { ...contact, createAccount: true } })
        .expect(201);

      expect(response.body.data.session).toBeUndefined();
      expect(authRepositoryMock.createPasswordlessUser).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/orders/guest/:token/account (TASK-2010 (д))', () => {
    const RAW_TOKEN = 'd'.repeat(64);
    const guestOrder = () =>
      makeOrder({
        userId: null,
        guestEmail: 'guest@example.com',
        guestName: 'Гість Гостьович',
        guestPhone: '380671112233',
        createdAt: new Date(),
      });

    beforeEach(() => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(guestOrder());
      authRepositoryMock.findByEmail.mockResolvedValue(null);
      authRepositoryMock.createPasswordlessUser.mockResolvedValue({ id: 'user-oneclick-1' });
      authRepositoryMock.saveRefreshToken.mockResolvedValue({ id: 'rt-oneclick-1' });
      orderRepositoryMock.assignGuestOrderToNewAccount.mockImplementation(
        async (
          _orderId: string,
          account: { create: (tx: unknown) => Promise<string> },
          afterAssign: (tx: unknown, userId: string) => Promise<void>,
        ) => {
          const userId = await account.create({});
          await afterAssign({}, userId);
          return userId;
        },
      );
    });

    it('creates the account on the order e-mail, attaches this order, and signs in', async () => {
      const response = await request(app.getHttpServer())
        .post(`/api/orders/guest/${RAW_TOKEN}/account`)
        .expect(201);

      expect(response.body.data).toEqual({ accessToken: expect.any(String) });
      expect(orderRepositoryMock.assignGuestOrderToNewAccount).toHaveBeenCalledWith(
        'order-e2e-1',
        expect.any(Object),
        expect.any(Function),
      );
      expect(authRepositoryMock.createPasswordlessUser).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'guest@example.com', firstName: 'Гість' }),
        {},
      );
      expect(mailOutboxServiceMock.enqueueAccountSetup).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'guest@example.com' }),
        {},
      );
      const cookies = ([] as string[]).concat(response.headers['set-cookie'] ?? []);
      expect(cookies.find((c) => c.startsWith('refreshToken='))).toContain('HttpOnly');
    });

    it('201 without a session (and no cookie) when signing in fails after the commit', async () => {
      authRepositoryMock.saveRefreshToken.mockRejectedValue(new Error('refresh insert failed'));

      const response = await request(app.getHttpServer())
        .post(`/api/orders/guest/${RAW_TOKEN}/account`)
        .expect(201);

      expect(response.body.data).toEqual({});
      const cookies = ([] as string[]).concat(response.headers['set-cookie'] ?? []);
      expect(cookies.some((c) => c.startsWith('refreshToken='))).toBe(false);
    });

    it('409 ACCOUNT_EXISTS when the order e-mail already has an account', async () => {
      authRepositoryMock.findByEmail.mockResolvedValue({ id: 'existing' });

      const response = await request(app.getHttpServer())
        .post(`/api/orders/guest/${RAW_TOKEN}/account`)
        .expect(409);

      expect(response.body.error).toBe('ACCOUNT_EXISTS');
      expect(orderRepositoryMock.assignGuestOrderToNewAccount).not.toHaveBeenCalled();
    });

    it('404 for an unknown token — the same answer as the guest order page', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(null);

      await request(app.getHttpServer()).post(`/api/orders/guest/${RAW_TOKEN}/account`).expect(404);
      expect(authRepositoryMock.findByEmail).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/orders/guest/:token', () => {
    const RAW_TOKEN = 'b'.repeat(64);

    it('returns the order for a valid token, with no JWT at all (200)', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ userId: null, createdAt: new Date() }),
      );

      const response = await request(app.getHttpServer())
        .get(`/api/orders/guest/${RAW_TOKEN}`)
        .expect(200);

      expect(response.body.data.id).toBeDefined();
      // The raw token must never be what we query with — only its SHA-256.
      expect(orderRepositoryMock.findByAccessTokenHash).not.toHaveBeenCalledWith(RAW_TOKEN);
    });

    it('returns 404 for an unknown token', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(null);

      await request(app.getHttpServer()).get(`/api/orders/guest/${RAW_TOKEN}`).expect(404);
    });

    it('never exposes operator-only internal notes to the guest', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({
          userId: null,
          createdAt: new Date(),
          internalNotes: 'Suspected fraud — call before dispatch',
        }),
      );

      const response = await request(app.getHttpServer())
        .get(`/api/orders/guest/${RAW_TOKEN}`)
        .expect(200);

      expect(response.body.data.internalNotes).toBeUndefined();
      expect(JSON.stringify(response.body)).not.toContain('Suspected fraud');
    });
  });

  // ─── «Оплачу при отриманні» (TASK-2083) ──────────────────────────────────────

  describe('POST /api/orders/:orderId/pay-on-delivery', () => {
    const ORDER_ID = '7b0c7f4e-2a51-4d3a-9a0e-3f1b6c2d8e91';
    const url = `/api/orders/${ORDER_ID}/pay-on-delivery`;
    const unpaidCardOrder = () =>
      makeOrder({
        id: ORDER_ID,
        paymentMethod: PaymentMethod.ONLINE,
        paymentStatus: PaymentStatus.FAILED,
        reservationExpiresAt: new Date(Date.now() + 60_000),
      });

    it('returns 401 without a JWT, and switches nothing', async () => {
      await request(app.getHttpServer()).post(url).expect(401);

      expect(orderRepositoryMock.switchToPayOnDelivery).not.toHaveBeenCalled();
    });

    it('returns 404 for somebody else’s order, and switches nothing', async () => {
      const token = generateAccessToken(userB.id, userB.role);
      orderRepositoryMock.findById.mockResolvedValue(unpaidCardOrder());

      await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .expect(404);

      expect(orderRepositoryMock.switchToPayOnDelivery).not.toHaveBeenCalled();
    });

    it('returns 409 with the stable code when the deadline has passed', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findById.mockResolvedValue(unpaidCardOrder());
      orderRepositoryMock.switchToPayOnDelivery.mockRejectedValue(
        new PayOnDeliveryRefusedError('DEADLINE_PASSED'),
      );

      const response = await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .expect(409);

      expect(response.body.error).toBe('PAY_ON_DELIVERY_DEADLINE_PASSED');
      expect(typeof response.body.message).toBe('string');
    });

    it('returns 200 with the switched order in the envelope', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findById.mockResolvedValue(unpaidCardOrder());
      orderRepositoryMock.switchToPayOnDelivery.mockResolvedValue(
        makeOrder({
          id: ORDER_ID,
          paymentMethod: PaymentMethod.ON_DELIVERY,
          paymentStatus: PaymentStatus.PENDING,
          reservationExpiresAt: null,
        }),
      );

      const response = await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expectOrderShape(response.body);
      expect(response.body.data.paymentMethod).toBe(PaymentMethod.ON_DELIVERY);
      expect(response.body.data.reservationExpiresAt).toBeNull();
      expect(orderRepositoryMock.switchToPayOnDelivery).toHaveBeenCalledWith(
        ORDER_ID,
        userA.id,
        expect.any(Date),
        expect.any(Function),
      );
    });

    it('returns 400 for an id that is not a UUID', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .post('/api/orders/not-a-uuid/pay-on-delivery')
        .set('Authorization', `Bearer ${token}`)
        .expect(400);

      expect(orderRepositoryMock.findById).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/orders/guest/:token/pay-on-delivery', () => {
    const RAW_TOKEN = 'c'.repeat(64);
    const url = `/api/orders/guest/${RAW_TOKEN}/pay-on-delivery`;
    const guestCardOrder = () =>
      makeOrder({
        userId: null,
        createdAt: new Date(),
        paymentMethod: PaymentMethod.ONLINE,
        paymentStatus: PaymentStatus.FAILED,
        reservationExpiresAt: new Date(Date.now() + 60_000),
      });

    it('returns 404 for an unknown token, and switches nothing', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(null);

      await request(app.getHttpServer()).post(url).expect(404);

      expect(orderRepositoryMock.switchToPayOnDelivery).not.toHaveBeenCalled();
    });

    it('returns 409 with the stable code when the order is already paid', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(guestCardOrder());
      orderRepositoryMock.switchToPayOnDelivery.mockRejectedValue(
        new PayOnDeliveryRefusedError('ALREADY_PAID'),
      );

      const response = await request(app.getHttpServer()).post(url).expect(409);

      expect(response.body.error).toBe('PAY_ON_DELIVERY_ALREADY_PAID');
    });

    it('returns 200 with the switched order, with no JWT at all, as nobody', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(guestCardOrder());
      orderRepositoryMock.switchToPayOnDelivery.mockResolvedValue(
        makeOrder({
          userId: null,
          paymentMethod: PaymentMethod.ON_DELIVERY,
          reservationExpiresAt: null,
        }),
      );

      const response = await request(app.getHttpServer()).post(url).expect(200);

      expect(response.body.data.paymentMethod).toBe(PaymentMethod.ON_DELIVERY);
      expect(orderRepositoryMock.switchToPayOnDelivery).toHaveBeenCalledWith(
        'order-e2e-1',
        null,
        expect.any(Date),
        expect.any(Function),
      );
    });
  });

  // ─── POST /api/admin/orders/:orderId/access-link (TASK-484, TASK-623) ──────────
  // A 60-day bearer link to the whole order, addresses included. Issued for guest
  // orders only: an account holder reads the order in their cabinet.

  describe('POST /api/admin/orders/:orderId/access-link', () => {
    const STORE_URL = 'https://shop.example.com';
    let previousStoreUrl: string | undefined;

    // ConfigService falls through to process.env for a key the validated env
    // left undefined, and reads it live — so a URL set here reaches the service
    // without rebooting the app, and is put back afterwards.
    beforeEach(() => {
      previousStoreUrl = process.env.STORE_CLIENT_URL;
      process.env.STORE_CLIENT_URL = STORE_URL;
    });

    afterEach(() => {
      if (previousStoreUrl === undefined) {
        delete process.env.STORE_CLIENT_URL;
      } else {
        process.env.STORE_CLIENT_URL = previousStoreUrl;
      }
    });

    it('issues a link for a guest order (201)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ userId: null }));
      orderRepositoryMock.rotateAccessToken.mockResolvedValue(new Date());

      const response = await request(app.getHttpServer())
        .post('/api/admin/orders/order-e2e-1/access-link')
        .set('Authorization', `Bearer ${token}`)
        .expect(201);

      expect(response.body.data.url).toMatch(
        new RegExp(`^${STORE_URL.replace(/\./g, '\\.')}/orders/guest/[0-9a-f]+$`),
      );
      expect(response.body.data.issuedAt).toBeDefined();
      expect(orderRepositoryMock.rotateAccessToken).toHaveBeenCalledTimes(1);
    });

    it('refuses an account order with 409 and rotates nothing', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ userId: userA.id }));

      const response = await request(app.getHttpServer())
        .post('/api/admin/orders/order-e2e-1/access-link')
        .set('Authorization', `Bearer ${token}`)
        .expect(409);

      expect(response.body.message).toMatch(/guest orders only/);
      // Refused before the write: the buyer's current link, if any, still works.
      expect(orderRepositoryMock.rotateAccessToken).not.toHaveBeenCalled();
    });

    it('returns 404 for an order that does not exist', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .post('/api/admin/orders/nonexistent-uuid/access-link')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });

    it('returns 403 for a non-admin user', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .post('/api/admin/orders/order-e2e-1/access-link')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
      expect(orderRepositoryMock.rotateAccessToken).not.toHaveBeenCalled();
    });
  });

  // ─── GET /api/admin/orders/:orderId/allowed-transitions (TASK-332) ──────────────

  describe('GET /api/admin/orders/:orderId/allowed-transitions', () => {
    it('should return the legal targets and the optimistic-lock token (200)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status: OrderStatus.PROCESSING }));

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1/allowed-transitions')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.current).toBe(OrderStatus.PROCESSING);
      expect(response.body.data.allowed).toEqual([
        OrderStatus.SHIPPED,
        OrderStatus.DELIVERED,
        OrderStatus.CANCELLED,
      ]);
      expect(response.body.data.updatedAt).toBeDefined();
    });

    it('should return 404 when the order does not exist', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .get('/api/admin/orders/nonexistent-uuid/allowed-transitions')
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
    });

    it('should return 403 for a non-admin user', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1/allowed-transitions')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    });

    it('should return 401 without a JWT', async () => {
      await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1/allowed-transitions')
        .expect(401);
    });
  });

  // ─── POST /api/admin/orders/:orderId/parcel-returned (TASK-2575) ───────────────

  describe('POST /api/admin/orders/:orderId/parcel-returned', () => {
    const url = '/api/admin/orders/order-e2e-1/parcel-returned';
    const manager = { id: 'manager-parcel-1', role: 'MANAGER' as const };

    afterEach(() => {
      permissionRepositoryMock.setGrants('MANAGER', []);
    });

    it('returns 403 for a staff member without orders:write, and writes nothing', async () => {
      permissionRepositoryMock.setGrants('MANAGER', ['orders:read']);
      const token = generateAccessToken(manager.id, manager.role);

      await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .expect(403);

      expect(orderRepositoryMock.returnParcelToStock).not.toHaveBeenCalled();
    });

    it('returns 200 with the order for a staff member with orders:write', async () => {
      permissionRepositoryMock.setGrants('MANAGER', ['orders:read', 'orders:write']);
      const token = generateAccessToken(manager.id, manager.role);
      orderRepositoryMock.returnParcelToStock.mockResolvedValue(
        makeOrder({ status: OrderStatus.CANCELLED, restockedAt: new Date() }),
      );

      const response = await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.status).toBe(OrderStatus.CANCELLED);
      expect(response.body.data.restockedAt).not.toBeNull();
      expect(orderRepositoryMock.returnParcelToStock).toHaveBeenCalledWith(
        'order-e2e-1',
        manager.id,
      );
    });

    it('answers 409 with the stable code when the parcel was already returned', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.returnParcelToStock.mockRejectedValue(
        new ParcelReturnRefusedError('ALREADY_RETURNED'),
      );

      const response = await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .expect(409);

      expect(response.body.error).toBe('ORDER_PARCEL_ALREADY_RETURNED');
    });

    it('GET detail carries canReturnParcel from the server rule', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(
        makeOrder({ status: OrderStatus.CANCELLED }),
      );
      orderRepositoryMock.readParcelReturnFacts.mockResolvedValue({
        status: OrderStatus.CANCELLED,
        restockedAt: null,
        cancelledFrom: OrderStatus.SHIPPED,
        hasOpenReturn: false,
      });

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.canReturnParcel).toBe(true);
    });
  });

  // ─── POST /api/admin/orders/:orderId/parcel-refused (TASK-2050) ────────────────

  describe('POST /api/admin/orders/:orderId/parcel-refused', () => {
    const url = '/api/admin/orders/order-e2e-1/parcel-refused';
    const manager = { id: 'manager-refusal-1', role: 'MANAGER' as const };
    const body = {
      reason: OrderRefusalReason.NOT_PICKED_UP,
      note: '  Не відповідає на дзвінки  ',
      expectedUpdatedAt: ORDER_VERSION,
    };

    const seedShipped = () => {
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.SHIPPED, paymentStatus: PaymentStatus.PAID }),
      );
      orderRepositoryMock.updateStatus.mockResolvedValue(
        makeOrder({
          status: OrderStatus.CANCELLED,
          paymentStatus: PaymentStatus.PAID,
          refusalReason: OrderRefusalReason.NOT_PICKED_UP,
          refusalNote: 'Не відповідає на дзвінки',
        }),
      );
    };

    afterEach(() => {
      permissionRepositoryMock.setGrants('MANAGER', []);
    });

    it('returns 401 without a token', async () => {
      await request(app.getHttpServer()).post(url).send(body).expect(401);
    });

    it('returns 403 for a staff member without orders:write, and writes nothing', async () => {
      permissionRepositoryMock.setGrants('MANAGER', ['orders:read']);
      const token = generateAccessToken(manager.id, manager.role);
      seedShipped();

      await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(403);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('returns 200 with the refused order for a staff member with orders:write', async () => {
      permissionRepositoryMock.setGrants('MANAGER', ['orders:read', 'orders:write']);
      const token = generateAccessToken(manager.id, manager.role);
      seedShipped();

      const response = await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(200);

      expect(response.body.data.status).toBe(OrderStatus.CANCELLED);
      expect(response.body.data.refusalReason).toBe(OrderRefusalReason.NOT_PICKED_UP);
      expect(response.body.data.refusalNote).toBe('Не відповідає на дзвінки');
      expect(response.body.data.parcelReturning).toBe(true);
      // The existing status write, as the acting operator, with the trimmed note.
      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-e2e-1',
        OrderStatus.SHIPPED,
        OrderStatus.CANCELLED,
        PaymentStatus.PAID,
        manager.id,
        {
          evictProductStockCaches: false,
          expectedUpdatedAt: new Date(ORDER_VERSION),
          note: OrderHistoryNote.PARCEL_REFUSED,
          refusal: {
            reason: OrderRefusalReason.NOT_PICKED_UP,
            note: 'Не відповідає на дзвінки',
          },
        },
      );
      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
    });

    it('returns 400 without a reason', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      seedShipped();

      await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION })
        .expect(400);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('returns 400 for a reason outside the enum', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      seedShipped();

      await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .send({ ...body, reason: 'LOST_BY_CARRIER' })
        .expect(400);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('returns 400 without expectedUpdatedAt', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      seedShipped();

      await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .send({ reason: OrderRefusalReason.REFUSED_AT_PICKUP })
        .expect(400);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('answers 409 ORDER_NOT_SHIPPED for an order that is not SHIPPED', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status: OrderStatus.DELIVERED }));

      const response = await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(409);

      expect(response.body.error).toBe('ORDER_NOT_SHIPPED');
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('answers 409 ORDER_STALE when the order changed since it was loaded', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.SHIPPED, updatedAt: new Date('2026-01-02T00:00:00.000Z') }),
      );

      const response = await request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(409);

      expect(response.body.error).toBe('ORDER_STALE');
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('never shows the refusal to the customer who owns the order', async () => {
      const token = generateAccessToken(userA.id, userA.role);
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({
          status: OrderStatus.CANCELLED,
          refusalReason: OrderRefusalReason.REFUSED_AT_PICKUP,
          refusalNote: 'Buyer was rude on the phone',
        }),
      );

      const response = await request(app.getHttpServer())
        .get('/api/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.refusalNote).toBeUndefined();
      expect(response.body.data.refusalReason).toBeUndefined();
      expect(response.body.data.parcelReturning).toBeUndefined();
      expect(JSON.stringify(response.body)).not.toContain('Buyer was rude');
    });

    it('never shows the refusal note on a guest’s order link', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({
          userId: null,
          createdAt: new Date(),
          status: OrderStatus.CANCELLED,
          refusalReason: OrderRefusalReason.NOT_PICKED_UP,
          refusalNote: 'Buyer was rude on the phone',
        }),
      );

      const response = await request(app.getHttpServer())
        .get(`/api/orders/guest/${'a'.repeat(64)}`)
        .expect(200);

      expect(response.body.data.refusalNote).toBeUndefined();
      expect(JSON.stringify(response.body)).not.toContain('Buyer was rude');
    });
  });

  // ─── PATCH /api/admin/orders/:orderId/status (admin) ────────────────────────────

  describe('PATCH /api/admin/orders/:orderId/status', () => {
    // TASK-1969 (R2 A4): REFUNDED is derived from the money ledger; no operator
    // sets it — not from DELIVERED, not from CANCELLED.
    it.each([OrderStatus.DELIVERED, OrderStatus.SHIPPED, OrderStatus.CANCELLED])(
      'refuses REFUNDED as a target from %s (409 ORDER_TRANSITION_INVALID) and writes nothing',
      async (from) => {
        const token = generateAccessToken(admin.id, admin.role);
        orderRepositoryMock.findById.mockResolvedValue(
          makeOrder({ status: from, paymentStatus: PaymentStatus.PAID }),
        );

        const response = await request(app.getHttpServer())
          .patch('/api/admin/orders/order-e2e-1/status')
          .set('Authorization', `Bearer ${token}`)
          .send({ expectedUpdatedAt: ORDER_VERSION, status: OrderStatus.REFUNDED })
          .expect(409);

        expect(response.body.error).toBe('ORDER_TRANSITION_INVALID');
        expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
        expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
      },
    );

    it('should update the order status for an admin (200)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status: OrderStatus.CONFIRMED }));
      orderRepositoryMock.updateStatus.mockResolvedValue(
        makeOrder({ status: OrderStatus.PROCESSING }),
      );

      const response = await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, status: OrderStatus.PROCESSING })
        .expect(200);

      expect(response.body.data.status).toBe(OrderStatus.PROCESSING);
      // TASK-151: status and payment are decoupled — the service forwards the
      // order's current paymentStatus (PENDING here) unchanged as the 3rd arg,
      // never auto-deriving PAID.
      // TASK-254: the 4th arg flags whether the transition crosses the
      // pre-shipment boundary (evict product stock caches); PENDING→PROCESSING
      // stays inside PRE_SHIPMENT, so no eviction is requested.
      // TASK-251: the 2nd arg is the fromStatus (CONFIRMED, from the findById
      // mock), the 3rd the target, the 5th the acting admin's id (changedBy),
      // the 6th the eviction options.
      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-e2e-1',
        OrderStatus.CONFIRMED,
        OrderStatus.PROCESSING,
        PaymentStatus.PENDING,
        admin.id,
        // TASK-332: the eviction flag travels alongside the optimistic-lock
        // token, required since TASK-2537.
        { evictProductStockCaches: false, expectedUpdatedAt: new Date(ORDER_VERSION) },
      );
    });

    // ── TASK-788: shipping without a confirmed payment leaves a trace ──────────
    it('ships an unpaid ONLINE order with the operator’s confirmation and notes it in history (200)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({
          status: OrderStatus.PROCESSING,
          paymentMethod: PaymentMethod.ONLINE,
          paymentStatus: PaymentStatus.PENDING,
        }),
      );
      orderRepositoryMock.updateStatus.mockResolvedValue(
        makeOrder({ status: OrderStatus.SHIPPED, paymentMethod: PaymentMethod.ONLINE }),
      );

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({
          expectedUpdatedAt: ORDER_VERSION,
          status: OrderStatus.SHIPPED,
          confirmUnpaidShipment: true,
        })
        .expect(200);

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-e2e-1',
        OrderStatus.PROCESSING,
        OrderStatus.SHIPPED,
        PaymentStatus.PENDING,
        admin.id,
        expect.objectContaining({ note: OrderHistoryNote.SHIPPED_UNPAID }),
      );
    });

    it('ships a PAID order with no note (200)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({
          status: OrderStatus.PROCESSING,
          paymentMethod: PaymentMethod.ONLINE,
          paymentStatus: PaymentStatus.PAID,
        }),
      );
      orderRepositoryMock.updateStatus.mockResolvedValue(
        makeOrder({ status: OrderStatus.SHIPPED, paymentStatus: PaymentStatus.PAID }),
      );

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, status: OrderStatus.SHIPPED })
        .expect(200);

      expect(orderRepositoryMock.updateStatus.mock.calls[0][5]).not.toHaveProperty('note');
    });

    it('refuses a non-boolean confirmUnpaidShipment (400)', async () => {
      const token = generateAccessToken(admin.id, admin.role);

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({
          expectedUpdatedAt: ORDER_VERSION,
          status: OrderStatus.SHIPPED,
          confirmUnpaidShipment: 'yes please',
        })
        .expect(400);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    // ── TASK-332: the server, not the admin UI, decides what is legal ──────────
    it('should return 409 ORDER_TRANSITION_INVALID for a backward move', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status: OrderStatus.DELIVERED }));

      const response = await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, status: OrderStatus.PROCESSING })
        .expect(409);

      expect(response.body.error).toBe('ORDER_TRANSITION_INVALID');
      // The refusal must not reach any write path — a rejected request is not an
      // event, and OrderStatusHistory is evidence of events.
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
      expect(orderRepositoryMock.reviveAndReserve).not.toHaveBeenCalled();
    });

    it('should return 409 ORDER_STALE when another admin changed the order first', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.PENDING, updatedAt: new Date('2026-07-28T10:20:00.000Z') }),
      );

      const response = await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({
          status: OrderStatus.CONFIRMED,
          expectedUpdatedAt: '2026-07-28T10:15:30.000Z',
        })
        .expect(409);

      expect(response.body.error).toBe('ORDER_STALE');
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('should return 400 for a malformed expectedUpdatedAt (not a silent staleness)', async () => {
      const token = generateAccessToken(admin.id, admin.role);

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({ status: OrderStatus.CONFIRMED, expectedUpdatedAt: 'yesterday' })
        .expect(400);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    // TASK-228: reviving a restocked CANCELLED order must go through the
    // stock re-reserve path, not the plain status update.
    it('should re-reserve stock when reviving a restocked cancelled order (200)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({
          status: OrderStatus.CANCELLED,
          restockedAt: new Date('2026-07-04T10:00:00.000Z'),
        }),
      );
      orderRepositoryMock.reviveAndReserve.mockResolvedValue(
        makeOrder({ status: OrderStatus.PENDING, restockedAt: null }),
      );

      const response = await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, status: OrderStatus.PENDING })
        .expect(200);

      expect(response.body.data.status).toBe(OrderStatus.PENDING);
      expect(orderRepositoryMock.reviveAndReserve).toHaveBeenCalledWith(
        'order-e2e-1',
        OrderStatus.PENDING,
        PaymentStatus.PENDING,
        admin.id,
        // TASK-332: the optimistic-lock token (absent here) rides as the 5th arg.
        { expectedUpdatedAt: new Date(ORDER_VERSION) },
      );
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('should return 409 when a revive cannot re-reserve stock (sold out meanwhile)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({
          status: OrderStatus.CANCELLED,
          restockedAt: new Date('2026-07-04T10:00:00.000Z'),
        }),
      );
      orderRepositoryMock.reviveAndReserve.mockRejectedValue(
        new ConflictException(
          'Insufficient stock for "iPhone 15 Pro Case" — cannot revive the order',
        ),
      );

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, status: OrderStatus.PENDING })
        .expect(409);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('should return 400 for an invalid status value', async () => {
      const token = generateAccessToken(admin.id, admin.role);

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, status: 'NOT_A_STATUS' })
        .expect(400);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('should return 404 when the order does not exist', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(null);

      await request(app.getHttpServer())
        .patch('/api/admin/orders/nonexistent-uuid/status')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, status: OrderStatus.PROCESSING })
        .expect(404);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('should return 403 for a non-admin user', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, status: OrderStatus.PROCESSING })
        .expect(403);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('should return 401 without a JWT', async () => {
      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .send({ status: OrderStatus.PROCESSING })
        .expect(401);
    });
  });

  // ─── The refund cross-rule, from the ORDER side (review of plan 180) ──────────
  //
  // TASK-431 guards «live order + fully refunded money» on both payment doors.
  // The identical pair was reachable by moving the ORDER instead: CANCELLED +
  // REFUNDED is ordinary and legal, and CANCELLED → PROCESSING is a revive the
  // table allows. Asserted over HTTP because that is where the admin panel meets
  // it, and because the picker's option list is part of the same promise.

  describe('PATCH /api/admin/orders/:orderId/status — reviving a refunded order', () => {
    const refundedCancelled = () =>
      makeOrder({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.REFUNDED });

    it('should return 409 with the revive code and write nothing', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(refundedCancelled());

      const response = await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, status: OrderStatus.PROCESSING })
        .expect(409);

      expect(response.body.error).toBe('ORDER_REVIVE_REFUNDED_PAYMENT');
      expect(orderRepositoryMock.reviveAndReserve).not.toHaveBeenCalled();
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('should not offer the live statuses in the picker either', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(refundedCancelled());

      const response = await request(app.getHttpServer())
        .get('/api/admin/orders/order-e2e-1/allowed-transitions')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      // ORDER_TRANSITIONS[CANCELLED] is [PENDING, CONFIRMED, PROCESSING] — every one
      // refused by the cross-rule; REFUNDED is derived, never offered (TASK-1969).
      expect(response.body.data.allowed).toEqual([]);
    });
  });

  // ─── POST /api/orders/lookup — the identical 404 (review of plan 180) ─────────
  //
  // The whole endpoint is designed around one property: a wrong number, a right
  // number with the wrong phone, and a malformed number must be indistinguishable
  // from outside. Until now that was asserted only by calling
  // `service.lookupOrders()` directly — which bypasses the `ValidationPipe`, the
  // exact layer that can turn a 404 into a 400.
  //
  // Why that gap matters: `OrderLookupDto` is deliberately thin, and "tightening"
  // it with `@Matches(ORDER_NUMBER_PATTERN)` looks like an obvious improvement.
  // Every unit test would stay green while production gained a working "does this
  // order number exist?" oracle. These cases are what makes that change fail.

  describe('POST /api/orders/lookup', () => {
    const url = '/api/orders/lookup';
    const validNumber = '94f5f971';
    const phone = '+380501112233';

    const post = (body: Record<string, unknown>) =>
      request(app.getHttpServer()).post(url).send(body);

    beforeEach(() => {
      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([]);
    });

    it('answers the same 404 body for a malformed, an unknown and a wrong-phone lookup', async () => {
      const malformed = await post({ number: '94f', phone });
      const unknown = await post({ number: '00000000', phone });
      const wrongPhone = await post({ number: validNumber, phone: '+380999999999' });

      for (const response of [malformed, unknown, wrongPhone]) {
        expect(response.status).toBe(404);
        expect(response.body.message).toBe('Order not found');
        expect(response.body.error).toBe('Not Found');
      }

      // Byte-identical apart from the timestamp — `path` is the same static route
      // for every caller, so nothing in the envelope narrows the guess either.
      const shapes = [malformed, unknown, wrongPhone].map((response) => {
        const rest = { ...(response.body as Record<string, unknown>) };
        delete rest.timestamp;
        return JSON.stringify(rest);
      });
      expect(new Set(shapes).size).toBe(1);
    });

    it('never reaches the database for a number of neither accepted shape', async () => {
      // The shape check lives in the SERVICE, not the DTO, precisely so a
      // malformed number 404s like an unknown one instead of being 400'd by the
      // pipe. This is the other half of that: it also costs no query.
      for (const number of ['ZZZ', '1234', '1234567890', '010045']) {
        await post({ number, phone }).expect(404);
      }

      expect(orderLookupRepositoryMock.findByNumberAndPhone).not.toHaveBeenCalled();
    });

    // TASK-2051: the sequential number is found, and a miss on it is the SAME 404.
    it('looks an order up by its human number, typed as it is printed', async () => {
      await post({ number: '#10045', phone }).expect(404);

      expect(orderLookupRepositoryMock.findByNumberAndPhone).toHaveBeenCalledWith(
        { number: 10045 },
        '380501112233',
      );
    });

    it('still looks an older order up by its 8-character number', async () => {
      await post({ number: '#94F5F971', phone }).expect(404);

      expect(orderLookupRepositoryMock.findByNumberAndPhone).toHaveBeenCalledWith(
        { idPrefix: '94f5f971' },
        '380501112233',
      );
    });

    it('answers the same 404 body for an unknown human number as for a malformed one', async () => {
      const unknown = await post({ number: '99999', phone });
      const malformed = await post({ number: '1234', phone });

      const shapes = [unknown, malformed].map((response) => {
        expect(response.status).toBe(404);
        const rest = { ...(response.body as Record<string, unknown>) };
        delete rest.timestamp;
        return JSON.stringify(rest);
      });
      expect(new Set(shapes).size).toBe(1);
    });

    it('returns the public projection — and nothing a stranger could use', async () => {
      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([
        {
          id: '94f5f971-1111-2222-3333-444455556666',
          number: 10045,
          status: OrderStatus.SHIPPED,
          paymentStatus: PaymentStatus.PAID,
          paymentMethod: 'ONLINE',
          createdAt: new Date('2026-09-01T10:00:00.000Z'),
          subtotal: new Prisma.Decimal('1428.00'),
          discount: new Prisma.Decimal('0.00'),
          shippingCost: new Prisma.Decimal('70.00'),
          addonsTotal: new Prisma.Decimal('0.00'),
          total: new Prisma.Decimal('1498.00'),
          trackingNumber: '20450000000000',
          shippingAddress: {
            firstName: 'Olena',
            lastName: 'Shevchenko',
            phone: '+380501112233',
            address1: 'вул. Хрещатик 1, кв. 7',
            city: 'Київ',
            npWarehouseName: 'Відділення №12',
            country: 'UA',
          },
          items: [],
        },
      ]);

      const response = await post({ number: validNumber, phone }).expect(200);

      // What a stranger with a phone number must not learn: who the buyer is,
      // how to reach them, or where they live. The city and the branch ARE shown
      // — the courier reads those aloud anyway (B-5 §3).
      const body = JSON.stringify(response.body);
      for (const secret of ['Olena', 'Shevchenko', '380501112233', 'Хрещатик']) {
        expect(body).not.toContain(secret);
      }
      // And no part of the id either — only the number the buyer already has.
      expect(body).not.toContain('94f5f971');
      expect(response.body.data[0].number).toBe('10045');
      expect(response.body.data[0].delivery).toEqual({
        city: 'Київ',
        warehouse: 'Відділення №12',
        pickupPointName: null,
        pickupPointAddress: null,
        shippingCostPending: false,
        npShippingEstimate: null,
      });
      // The fixture row carries no method column: the column default.
      expect(response.body.data[0].deliveryMethod).toBe('NOVA_POSHTA');
    });

    // TASK-1030: the page names the real method. For a pickup order it shows the
    // SHOP's point; for courier / OTHER it still shows the city and nothing more.
    it('names the method and shows a pickup point, never the street of a courier or OTHER order', async () => {
      const base = {
        status: OrderStatus.CONFIRMED,
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: 'ON_DELIVERY',
        createdAt: new Date('2026-09-01T10:00:00.000Z'),
        subtotal: new Prisma.Decimal('500.00'),
        discount: new Prisma.Decimal('0.00'),
        shippingCost: new Prisma.Decimal('0.00'),
        addonsTotal: new Prisma.Decimal('0.00'),
        total: new Prisma.Decimal('500.00'),
        trackingNumber: null,
        items: [],
      };
      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([
        {
          ...base,
          id: '94f5f971-0000-0000-0000-000000000001',
          deliveryMethod: 'PICKUP',
          shippingAddress: {
            firstName: 'Olena',
            lastName: 'Shevchenko',
            phone: '+380501112233',
            address1: 'вул. Хрещатик, 22',
            city: 'Київ',
            deliveryMethod: 'PICKUP',
            carrier: null,
            pickupPointName: 'Магазин на Хрещатику',
            pickupPointAddress: 'вул. Хрещатик, 22',
          },
        },
        {
          ...base,
          id: '94f5f971-0000-0000-0000-000000000002',
          deliveryMethod: 'COURIER',
          shippingAddress: {
            firstName: 'Olena',
            lastName: 'Shevchenko',
            address1: 'вул. Січових Стрільців, 37, кв. 12',
            city: 'Київ',
            deliveryMethod: 'COURIER',
            carrier: null,
          },
        },
        {
          ...base,
          id: '94f5f971-0000-0000-0000-000000000003',
          deliveryMethod: 'OTHER',
          shippingAddress: {
            firstName: 'Olena',
            lastName: 'Shevchenko',
            address1: 'вул. Корзо, 5',
            city: 'Ужгород',
            deliveryMethod: 'OTHER',
            carrier: null,
            shippingCostPending: true,
          },
        },
        {
          // TASK-2054 (B-13): Nova Poshta books 0 — paid at the branch — and
          // keeps the estimate in the snapshot as a reference.
          ...base,
          id: '94f5f971-0000-0000-0000-000000000004',
          deliveryMethod: 'NOVA_POSHTA',
          shippingAddress: {
            firstName: 'Olena',
            lastName: 'Shevchenko',
            address1: 'Відділення №12',
            city: 'Київ',
            npWarehouseName: 'Відділення №12',
            deliveryMethod: 'NOVA_POSHTA',
            carrier: 'NOVA_POSHTA',
            npShippingEstimate: '95.00',
          },
        },
      ]);

      const response = await post({ number: validNumber, phone }).expect(200);
      const [pickup, courier, other, novaPoshtaAtZero] = response.body.data;

      expect(pickup.deliveryMethod).toBe('PICKUP');
      expect(pickup.delivery).toEqual({
        city: 'Київ',
        warehouse: null,
        pickupPointName: 'Магазин на Хрещатику',
        pickupPointAddress: 'вул. Хрещатик, 22',
        shippingCostPending: false,
        npShippingEstimate: null,
      });
      expect(courier.deliveryMethod).toBe('COURIER');
      expect(courier.delivery).toEqual({
        city: 'Київ',
        warehouse: null,
        pickupPointName: null,
        pickupPointAddress: null,
        shippingCostPending: false,
        npShippingEstimate: null,
      });
      expect(other.deliveryMethod).toBe('OTHER');
      expect(other.delivery.shippingCostPending).toBe(true);
      expect(novaPoshtaAtZero.deliveryMethod).toBe('NOVA_POSHTA');
      expect(novaPoshtaAtZero.delivery.shippingCostPending).toBe(false);
      expect(novaPoshtaAtZero.delivery.npShippingEstimate).toBe('95.00');

      const body = JSON.stringify(response.body);
      for (const secret of ['Olena', 'Shevchenko', '380501112233', 'Січових', 'Корзо']) {
        expect(body).not.toContain(secret);
      }
    });
  });

  // ─── POST /api/admin/orders — the phone order (TASK-341 / TASK-426) ───────────

  // ─── TASK-677: the shop's Telegram ping ──────────────────────────────────────
  //
  // NotificationOutboxService is mocked in this suite, so the ONLY outbox insert
  // that can reach the transaction stub is the shop ping — written by the real
  // ShopNotifier → NotificationBindingService → NotificationOutboxRepository.

  describe('POST /api/orders — shop ping (TASK-677)', () => {
    const SHOP_CHAT_ID = '-1001234567890';

    // TASK-680: the buyer's own chats are read through the same tx now, so the
    // stub answers by audience — these SHOP chats are nobody's customer chat.
    const makeTxStub = (bindings: Array<{ externalId: string }>) => ({
      notificationOutbox: { create: jest.fn().mockResolvedValue({}) },
      notificationBinding: {
        findMany: jest.fn(async (args: { where: { audience: string } }) =>
          args.where.audience !== 'SHOP'
            ? []
            : bindings.map((binding, index) => ({
                id: `binding-${index}`,
                channel: 'TELEGRAM',
                audience: 'SHOP',
                externalId: binding.externalId,
                label: null,
                userId: null,
                orderId: null,
                createdAt: new Date('2026-10-01T00:00:00.000Z'),
                revokedAt: null,
              })),
        ),
      },
    });

    /** The binding reads that asked for SHOP chats (the buyer's own are asked for too). */
    const shopQueries = (txStub: ReturnType<typeof makeTxStub>) =>
      txStub.notificationBinding.findMany.mock.calls.filter(
        ([args]) => args.where.audience === 'SHOP',
      );

    const armCheckout = (txStub: ReturnType<typeof makeTxStub>) => {
      userRepositoryMock.findById.mockResolvedValue({
        id: userA.id,
        email: 'usera@example.com',
        firstName: 'User',
        lastName: 'A',
        isActive: true,
      });
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));
      const createdOrder = makeOrder();
      orderRepositoryMock.createFromCart.mockImplementation(
        async (
          _params: unknown,
          afterCreate?: (tx: unknown, created: OrderWithItems) => Promise<void>,
        ) => {
          if (afterCreate) await afterCreate(txStub, createdOrder);
          return createdOrder;
        },
      );
    };

    it('queues one TELEGRAM row for the shop chat, in the order transaction', async () => {
      const txStub = makeTxStub([{ externalId: SHOP_CHAT_ID }]);
      armCheckout(txStub);

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${generateAccessToken(userA.id, userA.role)}`)
        .send({ shippingAddress: validAddress })
        .expect(201);

      // The active SHOP chats were read through the order's tx…
      expect(txStub.notificationBinding.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { channel: 'TELEGRAM', audience: 'SHOP', revokedAt: null },
        }),
      );
      // …and the ping was written through it too.
      expect(txStub.notificationOutbox.create).toHaveBeenCalledTimes(1);
      expect(txStub.notificationOutbox.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: 'shop-new-order',
          channel: 'TELEGRAM',
          recipientAddress: SHOP_CHAT_ID,
          payload: expect.objectContaining({
            orderId: 'order-e2e-1',
            total: '59.98',
            itemsCount: 2,
            customerName: 'User A',
            city: 'Kyiv',
          }),
        }),
      });
    });

    it('queues nothing when no shop chat is connected — and the order still succeeds', async () => {
      const txStub = makeTxStub([]);
      armCheckout(txStub);

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${generateAccessToken(userA.id, userA.role)}`)
        .send({ shippingAddress: validAddress })
        .expect(201);

      expect(shopQueries(txStub)).toHaveLength(1);
      expect(txStub.notificationOutbox.create).not.toHaveBeenCalled();
    });

    // TASK-678 (owner decision B-7 №7): an online order is announced when its
    // payment is confirmed (payment-shop-ping.e2e-spec.ts), never at checkout.
    it.each(['ONLINE', 'INSTALLMENTS'])(
      'queues NO shop row at checkout for a %s order — the confirmation letter still goes',
      async (paymentMethod) => {
        const txStub = makeTxStub([{ externalId: SHOP_CHAT_ID }]);
        armCheckout(txStub);

        await request(app.getHttpServer())
          .post('/api/orders')
          .set('Authorization', `Bearer ${generateAccessToken(userA.id, userA.role)}`)
          // NP-routed: a free-text (OTHER) order cannot be paid online at all.
          .send({
            shippingAddress: { ...validAddress, npCityRef: 'city-ref-online' },
            paymentMethod,
          })
          .expect(201);

        expect(shopQueries(txStub)).toHaveLength(0);
        expect(txStub.notificationOutbox.create).not.toHaveBeenCalled();
        expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledWith(
          expect.anything(),
          txStub,
        );
      },
    );

    it('queues the shop row at checkout for an explicit ON_DELIVERY order', async () => {
      const txStub = makeTxStub([{ externalId: SHOP_CHAT_ID }]);
      armCheckout(txStub);

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${generateAccessToken(userA.id, userA.role)}`)
        .send({ shippingAddress: validAddress, paymentMethod: 'ON_DELIVERY' })
        .expect(201);

      expect(txStub.notificationOutbox.create).toHaveBeenCalledTimes(1);
      expect(txStub.notificationOutbox.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ type: 'shop-new-order', channel: 'TELEGRAM' }),
      });
    });
  });

  // ─── TASK-680: the buyer's own Telegram ─────────────────────────────────────
  //
  // Real CustomerNotifier → NotificationBindingRepository → outbox repository;
  // NotificationOutboxService (the LETTERS) is mocked, so every outbox insert
  // seen on the tx stub is a Telegram row.

  describe('POST /api/orders — customer Telegram (TASK-680)', () => {
    const BUYER_CHAT = '424242';

    const customerRow = (externalId: string) => ({
      id: `cbinding-${externalId}`,
      channel: 'TELEGRAM',
      audience: 'CUSTOMER',
      externalId,
      label: '@buyer',
      userId: userA.id,
      orderId: null,
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
      revokedAt: null,
    });

    /** No SHOP chat; the buyer's chats as given. */
    const makeTxStub = (buyerChats: string[]) => ({
      notificationOutbox: { create: jest.fn().mockResolvedValue({}) },
      notificationBinding: {
        findMany: jest.fn(async (args: { where: { audience: string } }) =>
          args.where.audience === 'CUSTOMER' ? buyerChats.map(customerRow) : [],
        ),
      },
    });

    const armCheckout = (txStub: ReturnType<typeof makeTxStub>) => {
      userRepositoryMock.findById.mockResolvedValue({
        id: userA.id,
        email: 'usera@example.com',
        firstName: 'User',
        lastName: 'A',
        isActive: true,
      });
      cartRepositoryMock.findByUserId.mockResolvedValue(makeCart(userA.id));
      const createdOrder = makeOrder({ deliveryMethod: 'NOVA_POSHTA' });
      orderRepositoryMock.createFromCart.mockImplementation(
        async (
          _params: unknown,
          afterCreate?: (tx: unknown, created: OrderWithItems) => Promise<void>,
        ) => {
          if (afterCreate) await afterCreate(txStub, createdOrder);
          return createdOrder;
        },
      );
    };

    it('a logged-in buyer with a chat gets the letter AND a Telegram row, both in the order tx', async () => {
      const txStub = makeTxStub([BUYER_CHAT]);
      armCheckout(txStub);

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${generateAccessToken(userA.id, userA.role)}`)
        .send({ shippingAddress: validAddress })
        .expect(201);

      // The letter, through the order's tx — unchanged.
      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'usera@example.com' }),
        txStub,
      );
      // The buyer's chats were read through the same tx, by the ACCOUNT only…
      expect(txStub.notificationBinding.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            channel: 'TELEGRAM',
            audience: 'CUSTOMER',
            revokedAt: null,
            OR: [{ userId: userA.id }, { order: { is: { userId: userA.id } } }],
          }),
        }),
      );
      // …and the Telegram row went through it as well.
      expect(txStub.notificationOutbox.create).toHaveBeenCalledTimes(1);
      const { data } = txStub.notificationOutbox.create.mock.calls[0][0];
      expect(data).toEqual({
        type: 'order-confirmation',
        channel: 'TELEGRAM',
        recipientAddress: BUYER_CHAT,
        payload: {
          orderId: 'order-e2e-1',
          orderNumber: '10045',
          total: '59.98',
          itemsCount: 2,
          // Worded as a parcel; a PICKUP order would get the pickup line.
          deliveryMethod: 'NOVA_POSHTA',
          // A new order — no status to word around (only the guest summary sets it).
          status: null,
          recipientOwner: { userId: userA.id, orderId: 'order-e2e-1' },
        },
      });
      // Small and safe: nothing from the letter travels to the chat.
      expect(JSON.stringify(data.payload)).not.toContain('usera@example.com');
    });

    it('a buyer with no chat gets the letter alone', async () => {
      const txStub = makeTxStub([]);
      armCheckout(txStub);

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${generateAccessToken(userA.id, userA.role)}`)
        .send({ shippingAddress: validAddress })
        .expect(201);

      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
      expect(txStub.notificationOutbox.create).not.toHaveBeenCalled();
    });

    it('a failed Telegram insert fails the checkout — it shares the order transaction', async () => {
      const txStub = makeTxStub([BUYER_CHAT]);
      txStub.notificationOutbox.create.mockRejectedValue(new Error('insert failed'));
      armCheckout(txStub);

      await request(app.getHttpServer())
        .post('/api/orders')
        .set('Authorization', `Bearer ${generateAccessToken(userA.id, userA.role)}`)
        .send({ shippingAddress: validAddress })
        .expect(500);
    });
  });

  describe('PATCH /api/admin/orders/:orderId/status — «відправлено» on Telegram (TASK-680)', () => {
    const ACCOUNT_CHAT = '111111';
    const ORDER_CHAT = '222222';

    beforeEach(() => {
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.PROCESSING, paymentStatus: PaymentStatus.PAID }),
      );
      orderRepositoryMock.updateStatus.mockResolvedValue(
        makeOrder({
          status: OrderStatus.SHIPPED,
          paymentStatus: PaymentStatus.PAID,
          trackingNumber: '20450000000001',
          deliveryMethod: 'NOVA_POSHTA',
        } as never),
      );
      orderRepositoryMock.findRecipient.mockResolvedValue({
        email: 'usera@example.com',
        name: 'User',
      });
      mailOutboxServiceMock.enqueueOrderShipped.mockResolvedValue(undefined);
      prismaServiceMock.notificationOutbox.create.mockResolvedValue({});
    });

    it('reaches the account chat and the order chat once each — a chat on both gets one', async () => {
      // The repository de-duplicates by chat: ACCOUNT_CHAT is bound to the
      // account AND to the order, so it appears twice in the raw rows.
      prismaServiceMock.notificationBinding.findMany.mockResolvedValue([
        { ...shippedRow(ACCOUNT_CHAT), userId: userA.id },
        { ...shippedRow(ORDER_CHAT), orderId: 'order-e2e-1' },
        { ...shippedRow(ACCOUNT_CHAT), id: 'dup', orderId: 'order-e2e-1' },
      ]);

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${generateAccessToken(admin.id, admin.role)}`)
        .send({ status: OrderStatus.SHIPPED, expectedUpdatedAt: ORDER_VERSION })
        .expect(200);

      // Asked for the account's chats OR the order's.
      expect(prismaServiceMock.notificationBinding.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            audience: 'CUSTOMER',
            OR: [
              { userId: userA.id },
              { order: { is: { userId: userA.id } } },
              { orderId: 'order-e2e-1' },
            ],
          }),
        }),
      );
      const rows = prismaServiceMock.notificationOutbox.create.mock.calls.map(
        ([args]) => args.data,
      );
      expect(rows.map((row) => row.recipientAddress)).toEqual([ACCOUNT_CHAT, ORDER_CHAT]);
      for (const row of rows) {
        expect(row).toEqual(
          expect.objectContaining({
            type: 'order-shipped',
            channel: 'TELEGRAM',
            payload: {
              orderId: 'order-e2e-1',
              orderNumber: '10045',
              trackingNumber: '20450000000001',
              deliveryMethod: 'NOVA_POSHTA',
              recipientOwner: { userId: userA.id, orderId: 'order-e2e-1' },
            },
          }),
        );
      }
      // The letter as before.
      expect(mailOutboxServiceMock.enqueueOrderShipped).toHaveBeenCalledTimes(1);
    });

    it('a Telegram failure never fails the shipment', async () => {
      prismaServiceMock.notificationBinding.findMany.mockRejectedValue(new Error('db down'));

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', `Bearer ${generateAccessToken(admin.id, admin.role)}`)
        .send({ status: OrderStatus.SHIPPED, expectedUpdatedAt: ORDER_VERSION })
        .expect(200);

      expect(mailOutboxServiceMock.enqueueOrderShipped).toHaveBeenCalledTimes(1);
    });

    function shippedRow(externalId: string) {
      return {
        id: `sbinding-${externalId}`,
        channel: 'TELEGRAM',
        audience: 'CUSTOMER',
        externalId,
        label: null,
        userId: null,
        orderId: null,
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
        revokedAt: null,
      };
    }
  });

  describe('POST /api/admin/orders', () => {
    // `ManualOrderItemDto.productId` is `@IsUUID('loose')`, so this suite's
    // `prod-e2e-1` fixture id cannot appear in a request body.
    const manualProductId = '550e8400-e29b-41d4-a716-446655440010';

    const orderableProduct = {
      id: manualProductId,
      name: 'iPhone 15 Pro Case',
      price: { toString: () => '29.99' },
      stock: 50,
      isActive: true,
      category: { isActive: true, ancestorsActive: true },
    };

    /** Arm the catalogue + write so only the payload under test varies. */
    function armCatalogue(): void {
      orderRepositoryMock.findOrderableProducts.mockResolvedValue([orderableProduct]);
      orderRepositoryMock.createManual.mockResolvedValue(makeOrder({ userId: null }));
    }

    const manualBody = (contact: Record<string, unknown>) => ({
      contact,
      shippingAddress: validAddress,
      items: [{ productId: manualProductId, quantity: 2 }],
    });

    /** The params the service handed the repository, for the contact assertions. */
    const guestArg = (): Record<string, unknown> =>
      (orderRepositoryMock.createManual.mock.calls[0]?.[0] as { guest: Record<string, unknown> })
        .guest;

    /**
     * TASK-426. An operator with the customer on the line has a phone number and
     * frequently no email at all; `GuestContactDto` demanded one, so the choice
     * was an invented address or no order. `ManualOrderContactDto` makes email
     * optional and leaves the phone required — it is what the courier dials.
     */
    it('creates a phone order from a phone number alone, with no email (201)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      armCatalogue();

      await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send(manualBody({ name: 'Олена Шевченко', phone: '050 123 4567' }))
        .expect(201);

      // Normalised on the way in (TASK-466), so the admin order search finds this
      // number however the next operator spells it.
      expect(guestArg()).toEqual({ name: 'Олена Шевченко', phone: '380501234567' });
      expect(guestArg().email).toBeUndefined();
    });

    // TASK-1021: the delivery × payment matrix holds on the operator's door too.
    it('refuses a free-text (OTHER) phone order paid ONLINE with 400 DELIVERY_PAYMENT_NOT_ALLOWED', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      armCatalogue();

      const res = await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          ...manualBody({ name: 'Олена Шевченко', phone: '050 123 4567' }),
          paymentMethod: 'ONLINE',
        })
        .expect(400);

      expect(res.body.error).toBe('DELIVERY_PAYMENT_NOT_ALLOWED');
      expect(res.body.message).toMatch(/при отриманні/);
      expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
    });

    it('accepts a Nova Poshta phone order paid ONLINE (TASK-1021)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      armCatalogue();

      await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          ...manualBody({ name: 'Олена Шевченко', phone: '050 123 4567' }),
          shippingAddress: { ...validAddress, npCityRef: 'city-ref-1' },
          paymentMethod: 'ONLINE',
        })
        .expect(201);

      expect(orderRepositoryMock.createManual).toHaveBeenCalledWith(
        expect.objectContaining({ deliveryMethod: 'NOVA_POSHTA', paymentMethod: 'ONLINE' }),
        expect.anything(),
      );
    });

    it('never pings the shop for an order staff took by phone (TASK-677)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      armCatalogue();
      const shopPing = jest.spyOn(app.get(ShopNotifier), 'enqueueNewOrder');

      await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send(manualBody({ name: 'Олена Шевченко', phone: '050 123 4567' }))
        .expect(201);

      expect(shopPing).not.toHaveBeenCalled();
      shopPing.mockRestore();
    });

    it('treats an empty email field as "not given" rather than a bad address (201)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      armCatalogue();

      await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send(manualBody({ name: 'Олена', phone: '+380501234567', email: '' }))
        .expect(201);

      expect(guestArg().email).toBeUndefined();
    });

    it('keeps the email when the operator has one (201)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      armCatalogue();

      await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send(manualBody({ name: 'Олена', phone: '+380501234567', email: ' Olena@Example.COM ' }))
        .expect(201);

      // Inherited normalisation still applies: the "claim my guest orders" lookup
      // is a plain equality match, not a case-folding guess.
      expect(guestArg().email).toBe('olena@example.com');
    });

    it('still validates an email that IS supplied (400)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      armCatalogue();

      await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send(manualBody({ name: 'Олена', phone: '+380501234567', email: 'not-an-email' }))
        .expect(400);

      expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
    });

    it('refuses a phone order with no phone number (400)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      armCatalogue();

      await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send(manualBody({ name: 'Олена', email: 'olena@example.com' }))
        .expect(400);

      expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
    });

    it('refuses punctuation in place of a phone number (400)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      armCatalogue();

      await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send(manualBody({ name: 'Олена', phone: '(((((((((' }))
        .expect(400);

      expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
    });

    /**
     * The capability the owner carved out, pinned end to end (TASK-338, restated
     * 2026-09-10; re-checked under TASK-426 after the admin FORM started refusing
     * what this endpoint accepts).
     *
     * `@IsUaPhone` is deliberately NOT on these DTOs: an operator taking an order
     * by phone is given whatever number the customer dictates, and a border-region
     * or roaming one belongs to a real buyer. Strict Ukrainian validation lives on
     * the storefront and contact forms only.
     */
    it('accepts a foreign number for BOTH the contact and the delivery address (201)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      armCatalogue();

      await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          contact: { name: 'Anna Kowalska', phone: '+48 123 456 789' },
          shippingAddress: { ...validAddress, phone: '+48 22 123 4567' },
          items: [{ productId: manualProductId, quantity: 1 }],
        })
        .expect(201);

      // Separators stripped, country code untouched: `normalizeUaPhone` converges
      // Ukrainian spellings and leaves a foreign number as its bare digits.
      expect(guestArg()).toEqual({ name: 'Anna Kowalska', phone: '48123456789' });

      const { shippingAddress } = orderRepositoryMock.createManual.mock.calls[0]?.[0] as {
        shippingAddress: Record<string, unknown>;
      };
      expect(shippingAddress.phone).toBe('48221234567');
    });

    it('accepts an existing account instead of a contact block (201)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      // A real UUID: `userId` is `@IsUUID('loose')`, and the admin panel now fills
      // it from a customer PICKER (TASK-426) instead of asking a human to paste one.
      const pickedUserId = '550e8400-e29b-41d4-a716-446655440001';
      armCatalogue();
      userRepositoryMock.findById.mockResolvedValue({ id: pickedUserId, isActive: true });

      await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          userId: pickedUserId,
          shippingAddress: validAddress,
          items: [{ productId: manualProductId, quantity: 1 }],
        })
        .expect(201);

      expect(orderRepositoryMock.createManual).toHaveBeenCalledWith(
        expect.objectContaining({ userId: pickedUserId }),
        admin.id,
      );
    });

    it('returns 403 for a customer', async () => {
      const token = generateAccessToken(userA.id, userA.role);

      await request(app.getHttpServer())
        .post('/api/admin/orders')
        .set('Authorization', `Bearer ${token}`)
        .send(manualBody({ name: 'Олена', phone: '+380501234567' }))
        .expect(403);

      expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
    });
  });

  // ─── Phone orders and existing orders: the delivery method (TASK-1973) ───────

  describe('admin orders — delivery method (TASK-1973 / 1019 / 1020 / 1806)', () => {
    const manualProductId = '550e8400-e29b-41d4-a716-446655440010';
    const POINT_ID = '6f1c1f4e-6d8c-4c86-9d57-2a3f5f0c9a11';
    const point = {
      id: POINT_ID,
      name: 'Магазин на Хрещатику',
      city: 'Київ',
      address: 'вул. Хрещатик, 1',
      phone: '+380441234567',
      workingHours: 'Пн–Пт 10:00–19:00',
      mapUrl: 'https://maps.example.com/p/1',
    };
    /** NP, pickup and OTHER on; the courier off, as in production. */
    const settingsRow = {
      id: '00000000-0000-0000-0000-000000000003',
      senderCityRef: null,
      senderCityName: null,
      senderWarehouseRef: null,
      defaultWeightKg: 0.5,
      npEnabled: true,
      pickupEnabled: true,
      courierEnabled: false,
      otherEnabled: true,
      courierCityName: null,
      courierPrice: new Prisma.Decimal('0'),
      courierFreeFrom: null,
      createdAt: new Date('2026-09-26T00:00:00Z'),
      updatedAt: new Date('2026-09-26T00:00:00Z'),
    };

    const auth = () => `Bearer ${generateAccessToken(admin.id, admin.role)}`;

    beforeEach(() => {
      prismaServiceMock.deliverySetting.findUnique.mockResolvedValue(settingsRow);
      prismaServiceMock.pickupPoint.findFirst.mockResolvedValue(point);
    });

    describe('POST /api/admin/orders', () => {
      const body = (extra: Record<string, unknown>) => ({
        contact: { name: 'Олена Шевченко', phone: '050 123 4567' },
        shippingAddress: validAddress,
        items: [{ productId: manualProductId, quantity: 2 }],
        ...extra,
      });
      const created = () =>
        orderRepositoryMock.createManual.mock.calls[0]?.[0] as Record<string, unknown> & {
          shippingAddress: Record<string, unknown>;
        };
      const post = (extra: Record<string, unknown>) =>
        request(app.getHttpServer())
          .post('/api/admin/orders')
          .set('Authorization', auth())
          .send(body(extra));

      beforeEach(() => {
        orderRepositoryMock.findOrderableProducts.mockResolvedValue([
          {
            id: manualProductId,
            name: 'iPhone 15 Pro Case',
            price: { toString: () => '29.99' },
            stock: 50,
            isActive: true,
            category: { isActive: true, ancestorsActive: true },
          },
        ]);
        orderRepositoryMock.createManual.mockResolvedValue(makeOrder({ userId: null }));
      });

      it('takes a pickup phone order at an active point, frozen with its map link (201)', async () => {
        await post({ deliveryMethod: 'PICKUP', pickupPointId: POINT_ID }).expect(201);

        expect(prismaServiceMock.pickupPoint.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({ where: { id: POINT_ID, isActive: true } }),
        );
        expect(created()).toMatchObject({
          deliveryMethod: 'PICKUP',
          pickupPointId: POINT_ID,
          shippingCost: 0,
        });
        expect(created().shippingAddress).toMatchObject({
          city: 'Київ',
          address1: 'вул. Хрещатик, 1',
          pickupPointName: 'Магазин на Хрещатику',
          pickupPointMapUrl: 'https://maps.example.com/p/1',
        });
      });

      it('takes an OTHER phone order with the agreed cost in the total (201)', async () => {
        await post({ deliveryMethod: 'OTHER', shippingCost: 150 }).expect(201);

        expect(created()).toMatchObject({ deliveryMethod: 'OTHER', shippingCost: 150 });
        expect(created().shippingAddress).not.toHaveProperty('shippingCostPending');
      });

      it('keeps Nova Poshta out of the total (B-13)', async () => {
        await post({
          deliveryMethod: 'NOVA_POSHTA',
          shippingAddress: { ...validAddress, npCityRef: 'city-ref-1' },
        }).expect(201);

        expect(created()).toMatchObject({ deliveryMethod: 'NOVA_POSHTA', shippingCost: 0 });
        // TASK-2054: the estimate is kept for the letter and the order pages.
        expect(created().shippingAddress).toMatchObject({
          npShippingEstimate: NP_COST.toFixed(2),
        });
      });

      it('refuses a method the shop switched off (400 DELIVERY_METHOD_UNAVAILABLE)', async () => {
        const res = await post({ deliveryMethod: 'COURIER' }).expect(400);

        expect(res.body.error).toBe('DELIVERY_METHOD_UNAVAILABLE');
        expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
      });

      it('refuses Nova Poshta without a city from the directory (400)', async () => {
        const res = await post({ deliveryMethod: 'NOVA_POSHTA' }).expect(400);

        expect(res.body.error).toBe('DELIVERY_NP_CITY_REQUIRED');
        expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
      });

      it('refuses an agreed cost on anything but OTHER (400)', async () => {
        const res = await post({
          deliveryMethod: 'PICKUP',
          pickupPointId: POINT_ID,
          shippingCost: 50,
        }).expect(400);

        expect(res.body.error).toBe('DELIVERY_SHIPPING_COST_NOT_ALLOWED');
      });

      it('refuses a null cost at the DTO — omit it for «to be quoted» (400)', async () => {
        await post({ deliveryMethod: 'OTHER', shippingCost: null }).expect(400);

        expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
      });

      // B-6 §4, locked in (verifier): a legacy phone order with a hand-typed
      // address and no method is OTHER «to be quoted», like a storefront one.
      it('books a legacy free-text phone order (no method) as OTHER «to be quoted»', async () => {
        await post({}).expect(201);

        expect(created()).toMatchObject({ deliveryMethod: 'OTHER', shippingCost: 0 });
        expect(created().shippingAddress).toMatchObject({
          deliveryMethod: 'OTHER',
          carrier: null,
          shippingCostPending: true,
        });
      });

      it('refuses a negative cost at the DTO (400)', async () => {
        await post({ deliveryMethod: 'OTHER', shippingCost: -1 }).expect(400);

        expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
      });
    });

    describe('PATCH /api/admin/orders/:orderId', () => {
      const npSnapshot = {
        ...validAddress,
        npCityRef: 'city-ref-1',
        deliveryMethod: 'NOVA_POSHTA',
        carrier: 'NOVA_POSHTA',
      };
      const VERSION = '2026-01-01T00:00:00.000Z';
      // A delivery edit carries the version it was decided on (ORDER_VERSION_REQUIRED).
      const patch = (payload: Record<string, unknown>) =>
        request(app.getHttpServer())
          .patch('/api/admin/orders/order-e2e-1')
          .set('Authorization', auth())
          .send({ expectedUpdatedAt: VERSION, ...payload });
      const written = () =>
        orderRepositoryMock.updateDetails.mock.calls[0]?.[1] as Record<string, unknown> & {
          shippingAddress: Record<string, unknown>;
        };

      beforeEach(() => {
        orderRepositoryMock.updateDetails.mockResolvedValue(makeOrder());
      });

      it('moves a Nova Poshta order to pickup (200)', async () => {
        orderRepositoryMock.findById.mockResolvedValue(
          makeOrder({ deliveryMethod: 'NOVA_POSHTA', shippingAddress: npSnapshot as never }),
        );

        await patch({
          deliveryMethod: 'PICKUP',
          pickupPointId: POINT_ID,
          shippingAddress: validAddress,
        }).expect(200);

        expect(written()).toMatchObject({
          deliveryMethod: 'PICKUP',
          pickupPointId: POINT_ID,
          shippingCost: 0,
        });
        expect(written().shippingAddress).toMatchObject({
          pickupPointName: 'Магазин на Хрещатику',
          carrier: null,
        });
        expect(written().shippingAddress).not.toHaveProperty('npCityRef');
      });

      it('quotes an OTHER order: cost written, «to be quoted» cleared, operator recorded (200)', async () => {
        orderRepositoryMock.findById.mockResolvedValue(
          makeOrder({
            deliveryMethod: 'OTHER',
            shippingAddress: {
              ...validAddress,
              deliveryMethod: 'OTHER',
              carrier: null,
              shippingCostPending: true,
            } as never,
          }),
        );

        await patch({ shippingCost: 180 }).expect(200);

        expect(orderRepositoryMock.updateDetails).toHaveBeenCalledWith(
          'order-e2e-1',
          {
            shippingAddress: { ...validAddress, deliveryMethod: 'OTHER', carrier: null },
            shippingCost: 180,
          },
          {
            expectedUpdatedAt: new Date(VERSION),
            changedBy: admin.id,
            // The owner holds every key by level (TASK-2375).
            mayCorrectPayments: true,
            confirmBalanceChange: false,
          },
        );
      });

      it('refuses a delivery edit without the version it was decided on (400)', async () => {
        orderRepositoryMock.findById.mockResolvedValue(makeOrder({ deliveryMethod: 'OTHER' }));

        const res = await request(app.getHttpServer())
          .patch('/api/admin/orders/order-e2e-1')
          .set('Authorization', auth())
          .send({ shippingCost: 180 })
          .expect(400);

        // TASK-2537: now a validation error — the token is required for every edit.
        expect(JSON.stringify(res.body.message)).toContain('expectedUpdatedAt');
        expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
      });

      it('refuses a delivery change once the order has shipped (409)', async () => {
        orderRepositoryMock.findById.mockResolvedValue(
          makeOrder({ status: OrderStatus.SHIPPED, deliveryMethod: 'OTHER' }),
        );

        const res = await patch({ shippingCost: 180 }).expect(409);

        // Its own code (review R3), not the anonymous 409 the admin read as stale.
        expect(res.body.error).toBe('ORDER_DELIVERY_LOCKED');
        expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
      });

      it('refuses a delivery change against a colleague’s newer version (409 ORDER_STALE)', async () => {
        orderRepositoryMock.findById.mockResolvedValue(
          makeOrder({ deliveryMethod: 'OTHER', updatedAt: new Date('2026-01-01T00:05:00.000Z') }),
        );

        const res = await patch({ shippingCost: 180 }).expect(409);

        expect(res.body.error).toBe('ORDER_STALE');
        expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
      });

      it('says a live payment link blocks the re-price (409 ORDER_PAYMENT_IN_PROGRESS)', async () => {
        orderRepositoryMock.findById.mockResolvedValue(makeOrder({ deliveryMethod: 'OTHER' }));
        orderRepositoryMock.updateDetails.mockRejectedValue(orderPaymentInProgressError());

        const res = await patch({ shippingCost: 180 }).expect(409);

        expect(res.body.error).toBe('ORDER_PAYMENT_IN_PROGRESS');
      });

      // TASK-2375: re-pricing an order with money received is a money correction.
      describe('on an order with money received (TASK-2375)', () => {
        const manager = { id: 'manager-price-1', role: 'MANAGER' as const };
        const asManager = (payload: Record<string, unknown>) =>
          request(app.getHttpServer())
            .patch('/api/admin/orders/order-e2e-1')
            .set('Authorization', `Bearer ${generateAccessToken(manager.id, manager.role)}`)
            .send({ expectedUpdatedAt: VERSION, ...payload });

        beforeEach(() => {
          orderRepositoryMock.findById.mockResolvedValue(makeOrder({ deliveryMethod: 'OTHER' }));
        });

        afterEach(() => {
          permissionRepositoryMock.setGrants('MANAGER', []);
        });

        it('refuses a staff member with orders:write but without payments:correct (403)', async () => {
          permissionRepositoryMock.setGrants('MANAGER', ['orders:read', 'orders:write']);
          orderRepositoryMock.updateDetails.mockRejectedValue(orderPriceChangeForbiddenError());

          const res = await asManager({ shippingCost: 180, confirmBalanceChange: true }).expect(
            403,
          );

          expect(res.body.error).toBe('ORDER_PRICE_CHANGE_FORBIDDEN');
          expect(orderRepositoryMock.updateDetails.mock.calls[0][2]).toMatchObject({
            mayCorrectPayments: false,
            confirmBalanceChange: true,
          });
        });

        it('passes the confirmed edit of a staff member holding payments:correct (200)', async () => {
          permissionRepositoryMock.setGrants('MANAGER', [
            'orders:read',
            'orders:write',
            'payments:correct',
          ]);

          await asManager({ shippingCost: 180, confirmBalanceChange: true }).expect(200);

          expect(orderRepositoryMock.updateDetails.mock.calls[0][2]).toMatchObject({
            changedBy: manager.id,
            mayCorrectPayments: true,
            confirmBalanceChange: true,
          });
        });

        it('answers an unconfirmed re-price with 409 and the four numbers', async () => {
          const balanceChange = {
            totalBeforeKop: 53_000,
            totalAfterKop: 68_000,
            balanceBeforeKop: 0,
            balanceAfterKop: 15_000,
          };
          orderRepositoryMock.updateDetails.mockRejectedValue(
            new OrderBalanceChangeUnconfirmedException(balanceChange),
          );

          const res = await patch({ shippingCost: 180 }).expect(409);

          expect(res.body.error).toBe('ORDER_BALANCE_CHANGE_UNCONFIRMED');
          expect(res.body.balanceChange).toEqual(balanceChange);
        });

        it('refuses a non-boolean confirmBalanceChange (400)', async () => {
          await patch({ shippingCost: 180, confirmBalanceChange: 'yes' }).expect(400);

          expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
        });
      });
    });
  });

  // ─── PATCH /api/admin/orders/:orderId — the ТТН (TASK-335 / TASK-426) ─────────

  describe('PATCH /api/admin/orders/:orderId', () => {
    /**
     * AD-ORD-18. A Nova Poshta waybill is exactly 14 digits, and the field
     * accepted anything up to 64 characters — while saving one on a SHIPPED order
     * EMAILS THE CUSTOMER their tracking notice, so a typo leaves the building and
     * points the buyer at a page NP knows nothing about.
     */
    it('accepts a 14-digit waybill and stores it without the separators (200)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ trackingNumber: null }));
      orderRepositoryMock.updateDetails.mockResolvedValue(
        makeOrder({ trackingNumber: '20450000000001' }),
      );

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, trackingNumber: '2045 0000 0000 01' })
        .expect(200);

      expect(orderRepositoryMock.updateDetails).toHaveBeenCalledWith(
        'order-e2e-1',
        { trackingNumber: '20450000000001' },
        expect.objectContaining({
          expectedUpdatedAt: new Date(ORDER_VERSION),
          changedBy: admin.id,
        }),
      );
    });

    it('refuses a waybill that is not 14 digits (400)', async () => {
      const token = generateAccessToken(admin.id, admin.role);

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, trackingNumber: '123' })
        .expect(400);

      expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
    });

    it('refuses a note where the waybill belongs (400)', async () => {
      const token = generateAccessToken(admin.id, admin.role);

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, trackingNumber: 'ТТН буде пізніше' })
        .expect(400);

      expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
    });

    /**
     * The rule must not reach fields it was never about (TASK-426, after review).
     *
     * Orders created under TASK-335 carry waybills the 14-digit rule refuses — a
     * short number, or «ТТН уточнюється». The admin details form used to send
     * `trackingNumber` on every save, so such an order could no longer have its
     * INTERNAL NOTES saved at all: the PATCH 400'd on a field the operator never
     * touched. The fix is on the client (it omits an unchanged waybill), and this
     * pins the contract it relies on — an absent key leaves the field alone.
     */
    it('saves the internal notes of an order whose waybill predates the rule (200)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ trackingNumber: 'ТТН уточнюється' }),
      );
      orderRepositoryMock.updateDetails.mockResolvedValue(
        makeOrder({
          trackingNumber: 'ТТН уточнюється',
          internalNotes: 'Передзвонити',
        }),
      );

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, internalNotes: 'Передзвонити' })
        .expect(200);

      expect(orderRepositoryMock.updateDetails).toHaveBeenCalledWith(
        'order-e2e-1',
        { internalNotes: 'Передзвонити' },
        expect.objectContaining({
          expectedUpdatedAt: new Date(ORDER_VERSION),
          changedBy: admin.id,
        }),
      );
      // Not `{ trackingNumber: 'ТТН уточнюється', … }`: the legacy value is not
      // re-sent, so it is never judged — and never rewritten either.
      expect(orderRepositoryMock.updateDetails.mock.calls[0]?.[1]).not.toHaveProperty(
        'trackingNumber',
      );
    });

    it('still lets an operator clear a waybill they saved by mistake (200)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ trackingNumber: '20450000000001' }),
      );
      orderRepositoryMock.updateDetails.mockResolvedValue(makeOrder({ trackingNumber: null }));

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({ expectedUpdatedAt: ORDER_VERSION, trackingNumber: '   ' })
        .expect(200);

      // A blank field means "cleared", not "the empty string".
      expect(orderRepositoryMock.updateDetails).toHaveBeenCalledWith(
        'order-e2e-1',
        { trackingNumber: null },
        expect.objectContaining({
          expectedUpdatedAt: new Date(ORDER_VERSION),
          changedBy: admin.id,
        }),
      );
    });

    // ─── TASK-786: one edit, one guarded write ──────────────────────────────
    const newAddress = {
      firstName: 'Олена',
      lastName: 'Коваль',
      phone: '+380501234567',
      city: 'Львів',
      postalCode: '79000',
      address1: 'вул. Городоцька, 1',
    };

    it('writes the address and the waybill in one call, under the caller’s version (200)', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      const version = new Date('2026-07-28T10:15:30.000Z');
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.PROCESSING, updatedAt: version, trackingNumber: null }),
      );
      orderRepositoryMock.updateDetails.mockResolvedValue(makeOrder());

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({
          shippingAddress: newAddress,
          trackingNumber: '20450000000001',
          expectedUpdatedAt: version.toISOString(),
        })
        .expect(200);

      // Was: updateShippingAddress(…, lock) THEN updateDetails(…, {}) — the
      // second half without the version check.
      expect(orderRepositoryMock.updateDetails).toHaveBeenCalledTimes(1);
      expect(orderRepositoryMock.updateDetails).toHaveBeenCalledWith(
        'order-e2e-1',
        expect.objectContaining({
          shippingAddress: expect.objectContaining({ city: 'Львів' }),
          trackingNumber: '20450000000001',
        }),
        expect.objectContaining({ expectedUpdatedAt: version, changedBy: admin.id }),
      );
    });

    it('409 on a stale version when another operator already entered a waybill — nothing written', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      // The row moved on since the form was loaded: somebody else saved THEIR
      // waybill at 10:20; this operator's form is from 10:15.
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({
          status: OrderStatus.PROCESSING,
          trackingNumber: '20450000000999',
          updatedAt: new Date('2026-07-28T10:20:00.000Z'),
        }),
      );

      const res = await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({
          shippingAddress: newAddress,
          trackingNumber: '20450000000001',
          expectedUpdatedAt: '2026-07-28T10:15:30.000Z',
        })
        .expect(409);

      expect(res.body.error).toBe('ORDER_STALE');
      expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
    });

    it('409 for an address edit on a shipped order — the waybill in the same request is not written either', async () => {
      const token = generateAccessToken(admin.id, admin.role);
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.SHIPPED, trackingNumber: null }),
      );

      await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1')
        .set('Authorization', `Bearer ${token}`)
        .send({
          expectedUpdatedAt: ORDER_VERSION,
          shippingAddress: newAddress,
          trackingNumber: '20450000000001',
        })
        .expect(409);

      expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
    });
  });

  // ─── TASK-2537: every admin order write carries the version it was made from ──
  //
  // Two operators with one order open: without the token the plain status path
  // and a notes-only edit were bare writes by id — the later save silently won.
  describe('admin order writes require the version token (TASK-2537)', () => {
    const auth = () => `Bearer ${generateAccessToken(admin.id, admin.role)}`;

    it('400 for PATCH …/status without expectedUpdatedAt — nothing moves', async () => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status: OrderStatus.CONFIRMED }));

      const res = await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1/status')
        .set('Authorization', auth())
        .send({ status: OrderStatus.PROCESSING })
        .expect(400);

      expect(JSON.stringify(res.body.message)).toContain('expectedUpdatedAt');
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
    });

    it('400 for a notes-only PATCH …/:orderId without expectedUpdatedAt — nothing written', async () => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder());

      const res = await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1')
        .set('Authorization', auth())
        .send({ internalNotes: 'Передзвонити' })
        .expect(400);

      expect(JSON.stringify(res.body.message)).toContain('expectedUpdatedAt');
      expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
    });

    it('409 ORDER_STALE when operator B saves notes over operator A’s newer edit', async () => {
      // Both opened the order at 10:15; A saved first, so the row is at 10:20.
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({
          internalNotes: 'A: клієнт просить дзвінок',
          updatedAt: new Date('2026-07-28T10:20:00.000Z'),
        }),
      );

      const res = await request(app.getHttpServer())
        .patch('/api/admin/orders/order-e2e-1')
        .set('Authorization', auth())
        .send({ internalNotes: 'B: нічого', expectedUpdatedAt: '2026-07-28T10:15:00.000Z' })
        .expect(409);

      expect(res.body.error).toBe('ORDER_STALE');
      expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
    });
  });

  // ─── TASK-2048: «Створити копію» ──────────────────────────────────────────────

  describe('order copy (TASK-2048)', () => {
    const SOURCE_ID = '550e8400-e29b-41d4-a716-446655440020';
    const copyProductId = '550e8400-e29b-41d4-a716-446655440021';
    const adminAuth = () => `Bearer ${generateAccessToken(admin.id, admin.role)}`;

    const source = (status: OrderStatus = OrderStatus.PROCESSING) => ({
      id: SOURCE_ID,
      status,
      restockedAt: null,
      userId: null,
      user: null,
      guestEmail: 'guest@example.com',
      guestPhone: '380501234567',
      guestName: 'Олена Шевченко',
      paymentMethod: 'ON_DELIVERY',
      deliveryMethod: 'OTHER',
      pickupPointId: null,
      shippingAddress: { ...validAddress, deliveryMethod: 'OTHER', carrier: null },
      shippingCost: { toString: () => '0' },
      notes: null,
      paidKop: 0,
      refundedKop: 0,
      items: [
        {
          productId: copyProductId,
          quantity: 1,
          product: {
            id: copyProductId,
            name: 'iPhone 15 Pro Case',
            sku: null,
            price: { toString: () => '549.00' },
            stock: 0,
            isActive: true,
            deletedAt: null,
            category: { isActive: true, ancestorsActive: true },
          },
        },
      ],
    });

    describe('GET /api/admin/orders/:orderId/copy-draft', () => {
      it('answers the prefill in the { data } envelope (200)', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(source());

        const res = await request(app.getHttpServer())
          .get(`/api/admin/orders/${SOURCE_ID}/copy-draft`)
          .set('Authorization', adminAuth())
          .expect(200);

        expect(res.body.data).toMatchObject({
          sourceOrderId: SOURCE_ID,
          canCancelOriginal: true,
          contact: { name: 'Олена Шевченко', phone: '380501234567' },
          // The last unit: shelf 0 + the 1 the original's cancel gives back.
          items: [{ productId: copyProductId, price: '549.00', quantity: 1, stock: 1 }],
          dropped: [],
        });
      });

      it('is a 404 for an unknown order', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(null);

        await request(app.getHttpServer())
          .get(`/api/admin/orders/${SOURCE_ID}/copy-draft`)
          .set('Authorization', adminAuth())
          .expect(404);
      });

      it('is a 403 for a customer', async () => {
        await request(app.getHttpServer())
          .get(`/api/admin/orders/${SOURCE_ID}/copy-draft`)
          .set('Authorization', `Bearer ${generateAccessToken(userA.id, userA.role)}`)
          .expect(403);

        expect(orderRepositoryMock.findCopySource).not.toHaveBeenCalled();
      });
    });

    describe('POST /api/admin/orders with copyOfOrderId', () => {
      const body = (extra: Record<string, unknown> = {}) => ({
        contact: { name: 'Олена Шевченко', phone: '050 123 4567', email: 'guest@example.com' },
        shippingAddress: validAddress,
        items: [{ productId: copyProductId, quantity: 1 }],
        copyOfOrderId: SOURCE_ID,
        cancelOriginal: true,
        ...extra,
      });

      beforeEach(() => {
        orderRepositoryMock.findCopySource.mockResolvedValue(source());
        orderRepositoryMock.findOrderableProducts.mockResolvedValue([
          {
            id: copyProductId,
            name: 'iPhone 15 Pro Case',
            price: { toString: () => '549.00' },
            stock: 0,
            isActive: true,
            category: { isActive: true, ancestorsActive: true },
          },
        ]);
        // The repository double runs the in-transaction hook as the real one does.
        orderRepositoryMock.createManualCopy.mockImplementation(
          async (
            _params: unknown,
            copy: { cancelOriginal: boolean },
            _by: unknown,
            afterCopy?: (tx: unknown, created: unknown, o: { replaced: boolean }) => Promise<void>,
          ) => {
            const order = makeOrder({ id: 'copy-e2e-1', userId: null });
            await afterCopy?.({ tx: true }, order, { replaced: copy.cancelOriginal });
            return { order, offsetKop: 0, replaced: copy.cancelOriginal };
          },
        );
      });

      it('cancels the original and creates the copy in one call (201)', async () => {
        const res = await request(app.getHttpServer())
          .post('/api/admin/orders')
          .set('Authorization', adminAuth())
          .send(body())
          .expect(201);

        expect(res.body.data.id).toBe('copy-e2e-1');
        expect(orderRepositoryMock.createManualCopy).toHaveBeenCalledWith(
          expect.objectContaining({ items: [expect.objectContaining({ price: '549.00' })] }),
          { sourceOrderId: SOURCE_ID, cancelOriginal: true },
          admin.id,
          expect.any(Function),
        );
        expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
        expect(mailOutboxServiceMock.enqueueOrderReplaced).toHaveBeenCalledWith(
          expect.objectContaining({
            to: 'guest@example.com',
            oldOrderId: SOURCE_ID,
            newOrderId: 'copy-e2e-1',
          }),
          { tx: true },
        );
      });

      it('sends no «replaced» letter for an original cancelled long ago (201)', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(source(OrderStatus.CANCELLED));

        await request(app.getHttpServer())
          .post('/api/admin/orders')
          .set('Authorization', adminAuth())
          .send(body({ cancelOriginal: false }))
          .expect(400); // the last unit: shelf 0, nothing released

        orderRepositoryMock.findOrderableProducts.mockResolvedValue([
          {
            id: copyProductId,
            name: 'iPhone 15 Pro Case',
            price: { toString: () => '549.00' },
            stock: 3,
            isActive: true,
            category: { isActive: true, ancestorsActive: true },
          },
        ]);
        await request(app.getHttpServer())
          .post('/api/admin/orders')
          .set('Authorization', adminAuth())
          .send(body({ cancelOriginal: false }))
          .expect(201);

        expect(mailOutboxServiceMock.enqueueOrderReplaced).not.toHaveBeenCalled();
      });

      it('is a 409 when the original shipped in the meantime', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(source(OrderStatus.SHIPPED));

        const res = await request(app.getHttpServer())
          .post('/api/admin/orders')
          .set('Authorization', adminAuth())
          .send(body())
          .expect(409);

        expect(res.body.error).toBe('ORDER_COPY_ORIGINAL_NOT_CANCELLABLE');
        expect(orderRepositoryMock.createManualCopy).not.toHaveBeenCalled();
      });

      it('is a 400 for «cancel the original» with no original', async () => {
        await request(app.getHttpServer())
          .post('/api/admin/orders')
          .set('Authorization', adminAuth())
          .send(body({ copyOfOrderId: undefined }))
          .expect(400);

        expect(orderRepositoryMock.findCopySource).not.toHaveBeenCalled();
      });

      it('is a 404 for an unknown original', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(null);

        await request(app.getHttpServer())
          .post('/api/admin/orders')
          .set('Authorization', adminAuth())
          .send(body())
          .expect(404);
      });
    });
  });
});
