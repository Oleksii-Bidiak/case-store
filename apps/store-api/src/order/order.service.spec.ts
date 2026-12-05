import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import {
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  DeliveryMethod,
  OrderHistoryChangeType,
  OrderHistoryNote,
  OrderRefusalReason,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  PaymentAttemptStatus,
  ReturnDecision,
  ReturnStatus,
} from '@prisma/client';
import { OrderRepository } from './order.repository';
import { OrderLookupRepository } from './order-lookup.repository';
import { OrderService } from './order.service';
import {
  OrderLinesRefusedException,
  ParcelReturnRefusedError,
  PayOnDeliveryRefusedError,
} from './order.errors';
import { confirmsPaymentOfLiveOrder } from './shop-order-ping';
import { OrderEntity, PublicOrderEntity, type PublicOrderRow } from './entities';
import { CartService, type CartWithItems } from '../cart';
import { CartEntity } from '../cart/entities/cart.entity';
import { UserRepository } from '../user/user.repository';
import { NotificationOutboxService } from '../notification-outbox';
import { ShopNotifier } from '../notification/shop-notifier.service';
import { CustomerNotifier } from '../notification/customer-notifier.service';
import {
  DeliveryService,
  DeliveryNotConfiguredException,
  DELIVERY_NOT_CONFIGURED,
} from '../delivery';
import { DiscountService } from '../discount';
import { AddonApplicabilityResolver } from '../addon-service';
import { CheckoutAccountService } from '../auth/checkout-account.service';
import { accountExistsError } from '../auth/checkout-account.errors';
import { PermissionService, type PermissionActor } from '../auth/permissions';
import type { User } from '@prisma/client';
import type {
  OrderActor,
  OrderWithItems,
  PaymentApplyPlan,
  PaymentWithOrderRow,
} from './order.types';
import type { CreateOrderDto } from './dto';
import { PaymentOutcome, type PaymentEventInput } from '../payment/payment.types';

// ─── Constants ────────────────────────────────────────────────────────────────

const USER_ID = 'user-uuid-1';
const OTHER_USER_ID = 'user-uuid-2';
// TASK-251: the acting admin id threaded as `changedBy` into every admin-driven
// status/payment mutation.
const ADMIN_ID = 'admin-uuid-1';
const now = new Date('2026-06-11T12:00:00.000Z');

// TASK-338: createOrder now takes an actor, not a bare user id — exactly one of
// "an account" and "a guest with contact details" (see OrderActor).
const userActor: OrderActor = { type: 'user', userId: USER_ID };
const GUEST_CART_TOKEN = 'guest-cart-token-1';
const guestContact = {
  email: 'guest@example.com',
  phone: '+380671112233',
  name: 'Гість Гостьович',
};
const guestActor: OrderActor = {
  type: 'guest',
  cartToken: GUEST_CART_TOKEN,
  contact: guestContact,
};

const address: CreateOrderDto['shippingAddress'] = {
  firstName: 'Olena',
  lastName: 'Shevchenko',
  phone: '+380501234567',
  address1: 'Нова Пошта, відділення №12',
  city: 'Kyiv',
  country: 'UA',
};

const createDto: CreateOrderDto = { shippingAddress: address };

// ─── Cart mock data ───────────────────────────────────────────────────────────

const cartWithItems: CartWithItems = {
  id: 'cart-uuid-1',
  userId: USER_ID,
  token: null,
  createdAt: now,
  updatedAt: now,
  items: [
    {
      id: 'cart-item-1',
      productId: 'product-uuid-1',
      quantity: 2,
      createdAt: now,
      updatedAt: now,
      addons: [],
      product: {
        id: 'product-uuid-1',
        name: 'iPhone 15 Pro Case',
        price: { toString: () => '29.99' } as never,
        compareAtPrice: null,
        stock: 50,
        isActive: true,
        // TASK-297: checkout re-checks the owning category's status too.
        category: { isActive: true, ancestorsActive: true },
        slug: 'test-product',
        categoryId: 'cat-1',
        images: [],
      },
    },
    {
      id: 'cart-item-2',
      productId: 'product-uuid-2',
      quantity: 1,
      createdAt: now,
      updatedAt: now,
      addons: [],
      product: {
        id: 'product-uuid-2',
        name: 'Screen Protector',
        price: { toString: () => '9.99' } as never,
        compareAtPrice: null,
        stock: 30,
        isActive: true,
        category: { isActive: true, ancestorsActive: true },
        slug: 'test-product',
        categoryId: 'cat-1',
        images: [],
      },
    },
  ],
};

const emptyCart: CartWithItems = { ...cartWithItems, items: [] };

const cartWithLowStock: CartWithItems = {
  ...cartWithItems,
  items: [
    {
      ...cartWithItems.items[0],
      quantity: 5, // exceeds the position stock of 1 below
      product: { ...cartWithItems.items[0].product, stock: 1 },
    },
  ],
};

// ─── Order mock data ──────────────────────────────────────────────────────────

const makeOrder = (overrides: Partial<OrderWithItems> = {}): OrderWithItems => ({
  id: 'order-uuid-1',
  number: 10045,
  userId: USER_ID,
  status: OrderStatus.PENDING,
  paymentStatus: PaymentStatus.PENDING,
  subtotal: { toString: () => '69.97' },
  discount: { toString: () => '0' },
  discountCode: null,
  shippingCost: { toString: () => '0' },
  tax: { toString: () => '0' },
  addonsTotal: { toString: () => '0' },
  total: { toString: () => '69.97' },
  shippingAddress: address as never,
  billingAddress: address as never,
  notes: null,
  createdAt: now,
  updatedAt: now,
  restockedAt: null,
  items: [
    {
      id: 'order-item-1',
      orderId: 'order-uuid-1',
      productId: 'product-uuid-1',
      quantity: 2,
      price: { toString: () => '29.99' },
      createdAt: now,
      product: {
        id: 'product-uuid-1',
        name: 'iPhone 15 Pro Case',
        slug: 'iphone-15-pro-case',
        images: [],
      },
      addons: [],
    },
  ],
  ...overrides,
});

// ─── Mocks ────────────────────────────────────────────────────────────────────

const orderRepositoryMock = {
  createFromCart: jest.fn(),
  findByUserId: jest.fn(),
  findAll: jest.fn(),
  findById: jest.fn(),
  // TASK-1975: the admin history timeline.
  findHistoryByOrderId: jest.fn(),
  findByIdForAdmin: jest.fn(),
  // TASK-338: guest order access + claiming on registration.
  findByAccessTokenHash: jest.fn(),
  // TASK-484: re-issuing a buyer's link.
  rotateAccessToken: jest.fn(),
  // TASK-335/336: waybill + internal notes, and who to email about a shipment.
  updateDetails: jest.fn(),
  findRecipient: jest.fn(),
  // TASK-341: operator-created orders + pre-shipment address correction.
  findOrderableProducts: jest.fn(),
  createManual: jest.fn(),
  // TASK-2048: «Створити копію».
  findCopySource: jest.fn(),
  createManualCopy: jest.fn(),
  // TASK-2049: «Заміна із заліком».
  findReplacementSource: jest.fn(),
  createManualReplacement: jest.fn(),
  claimGuestOrders: jest.fn(),
  updateStatus: jest.fn(),
  cancelAndRestock: jest.fn(),
  reviveAndReserve: jest.fn(),
  // TASK-627: ORDER_RESERVATION_EXPIRY=release.
  releaseReservation: jest.fn(),
  // TASK-620: who set the REFUNDED mark a correction would lift.
  // TASK-330: the payment seam — the order module reads the attempt it is told
  // about and writes the whole application in one go.
  findPaymentWithOrder: jest.fn(),
  applyPaymentOutcome: jest.fn(),
  // TASK-648: the CSV export and the delivery-method facet counts.
  findAllForExport: jest.fn(),
  countByDeliveryMethod: jest.fn(),
  // TASK-2010: the one-click account from the guest success page.
  assignGuestOrderToNewAccount: jest.fn(),
  // TASK-2575: «Посилку повернуто на склад» and the admin detail's canReturnParcel.
  returnParcelToStock: jest.fn(),
  readParcelReturnFacts: jest.fn().mockResolvedValue(null),
  // TASK-2083: «Оплачу при отриманні».
  switchToPayOnDelivery: jest.fn(),
};

// TASK-827: checkout reads the cart through CartService, the one method it uses.
const cartServiceMock: jest.Mocked<Pick<CartService, 'loadForCheckout'>> = {
  loadForCheckout: jest.fn(),
};

// TASK-338: GUEST_ORDER_TOKEN_TTL_DAYS and STORE_CLIENT_URL. Defaults to the
// service's own fallback when a key is not seeded, mirroring ConfigService.
const configValues = new Map<string, unknown>();
const configServiceMock = {
  get: jest.fn((key: string, fallback?: unknown) =>
    configValues.has(key) ? configValues.get(key) : fallback,
  ),
};

const userRepositoryMock = {
  findById: jest.fn(),
};

// The order-confirmation email is now enqueued into the transactional outbox
// (TASK-103-F) INSIDE the order's transaction — no synchronous SMTP send.
const mailOutboxServiceMock = {
  enqueueOrderConfirmation: jest.fn(),
  // TASK-335: the "your parcel is on its way" notice.
  enqueueOrderShipped: jest.fn(),
  // TASK-352 (b): «оплату не отримано».
  enqueueOrderPaymentExpired: jest.fn(),
  // TASK-2048: «Замовлення #старе замінено на #нове».
  enqueueOrderReplaced: jest.fn(),
};

/** Fake transaction client handed to the createFromCart afterCreate hook. */
const txMock = { notificationOutbox: { create: jest.fn() } };

// TASK-677: the shop's Telegram ping, queued in the same hook.
const shopNotifierMock = {
  enqueueNewOrder: jest.fn(),
  enqueueContactMessage: jest.fn(),
  enqueueReturnRequested: jest.fn(),
};

// TASK-680: the buyer's own Telegram messages, next to their letters.
const customerNotifierMock = {
  enqueueOrderConfirmation: jest.fn(),
  enqueueOrderShipped: jest.fn(),
};

/**
 * Default createFromCart behaviour: resolve to a created order AND drive the
 * in-transaction afterCreate hook (so the outbox enqueue runs), mirroring the
 * real repository which invokes the hook inside its `$transaction`.
 */
const resolveCreateWithHook = (order: OrderWithItems = makeOrder()) =>
  orderRepositoryMock.createFromCart.mockImplementation(
    async (
      _params: unknown,
      afterCreate?: (tx: unknown, created: OrderWithItems) => Promise<void>,
    ) => {
      if (afterCreate) await afterCreate(txMock, order);
      return order;
    },
  );

const deliveryServiceMock = {
  estimateShipping: jest.fn(),
  // TASK-643: which methods are on offer + courier terms, and the pickup point.
  getMethodSettings: jest.fn(),
  resolveActivePickupPoint: jest.fn(),
};

/** The schema defaults (TASK-642): Nova Poshta and the free-text path on. */
const DEFAULT_METHOD_SETTINGS = {
  enabledMethods: ['NOVA_POSHTA', 'OTHER'],
  courier: { price: '0.00', freeFrom: null, cityName: null },
};

const discountServiceMock = {
  computeDiscount: jest.fn(),
  redeem: jest.fn(),
};

// TASK-2010: the account a guest creates at checkout — the auth module's side.
const checkoutAccountsMock = {
  assertNoAccount: jest.fn(),
  createPasswordless: jest.fn(),
  issueSetupLink: jest.fn(),
  startSession: jest.fn(),
};

// TASK-2375: whether the operator may re-price an order with money received.
const permissionServiceMock = {
  actorHasPermission: jest.fn().mockReturnValue(false),
};

/** The operator behind an admin edit, as `PermissionGuard` resolved them. */
const staffActor: PermissionActor = {
  id: 'manager-1',
  email: 'manager@example.com',
  role: 'MANAGER',
  isOwner: false,
  permissions: new Set(['orders:read', 'orders:write']),
};

// TASK-483: the public lookup's own repository — one method, deliberately.
const orderLookupRepositoryMock = {
  findByNumberAndPhone: jest.fn(),
};

const pinoLoggerMock = {
  setContext: jest.fn(),
  info: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
};

const recipient = {
  id: USER_ID,
  email: 'olena@example.com',
  firstName: 'Olena',
  lastName: 'Shevchenko',
  isActive: true,
} as User;

const bannedUser = { ...recipient, isActive: false } as User;

// AddonApplicabilityResolver mock (TASK-174) — the order re-resolves each line's
// add-ons fresh at creation time before freezing them into OrderItemAddon rows.
const addonResolverMock = {
  resolveForProduct: jest.fn(),
  resolveForProducts: jest.fn().mockResolvedValue(new Map()),
};

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('OrderService', () => {
  let service: OrderService;

  beforeEach(async () => {
    jest.clearAllMocks();
    configValues.clear();
    // Default: no add-on applies to anything (TASK-174). Individual add-on tests
    // override this.
    addonResolverMock.resolveForProducts.mockResolvedValue(new Map());
    // TASK-643: a shop that never opened the delivery settings screen.
    deliveryServiceMock.getMethodSettings.mockResolvedValue(DEFAULT_METHOD_SETTINGS);
    deliveryServiceMock.resolveActivePickupPoint.mockResolvedValue(null);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrderService,
        { provide: OrderRepository, useValue: orderRepositoryMock },
        { provide: OrderLookupRepository, useValue: orderLookupRepositoryMock },
        { provide: CartService, useValue: cartServiceMock },
        { provide: UserRepository, useValue: userRepositoryMock },
        { provide: NotificationOutboxService, useValue: mailOutboxServiceMock },
        { provide: AddonApplicabilityResolver, useValue: addonResolverMock },
        { provide: DeliveryService, useValue: deliveryServiceMock },
        { provide: DiscountService, useValue: discountServiceMock },
        { provide: ConfigService, useValue: configServiceMock },
        { provide: PinoLogger, useValue: pinoLoggerMock },
        { provide: ShopNotifier, useValue: shopNotifierMock },
        { provide: CustomerNotifier, useValue: customerNotifierMock },
        { provide: CheckoutAccountService, useValue: checkoutAccountsMock },
        { provide: PermissionService, useValue: permissionServiceMock },
      ],
    }).compile();

    service = module.get<OrderService>(OrderService);
  });

  // ─── createOrder ──────────────────────────────────────────────────────────

  describe('createOrder', () => {
    // The placing user is fetched and active-checked before any cart work
    // (TASK-150). Seed an active account so the happy-path cases reach the cart.
    beforeEach(() => {
      userRepositoryMock.findById.mockResolvedValue(recipient);
    });

    it('should create an order from the cart and return an OrderEntity', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());

      const result = await service.createOrder(userActor, createDto);

      expect(result).toBeInstanceOf(OrderEntity);
      expect(result.userId).toBe(USER_ID);
      expect(result.status).toBe(OrderStatus.PENDING);
      // A signed-in buyer's cart is loaded by their account id (TASK-827).
      expect(cartServiceMock.loadForCheckout).toHaveBeenCalledWith({
        type: 'user',
        userId: USER_ID,
      });
    });

    it('should pass the cart id, items and address to the repository', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());

      await service.createOrder(userActor, createDto);

      expect(orderRepositoryMock.createFromCart).toHaveBeenCalledWith(
        {
          userId: USER_ID,
          cartId: 'cart-uuid-1',
          cartItems: cartWithItems.items,
          // TASK-174: no line has a selected add-on in this fixture, so the
          // snapshot map is empty — but it is always passed.
          addonsByCartItemId: new Map(),
          // TASK-643: a request with no method and no NP city is free text →
          // OTHER, and its address snapshot says the shipping is still to be
          // quoted rather than letting the 0 below read as "free delivery".
          shippingAddress: {
            ...address,
            deliveryMethod: 'OTHER',
            carrier: null,
            shippingCostPending: true,
          },
          billingAddress: undefined,
          notes: undefined,
          // TASK-330: a request that never mentions payment is cash on delivery,
          // and cash on delivery holds its reservation indefinitely.
          paymentMethod: 'ON_DELIVERY',
          reservationExpiresAt: null,
          deliveryMethod: 'OTHER',
          // A decided zero, passed explicitly — not a repository default.
          shippingCost: 0,
        },
        // TASK-103-F: in-transaction outbox-enqueue hook passed as 2nd arg.
        expect.any(Function),
      );
    });

    // ── Regression guard for a bug that survived an entire wave ────────────────
    // `paymentMethod` and `reservationExpiresAt` were both declared, both wired
    // through the repository, and both never written by this path. Because
    // `findExpiredReservations` matches on BOTH an ONLINE/INSTALLMENTS method AND
    // a non-null deadline, the auto-cancel worker could not match a single row: it
    // ran every minute, cancelled nothing, logged nothing, and stock held by
    // abandoned card payments was never returned. Every test was green throughout.
    // These two assertions are what would have caught it.
    it('starts the reservation countdown for a card order', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());

      // An NP-routed order: a free-text (OTHER) order may not be paid online at
      // all (TASK-643 matrix).
      deliveryServiceMock.estimateShipping.mockResolvedValue({ cost: '60.00', etaDays: 2 });

      const before = Date.now();
      await service.createOrder(userActor, {
        shippingAddress: { ...address, npCityRef: 'city-ref-1' },
        paymentMethod: 'ONLINE',
      });

      const [params] = orderRepositoryMock.createFromCart.mock.calls[0] as [
        { paymentMethod?: string; reservationExpiresAt?: Date | null },
      ];
      expect(params.paymentMethod).toBe('ONLINE');
      expect(params.reservationExpiresAt).toBeInstanceOf(Date);
      // Default window is 30 minutes; assert a range rather than an exact instant
      // so the test does not depend on how long the call took.
      const deadline = (params.reservationExpiresAt as Date).getTime();
      expect(deadline).toBeGreaterThan(before + 29 * 60_000);
      expect(deadline).toBeLessThan(before + 31 * 60_000);
    });

    it('never starts a countdown for cash on delivery', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());

      await service.createOrder(userActor, { ...createDto, paymentMethod: 'ON_DELIVERY' });

      const [params] = orderRepositoryMock.createFromCart.mock.calls[0] as [
        { reservationExpiresAt?: Date | null },
      ];
      // The owner's hybrid: a shopper who has promised nothing yet keeps their
      // reservation until an operator decides otherwise.
      expect(params.reservationExpiresAt).toBeNull();
    });

    // TASK-2047 (R2): a bank transfer arrives by hand like cash on delivery, so
    // there is no card page to abandon and nothing to auto-cancel.
    it('never starts a countdown for a bank transfer', () => {
      expect(service['resolveReservationDeadline'](PaymentMethod.BANK_TRANSFER)).toBeNull();
      expect(service['resolveReservationDeadline'](PaymentMethod.ONLINE)).toBeInstanceOf(Date);
    });

    it('books a free-text order (no npCityRef) as OTHER at an explicit 0, without asking NP', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());

      await service.createOrder(userActor, createDto);

      expect(deliveryServiceMock.estimateShipping).not.toHaveBeenCalled();
      expect(orderRepositoryMock.createFromCart.mock.calls[0][0]).toMatchObject({
        deliveryMethod: 'OTHER',
        shippingCost: 0,
      });
    });

    // ── TASK-2054 (owner decision B-13): the NP estimate is a reference only ──
    // The recipient pays Nova Poshta at the branch, at NP's tariff. Booking the
    // estimate as `shippingCost` put it into `total` — the amount LiqPay signs
    // and the cash-on-delivery the operator collects — so the buyer paid for
    // delivery twice. The estimate now lives in the snapshot, and only there.

    it('books Nova Poshta at 0 and keeps the estimate in the snapshot', async () => {
      const npDto: CreateOrderDto = {
        shippingAddress: { ...address, npCityRef: 'city-ref-1', npWarehouseRef: 'wh-ref-1' },
      };
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());
      deliveryServiceMock.estimateShipping.mockResolvedValue({ cost: '60.00', etaDays: 2 });

      await service.createOrder(userActor, npDto);

      expect(deliveryServiceMock.estimateShipping).toHaveBeenCalledWith('city-ref-1');
      const [params] = orderRepositoryMock.createFromCart.mock.calls[0] as [
        { shippingCost: number; shippingAddress: Record<string, unknown> },
      ];
      expect(params.shippingCost).toBe(0);
      expect(params.shippingAddress).toMatchObject({ npShippingEstimate: '60.00' });
    });

    describe('when the estimate is not available — the order goes through without it', () => {
      const npDto: CreateOrderDto = {
        shippingAddress: { ...address, npCityRef: 'city-ref-1' },
      };

      beforeEach(() => {
        cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
        orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());
      });

      // TASK-337 used to let "not configured" out: a 0 then meant the shop paying
      // for delivery from its own pocket. No money depends on the estimate any
      // more, so a missing key costs the buyer a hint, not the shop a parcel.
      it.each([
        ['Nova Poshta is down', new Error('NP down')],
        ['the delivery module was never configured', new DeliveryNotConfiguredException()],
        [
          'the not-configured error arrives duck-typed',
          Object.assign(new Error('Nova Poshta delivery is not configured'), {
            code: DELIVERY_NOT_CONFIGURED,
          }),
        ],
      ])('%s', async (_case, error) => {
        deliveryServiceMock.estimateShipping.mockRejectedValue(error);

        await service.createOrder(userActor, npDto);

        const [params] = orderRepositoryMock.createFromCart.mock.calls[0] as [
          { shippingCost: number; shippingAddress: Record<string, unknown> },
        ];
        expect(params.shippingCost).toBe(0);
        expect(params.shippingAddress).not.toHaveProperty('npShippingEstimate');
      });

      // DeliveryService degrades to '0.00' outside production and on a courier
      // hiccup — that is "no estimate", not "delivery costs 0 ₴".
      it('a 0.00 estimate', async () => {
        deliveryServiceMock.estimateShipping.mockResolvedValue({ cost: '0.00', etaDays: null });

        await service.createOrder(userActor, npDto);

        const [params] = orderRepositoryMock.createFromCart.mock.calls[0] as [
          { shippingAddress: Record<string, unknown> },
        ];
        expect(params.shippingAddress).not.toHaveProperty('npShippingEstimate');
      });
    });

    // ─── TASK-079 discount integration ────────────────────────────────────────

    it('recomputes a promo code and forwards the discount to the repository', async () => {
      const discountDto: CreateOrderDto = { shippingAddress: address, discountCode: 'SUMMER10' };
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());
      discountServiceMock.computeDiscount.mockResolvedValue({
        discount: { id: 'd1', code: 'SUMMER10', type: 'PERCENT' },
        amount: '3.00',
      });

      await service.createOrder(userActor, discountDto);

      // Subtotal is computed server-side (29.99 × 2 + 9.99 × 1 = 69.97) and
      // passed to the authoritative recompute — never a client-sent amount.
      // TASK-2010: with the order phone, normalised — half of "per customer".
      expect(discountServiceMock.computeDiscount).toHaveBeenCalledWith(
        'SUMMER10',
        '69.97',
        USER_ID,
        '380501234567',
      );
      expect(orderRepositoryMock.createFromCart).toHaveBeenCalledWith(
        expect.objectContaining({
          discount: expect.objectContaining({ amount: '3.00', code: 'SUMMER10' }),
        }),
        // TASK-103: createFromCart now also receives the in-transaction
        // afterCreate callback (mail-outbox enqueue) as a second argument.
        expect.any(Function),
      );
    });

    it('recomputes the discount on the same subtotal the cart (and so the preview) shows (TASK-807)', async () => {
      // The discount preview reads cart.totals.subtotal (CartEntity); checkout
      // recomputes from the raw cart rows. Prices that float-multiply badly
      // (0.07 × 3, 19.99 × 7) must still land on one number in both places.
      const trickyCart: CartWithItems = {
        ...cartWithItems,
        items: [
          {
            ...cartWithItems.items[0],
            quantity: 3,
            product: {
              ...cartWithItems.items[0].product,
              price: { toString: () => '0.07' } as never,
            },
          },
          {
            ...cartWithItems.items[1],
            quantity: 7,
            product: {
              ...cartWithItems.items[1].product,
              price: { toString: () => '19.99' } as never,
            },
          },
        ],
      };
      const discountDto: CreateOrderDto = { shippingAddress: address, discountCode: 'SUMMER10' };
      cartServiceMock.loadForCheckout.mockResolvedValue(trickyCart);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());
      discountServiceMock.computeDiscount.mockResolvedValue({
        discount: { id: 'd1', code: 'SUMMER10', type: 'PERCENT' },
        amount: '3.00',
      });

      await service.createOrder(userActor, discountDto);

      const previewSubtotal = CartEntity.fromPrisma(trickyCart).totals.subtotal;
      expect(previewSubtotal).toBe('140.14');
      expect(discountServiceMock.computeDiscount).toHaveBeenCalledWith(
        'SUMMER10',
        previewSubtotal,
        USER_ID,
        '380501234567',
      );
    });

    it('binds a redeem closure that delegates to DiscountService.redeem', async () => {
      const discountDto: CreateOrderDto = { shippingAddress: address, discountCode: 'SUMMER10' };
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());
      discountServiceMock.computeDiscount.mockResolvedValue({
        discount: { id: 'd1', code: 'SUMMER10', type: 'PERCENT' },
        amount: '3.00',
      });

      await service.createOrder(userActor, discountDto);

      const params = orderRepositoryMock.createFromCart.mock.calls[0][0];
      const fakeTx = {} as never;
      // The repository hands the closure the order's owner (TASK-2010: for a
      // checkout sign-up that account exists only inside the transaction).
      await params.discount.redeem('order-1', fakeTx, USER_ID);
      expect(discountServiceMock.redeem).toHaveBeenCalledWith(
        'd1',
        USER_ID,
        'order-1',
        fakeTx,
        '380501234567',
      );
    });

    it('refuses to redeem for an order without an owner (DISCOUNT_ACCOUNT_REQUIRED)', async () => {
      const discountDto: CreateOrderDto = { shippingAddress: address, discountCode: 'SUMMER10' };
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());
      discountServiceMock.computeDiscount.mockResolvedValue({
        discount: { id: 'd1', code: 'SUMMER10', type: 'PERCENT' },
        amount: '3.00',
      });

      await service.createOrder(userActor, discountDto);

      const params = orderRepositoryMock.createFromCart.mock.calls[0][0];
      await expect(params.discount.redeem('order-1', {} as never, null)).rejects.toMatchObject({
        response: expect.objectContaining({ error: 'DISCOUNT_ACCOUNT_REQUIRED' }),
      });
      expect(discountServiceMock.redeem).not.toHaveBeenCalled();
    });

    it('does not touch the discount service when no code is supplied', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());

      await service.createOrder(userActor, createDto);

      expect(discountServiceMock.computeDiscount).not.toHaveBeenCalled();
      expect(orderRepositoryMock.createFromCart.mock.calls[0][0]).not.toHaveProperty('discount');
    });

    it('should throw NotFoundException when the user has no cart', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(null);

      await expect(service.createOrder(userActor, createDto)).rejects.toThrow(NotFoundException);
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException CART_EMPTY when the cart is empty', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(emptyCart);

      const error = await service.createOrder(userActor, createDto).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({ error: 'CART_EMPTY' });
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when a position has insufficient stock', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithLowStock);

      await expect(service.createOrder(userActor, createDto)).rejects.toThrow(
        OrderLinesRefusedException,
      );
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    // ─── TASK-297: on-sale re-check at checkout ───────────────────────────────
    // A line withdrawn from sale AFTER it entered the cart must not convert into
    // an order. The add-to-cart / GET /cart gates never re-run for an existing
    // line, so createOrder is the authoritative backstop — no order, no stock
    // decrement, no confirmation email.

    it('should throw BadRequestException when a line product has been deactivated (TASK-297)', async () => {
      const cartWithInactiveProduct: CartWithItems = {
        ...cartWithItems,
        items: [
          {
            ...cartWithItems.items[0],
            product: { ...cartWithItems.items[0].product, isActive: false },
          },
        ],
      };
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithInactiveProduct);

      await expect(service.createOrder(userActor, createDto)).rejects.toThrow(
        OrderLinesRefusedException,
      );
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when a line category has been withdrawn from sale (TASK-297)', async () => {
      // The product itself is still active — only its category was deactivated.
      const cartWithWithdrawnCategory: CartWithItems = {
        ...cartWithItems,
        items: [
          {
            ...cartWithItems.items[0],
            product: {
              ...cartWithItems.items[0].product,
              isActive: true,
              category: { isActive: false, ancestorsActive: true },
            },
          },
        ],
      };
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithWithdrawnCategory);

      await expect(service.createOrder(userActor, createDto)).rejects.toThrow(
        OrderLinesRefusedException,
      );
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when an ANCESTOR of the line category was withdrawn (TASK-1032)', async () => {
      // Product and its own category are active — only a parent was deactivated.
      const cartUnderWithdrawnParent: CartWithItems = {
        ...cartWithItems,
        items: [
          {
            ...cartWithItems.items[0],
            product: {
              ...cartWithItems.items[0].product,
              isActive: true,
              category: { isActive: true, ancestorsActive: false },
            },
          },
        ],
      };
      cartServiceMock.loadForCheckout.mockResolvedValue(cartUnderWithdrawnParent);

      await expect(service.createOrder(userActor, createDto)).rejects.toThrow(
        OrderLinesRefusedException,
      );
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    // ─── TASK-2442: coded line refusals ─────────────────────────────────────────

    it('refuses a short line with INSUFFICIENT_STOCK, the line and a Ukrainian sentence', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithLowStock);

      const error = (await service
        .createOrder(userActor, createDto)
        .catch((e: unknown) => e)) as OrderLinesRefusedException;

      expect(error).toBeInstanceOf(OrderLinesRefusedException);
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toEqual({
        error: 'INSUFFICIENT_STOCK',
        message: 'Товару «iPhone 15 Pro Case» лишилось лише 1 шт. — зменште кількість',
      });
      expect(error.lines).toEqual([
        {
          productId: 'product-uuid-1',
          name: 'iPhone 15 Pro Case',
          reason: 'INSUFFICIENT_STOCK',
          available: 1,
        },
      ]);
    });

    it('reports every failing line at once — any withdrawn line makes it PRODUCT_UNAVAILABLE', async () => {
      const [first, second] = cartWithItems.items;
      cartServiceMock.loadForCheckout.mockResolvedValue({
        ...cartWithItems,
        items: [
          { ...first, quantity: 5, product: { ...first.product, stock: 2 } },
          { ...second, product: { ...second.product, isActive: false } },
        ],
      });

      const error = (await service
        .createOrder(userActor, createDto)
        .catch((e: unknown) => e)) as OrderLinesRefusedException;

      expect(error).toBeInstanceOf(OrderLinesRefusedException);
      expect(error.getResponse()).toEqual({
        error: 'PRODUCT_UNAVAILABLE',
        message:
          'Змінилась наявність товарів у кошику («iPhone 15 Pro Case» — лише 2 шт., ' +
          '«Screen Protector» — не продається) — перегляньте кошик',
      });
      expect(error.lines).toEqual([
        {
          productId: 'product-uuid-1',
          name: 'iPhone 15 Pro Case',
          reason: 'INSUFFICIENT_STOCK',
          available: 2,
        },
        { productId: 'product-uuid-2', name: 'Screen Protector', reason: 'UNAVAILABLE' },
      ]);
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('reports a withdrawn line as UNAVAILABLE even when it is also short', async () => {
      const [first] = cartWithItems.items;
      cartServiceMock.loadForCheckout.mockResolvedValue({
        ...cartWithItems,
        items: [
          { ...first, quantity: 5, product: { ...first.product, stock: 0, isActive: false } },
        ],
      });

      const error = (await service
        .createOrder(userActor, createDto)
        .catch((e: unknown) => e)) as OrderLinesRefusedException;

      expect(error.getResponse()).toEqual({
        error: 'PRODUCT_UNAVAILABLE',
        message: 'Товар «iPhone 15 Pro Case» більше не продається — приберіть його з кошика',
      });
      expect(error.lines).toEqual([
        { productId: 'product-uuid-1', name: 'iPhone 15 Pro Case', reason: 'UNAVAILABLE' },
      ]);
    });
  });

  // ─── createOrder → ban enforcement (TASK-150) ───────────────────────────────
  // A deactivated account must not place an order even while it still holds a
  // non-expired access token. The guard runs FIRST — before cart lookup or any
  // write — so a banned user never touches inventory.

  // ─── createOrder → delivery methods (TASK-643) ──────────────────────────────
  // The server resolves the method, validates it against the shop's settings and
  // the delivery × payment matrix BEFORE any write, prices it itself (the client
  // never sends a price), and snapshots it into the order's address.

  describe('createOrder — delivery methods (TASK-643)', () => {
    // 29.99 × 2 + 9.99 × 1 — the product subtotal of `cartWithItems`.
    const SUBTOTAL = '69.97';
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
    const allEnabled = (
      courier: { price: string; freeFrom: string | null } = {
        price: '120.00',
        freeFrom: null,
      },
    ) => ({
      enabledMethods: ['NOVA_POSHTA', 'PICKUP', 'COURIER', 'OTHER'],
      courier: { ...courier, cityName: 'Київ' },
    });
    const npAddress = { ...address, npCityRef: 'city-ref-1', npWarehouseRef: 'wh-ref-1' };

    /** The params createFromCart received. */
    const created = () =>
      orderRepositoryMock.createFromCart.mock.calls[0][0] as Record<string, unknown> & {
        shippingAddress: Record<string, unknown>;
      };

    /** The rejection a call produced — fails the test if it resolved. */
    async function rejectionOf(promise: Promise<unknown>): Promise<BadRequestException> {
      try {
        await promise;
      } catch (err) {
        return err as BadRequestException;
      }
      throw new Error('expected createOrder to reject');
    }

    /** Asserts a 400 with a stable code and a shopper-readable Ukrainian message. */
    function expectDelivery400(err: BadRequestException, code: string): void {
      expect(err).toBeInstanceOf(BadRequestException);
      const body = err.getResponse() as { error: string; message: unknown };
      expect(body.error).toBe(code);
      // The storefront shows this string verbatim (use-checkout.ts), so it must
      // be one sentence of Ukrainian, not a code or an array.
      expect(typeof body.message).toBe('string');
      expect(body.message).toMatch(/[а-щьюяєіїґ]/i);
      // Refused before anything was written or priced.
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    }

    beforeEach(() => {
      userRepositoryMock.findById.mockResolvedValue(recipient);
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      resolveCreateWithHook();
      deliveryServiceMock.estimateShipping.mockResolvedValue({ cost: '60.00', etaDays: 2 });
    });

    // ── Resolution ──────────────────────────────────────────────────────────

    describe('method resolution', () => {
      it('derives NOVA_POSHTA from an NP city when no method is sent — the legacy checkout', async () => {
        await service.createOrder(userActor, { shippingAddress: npAddress });

        expect(deliveryServiceMock.estimateShipping).toHaveBeenCalledWith('city-ref-1');
        expect(created()).toMatchObject({ deliveryMethod: 'NOVA_POSHTA', shippingCost: 0 });
        expect(created()).not.toHaveProperty('pickupPointId');
      });

      it('derives OTHER from a free-text address and books 0 without asking NP', async () => {
        await service.createOrder(userActor, createDto);

        expect(deliveryServiceMock.estimateShipping).not.toHaveBeenCalled();
        expect(created()).toMatchObject({ deliveryMethod: 'OTHER', shippingCost: 0 });
      });

      it('treats an empty npCityRef as absent (derived OTHER)', async () => {
        await service.createOrder(userActor, { shippingAddress: { ...address, npCityRef: '' } });

        expect(deliveryServiceMock.estimateShipping).not.toHaveBeenCalled();
        expect(created()).toMatchObject({ deliveryMethod: 'OTHER' });
      });

      it('uses an explicit NOVA_POSHTA as is: 0 in the total, the estimate in the snapshot', async () => {
        await service.createOrder(userActor, {
          shippingAddress: npAddress,
          deliveryMethod: 'NOVA_POSHTA',
        });

        expect(created()).toMatchObject({ deliveryMethod: 'NOVA_POSHTA', shippingCost: 0 });
        expect(created().shippingAddress).toMatchObject({ npShippingEstimate: '60.00' });
      });

      it('refuses an explicit NOVA_POSHTA without an NP city instead of booking a silent 0', async () => {
        const err = await rejectionOf(
          service.createOrder(userActor, {
            shippingAddress: address,
            deliveryMethod: 'NOVA_POSHTA',
          }),
        );

        expectDelivery400(err, 'DELIVERY_NP_CITY_REQUIRED');
        expect(deliveryServiceMock.estimateShipping).not.toHaveBeenCalled();
      });
    });

    // ── Enabled flags ───────────────────────────────────────────────────────

    describe('a method the shop switched off', () => {
      const requests = {
        NOVA_POSHTA: { shippingAddress: npAddress, deliveryMethod: 'NOVA_POSHTA' },
        PICKUP: { shippingAddress: address, deliveryMethod: 'PICKUP', pickupPointId: POINT_ID },
        COURIER: { shippingAddress: address, deliveryMethod: 'COURIER' },
        OTHER: { shippingAddress: address, deliveryMethod: 'OTHER' },
      } as const satisfies Record<string, CreateOrderDto>;

      it.each(Object.keys(requests) as Array<keyof typeof requests>)(
        'refuses an explicit %s with 400 DELIVERY_METHOD_UNAVAILABLE',
        async (method) => {
          deliveryServiceMock.getMethodSettings.mockResolvedValue({
            ...allEnabled(),
            enabledMethods: allEnabled().enabledMethods.filter((m) => m !== method),
          });
          deliveryServiceMock.resolveActivePickupPoint.mockResolvedValue(point);

          const err = await rejectionOf(service.createOrder(userActor, requests[method]));

          expectDelivery400(err, 'DELIVERY_METHOD_UNAVAILABLE');
        },
      );

      // TASK-1097 (owner decision 2026-10-05): a city typed by hand because Nova
      // Poshta was unreachable is not the shopper choosing «Інша доставка» — it is
      // the storefront's fallback, and switching OTHER off must not close it.
      it('ACCEPTS a DERIVED OTHER (manual city, NP unavailable) while OTHER is off — TASK-1097', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue({
          ...DEFAULT_METHOD_SETTINGS,
          enabledMethods: ['NOVA_POSHTA'],
        });

        await service.createOrder(userActor, createDto);

        expect(deliveryServiceMock.estimateShipping).not.toHaveBeenCalled();
        expect(created()).toMatchObject({ deliveryMethod: 'OTHER', shippingCost: 0 });
        // Still an operator-quoted order, said so on the record.
        expect(created().shippingAddress).toMatchObject({ shippingCostPending: true });
      });

      it('still runs the payment matrix on a DERIVED OTHER while OTHER is off — TASK-1097', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue({
          ...DEFAULT_METHOD_SETTINGS,
          enabledMethods: ['NOVA_POSHTA'],
        });

        const err = await rejectionOf(
          service.createOrder(userActor, { shippingAddress: address, paymentMethod: 'ONLINE' }),
        );

        expectDelivery400(err, 'DELIVERY_PAYMENT_NOT_ALLOWED');
      });

      // The fallback exists for a Nova Poshta OUTAGE — with NP switched off there
      // is no outage to fall back from, and a request without a method must not
      // become a way to book a method the owner closed.
      it('refuses a DERIVED OTHER while both NP and OTHER are off — TASK-1097', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue({
          ...allEnabled(),
          enabledMethods: ['PICKUP', 'COURIER'],
        });

        const err = await rejectionOf(service.createOrder(userActor, createDto));

        expectDelivery400(err, 'DELIVERY_METHOD_UNAVAILABLE');
        expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
      });

      it('still refuses an EXPLICIT OTHER while OTHER is off — TASK-1097', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue({
          ...DEFAULT_METHOD_SETTINGS,
          enabledMethods: ['NOVA_POSHTA'],
        });

        const err = await rejectionOf(
          service.createOrder(userActor, { shippingAddress: address, deliveryMethod: 'OTHER' }),
        );

        expectDelivery400(err, 'DELIVERY_METHOD_UNAVAILABLE');
      });

      it('refuses a DERIVED NOVA_POSHTA (legacy NP checkout) while NP is off', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue({
          ...DEFAULT_METHOD_SETTINGS,
          enabledMethods: ['OTHER'],
        });

        const err = await rejectionOf(
          service.createOrder(userActor, { shippingAddress: npAddress }),
        );

        expectDelivery400(err, 'DELIVERY_METHOD_UNAVAILABLE');
        expect(deliveryServiceMock.estimateShipping).not.toHaveBeenCalled();
      });
    });

    // ── Delivery × payment matrix ───────────────────────────────────────────

    describe('the delivery × payment matrix', () => {
      it.each(['ONLINE', 'INSTALLMENTS'] as const)(
        'refuses OTHER + %s — there is no final amount to sign',
        async (paymentMethod) => {
          const err = await rejectionOf(
            service.createOrder(userActor, {
              shippingAddress: address,
              deliveryMethod: 'OTHER',
              paymentMethod,
            }),
          );

          expectDelivery400(err, 'DELIVERY_PAYMENT_NOT_ALLOWED');
        },
      );

      it('refuses a DERIVED OTHER (free-text city) paid ONLINE — owner-approved', async () => {
        const err = await rejectionOf(
          service.createOrder(userActor, { shippingAddress: address, paymentMethod: 'ONLINE' }),
        );

        expectDelivery400(err, 'DELIVERY_PAYMENT_NOT_ALLOWED');
      });

      it('lets OTHER be paid on delivery', async () => {
        await service.createOrder(userActor, {
          shippingAddress: address,
          deliveryMethod: 'OTHER',
          paymentMethod: 'ON_DELIVERY',
        });

        expect(created()).toMatchObject({ deliveryMethod: 'OTHER', paymentMethod: 'ON_DELIVERY' });
      });

      it('lets COURIER be paid ONLINE', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue(allEnabled());

        await service.createOrder(userActor, {
          shippingAddress: address,
          deliveryMethod: 'COURIER',
          paymentMethod: 'ONLINE',
        });

        expect(created()).toMatchObject({ deliveryMethod: 'COURIER', paymentMethod: 'ONLINE' });
      });
    });

    // ── PICKUP ──────────────────────────────────────────────────────────────

    describe('PICKUP', () => {
      beforeEach(() => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue(allEnabled());
      });

      it('requires a pickup point', async () => {
        const err = await rejectionOf(
          service.createOrder(userActor, { shippingAddress: address, deliveryMethod: 'PICKUP' }),
        );

        expectDelivery400(err, 'DELIVERY_PICKUP_POINT_REQUIRED');
      });

      it('refuses a point that is missing or deactivated', async () => {
        deliveryServiceMock.resolveActivePickupPoint.mockResolvedValue(null);

        const err = await rejectionOf(
          service.createOrder(userActor, {
            shippingAddress: address,
            deliveryMethod: 'PICKUP',
            pickupPointId: POINT_ID,
          }),
        );

        expectDelivery400(err, 'DELIVERY_PICKUP_POINT_UNAVAILABLE');
        expect(deliveryServiceMock.resolveActivePickupPoint).toHaveBeenCalledWith(POINT_ID);
      });

      it('costs 0, links the point and snapshots it over the typed city/address', async () => {
        deliveryServiceMock.resolveActivePickupPoint.mockResolvedValue(point);

        await service.createOrder(userActor, {
          shippingAddress: { ...address, city: 'typed city', address1: 'typed street' },
          deliveryMethod: 'PICKUP',
          pickupPointId: POINT_ID,
        });

        expect(deliveryServiceMock.estimateShipping).not.toHaveBeenCalled();
        expect(created()).toMatchObject({
          deliveryMethod: 'PICKUP',
          pickupPointId: POINT_ID,
          shippingCost: 0,
        });
        expect(created().shippingAddress).toEqual({
          ...address,
          // The server's copy of the point wins over whatever the client typed.
          city: 'Київ',
          address1: 'вул. Хрещатик, 1',
          deliveryMethod: 'PICKUP',
          carrier: null,
          pickupPointName: 'Магазин на Хрещатику',
          pickupPointAddress: 'вул. Хрещатик, 1',
          // TASK-647: what the letter and the order pages show — null when the
          // point has none, so a reader never has to tell "absent" from "unset".
          pickupPointHours: 'Пн–Пт 10:00–19:00',
          pickupPointPhone: null,
          pickupPointMapUrl: null,
        });
      });

      it('snapshots the point’s hours, phone and map link as they were at checkout (TASK-647)', async () => {
        deliveryServiceMock.resolveActivePickupPoint.mockResolvedValue({
          ...point,
          phone: '+380441234567',
          workingHours: 'Щодня 9–21',
          mapUrl: 'https://maps.example/khreshchatyk',
        });

        await service.createOrder(userActor, {
          shippingAddress: address,
          deliveryMethod: 'PICKUP',
          pickupPointId: POINT_ID,
        });

        expect(created().shippingAddress).toMatchObject({
          pickupPointHours: 'Щодня 9–21',
          pickupPointPhone: '+380441234567',
          pickupPointMapUrl: 'https://maps.example/khreshchatyk',
        });
      });

      it('never puts the pickup fields on a non-PICKUP snapshot', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue(allEnabled());

        await service.createOrder(userActor, {
          shippingAddress: address,
          deliveryMethod: 'COURIER',
        });

        expect(created().shippingAddress).not.toHaveProperty('pickupPointHours');
        expect(created().shippingAddress).not.toHaveProperty('pickupPointPhone');
        expect(created().shippingAddress).not.toHaveProperty('pickupPointMapUrl');
      });
    });

    // ── COURIER ─────────────────────────────────────────────────────────────

    describe('COURIER', () => {
      const courier = { shippingAddress: address, deliveryMethod: 'COURIER' } as const;

      it('charges the courier price below the threshold', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue(
          allEnabled({ price: '120.00', freeFrom: '69.98' }),
        );

        await service.createOrder(userActor, courier);

        expect(created()).toMatchObject({ deliveryMethod: 'COURIER', shippingCost: 120 });
        expect(created().shippingAddress).toMatchObject({
          deliveryMethod: 'COURIER',
          carrier: null,
        });
        expect(created().shippingAddress).not.toHaveProperty('shippingCostPending');
      });

      it('is free when the subtotal is exactly on the threshold', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue(
          allEnabled({ price: '120.00', freeFrom: SUBTOTAL }),
        );

        await service.createOrder(userActor, courier);

        expect(created()).toMatchObject({ shippingCost: 0 });
      });

      it('is free above the threshold', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue(
          allEnabled({ price: '120.00', freeFrom: '69.96' }),
        );

        await service.createOrder(userActor, courier);

        expect(created()).toMatchObject({ shippingCost: 0 });
      });

      it('always charges without a threshold', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue(
          allEnabled({ price: '99.90', freeFrom: null }),
        );

        await service.createOrder(userActor, courier);

        expect(created()).toMatchObject({ shippingCost: 99.9 });
      });

      it('compares the threshold with the subtotal BEFORE the discount', async () => {
        // A 3.00 promo takes the payable goods to 66.97, under the 69.97
        // threshold — but the threshold, like the discount, is measured on the
        // product subtotal, so the courier stays free.
        deliveryServiceMock.getMethodSettings.mockResolvedValue(
          allEnabled({ price: '120.00', freeFrom: SUBTOTAL }),
        );
        discountServiceMock.computeDiscount.mockResolvedValue({
          discount: { id: 'd1', code: 'SUMMER10', type: 'PERCENT' },
          amount: '3.00',
        });

        await service.createOrder(userActor, { ...courier, discountCode: 'SUMMER10' });

        expect(created()).toMatchObject({ shippingCost: 0 });
        // …and the shipping never entered the discount base.
        expect(discountServiceMock.computeDiscount).toHaveBeenCalledWith(
          'SUMMER10',
          SUBTOTAL,
          USER_ID,
          '380501234567',
        );
      });
    });

    // ── Snapshot + stray fields ─────────────────────────────────────────────

    describe('address snapshot', () => {
      it('marks NP orders with the carrier and keeps the NP refs', async () => {
        await service.createOrder(userActor, { shippingAddress: npAddress });

        expect(created().shippingAddress).toEqual({
          ...npAddress,
          deliveryMethod: 'NOVA_POSHTA',
          carrier: 'NOVA_POSHTA',
          npShippingEstimate: '60.00',
        });
      });

      it('marks OTHER as still to be quoted', async () => {
        await service.createOrder(userActor, createDto);

        expect(created().shippingAddress).toMatchObject({
          deliveryMethod: 'OTHER',
          carrier: null,
          shippingCostPending: true,
        });
      });

      it('ignores a pickupPointId sent with any method but PICKUP', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue(allEnabled());

        await service.createOrder(userActor, {
          shippingAddress: address,
          deliveryMethod: 'COURIER',
          pickupPointId: POINT_ID,
        });

        expect(deliveryServiceMock.resolveActivePickupPoint).not.toHaveBeenCalled();
        expect(created()).not.toHaveProperty('pickupPointId');
        expect(created().shippingAddress).not.toHaveProperty('pickupPointName');
      });

      it('drops NP refs from a non-NP order so nothing reads it as a Nova Poshta parcel', async () => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue(allEnabled());

        await service.createOrder(userActor, {
          shippingAddress: npAddress,
          deliveryMethod: 'COURIER',
        });

        expect(deliveryServiceMock.estimateShipping).not.toHaveBeenCalled();
        expect(created().shippingAddress).not.toHaveProperty('npCityRef');
        expect(created().shippingAddress).not.toHaveProperty('npWarehouseRef');
      });
    });
  });

  describe('createOrder — ban enforcement', () => {
    it('throws ForbiddenException when the placing user is inactive (banned)', async () => {
      userRepositoryMock.findById.mockResolvedValue(bannedUser);
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);

      await expect(service.createOrder(userActor, createDto)).rejects.toThrow(ForbiddenException);
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException when the user no longer exists', async () => {
      userRepositoryMock.findById.mockResolvedValue(null);
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);

      await expect(service.createOrder(userActor, createDto)).rejects.toThrow(ForbiddenException);
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('checks the user before touching the cart (no inventory work for a banned user)', async () => {
      userRepositoryMock.findById.mockResolvedValue(bannedUser);
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);

      await expect(service.createOrder(userActor, createDto)).rejects.toThrow(ForbiddenException);
      expect(cartServiceMock.loadForCheckout).not.toHaveBeenCalled();
    });

    it('fetches the user exactly once on the happy path (reused for the email)', async () => {
      userRepositoryMock.findById.mockResolvedValue(recipient);
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());

      await service.createOrder(userActor, createDto);

      expect(userRepositoryMock.findById).toHaveBeenCalledTimes(1);
      expect(userRepositoryMock.findById).toHaveBeenCalledWith(USER_ID);
    });
  });

  // ─── createOrder → outbox enqueue (transactional outbox, TASK-103-F) ────────
  // The confirmation email is no longer sent synchronously; it is enqueued into
  // the mail outbox INSIDE the order's transaction (the repository drives the
  // afterCreate hook). A background worker dispatches it later.

  // ─── Add-on snapshotting at order creation (TASK-174, plan 150 case 25) ─────

  describe('createOrder — add-on snapshots', () => {
    const warranty = {
      addonServiceId: 'svc-warranty',
      name: 'Warranty',
      description: null,
      price: '499.00',
      source: 'template' as const,
    };

    /** Cart whose FIRST line has one selected add-on. */
    const cartWithSelectedAddon: CartWithItems = {
      ...cartWithItems,
      items: [
        { ...cartWithItems.items[0], addons: [{ addonServiceId: 'svc-warranty' }] },
        cartWithItems.items[1],
      ],
    };

    it('re-resolves add-ons FRESH at order creation (one batched call) and freezes the effective price', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithSelectedAddon);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());
      // The resolver reports an OVERRIDDEN price — that, not the catalog price,
      // is what must be frozen.
      addonResolverMock.resolveForProducts.mockResolvedValue(
        new Map([['product-uuid-1', [{ ...warranty, price: '399.00', source: 'override' }]]]),
      );

      await service.createOrder(userActor, createDto);

      expect(addonResolverMock.resolveForProducts).toHaveBeenCalledTimes(1);
      expect(orderRepositoryMock.createFromCart).toHaveBeenCalledWith(
        expect.objectContaining({
          addonsByCartItemId: new Map([
            [
              'cart-item-1',
              [{ addonServiceId: 'svc-warranty', name: 'Warranty', price: '399.00' }],
            ],
          ]),
        }),
        expect.any(Function),
      );
    });

    it('case 25 — silently DROPS a selection the resolver no longer returns (never throws)', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithSelectedAddon);
      orderRepositoryMock.createFromCart.mockResolvedValue(makeOrder());
      // The service was deactivated / the template changed since add-to-cart.
      addonResolverMock.resolveForProducts.mockResolvedValue(new Map([['product-uuid-1', []]]));

      await expect(service.createOrder(userActor, createDto)).resolves.toBeInstanceOf(OrderEntity);

      expect(orderRepositoryMock.createFromCart).toHaveBeenCalledWith(
        expect.objectContaining({ addonsByCartItemId: new Map() }),
        expect.any(Function),
      );
      expect(pinoLoggerMock.warn).toHaveBeenCalled();
    });
  });

  describe('createOrder — outbox enqueue', () => {
    beforeEach(() => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      resolveCreateWithHook();
    });

    it('enqueues an order-confirmation outbox row for the recipient in the transaction', async () => {
      userRepositoryMock.findById.mockResolvedValue(recipient);

      const result = await service.createOrder(userActor, createDto);

      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
      const [params, tx] = mailOutboxServiceMock.enqueueOrderConfirmation.mock.calls[0];
      expect(params).toEqual({
        to: recipient.email,
        order: expect.any(OrderEntity),
        customerName: recipient.firstName,
      });
      // Enqueued through the order's transaction client (atomic with the order).
      expect(tx).toBe(txMock);
      expect(result).toBeInstanceOf(OrderEntity);
    });

    it('does NOT perform a synchronous SMTP send (no MailService instance call)', async () => {
      userRepositoryMock.findById.mockResolvedValue(recipient);

      await service.createOrder(userActor, createDto);

      // OrderService no longer depends on MailService at all — the only mail
      // interaction is the outbox enqueue above.
      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
    });

    it('reuses the guard-fetched user for the enqueue (no second lookup)', async () => {
      userRepositoryMock.findById.mockResolvedValue(recipient);

      await service.createOrder(userActor, createDto);

      expect(userRepositoryMock.findById).toHaveBeenCalledTimes(1);
      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
    });
  });

  // ─── TASK-677: the shop's Telegram ping ─────────────────────────────────────

  describe('createOrder — shop ping (TASK-677)', () => {
    beforeEach(() => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      userRepositoryMock.findById.mockResolvedValue(recipient);
      shopNotifierMock.enqueueNewOrder.mockResolvedValue(1);
    });

    it('queues the ping through the order transaction, next to the confirmation letter', async () => {
      resolveCreateWithHook(
        makeOrder({ paymentMethod: 'ON_DELIVERY', deliveryMethod: 'NOVA_POSHTA' } as never),
      );

      await service.createOrder(userActor, createDto);

      expect(shopNotifierMock.enqueueNewOrder).toHaveBeenCalledTimes(1);
      const [payload, tx] = shopNotifierMock.enqueueNewOrder.mock.calls[0];
      // The order's tx, not the base client: the ping commits with the order.
      expect(tx).toBe(txMock);
      expect(payload).toEqual({
        orderId: 'order-uuid-1',
        // TASK-2051: the digits of the human number; the template adds the «#».
        orderNumber: '10045',
        total: '69.97',
        paymentMethod: 'ON_DELIVERY',
        deliveryMethod: 'NOVA_POSHTA',
        itemsCount: 2,
        // The account's name — the buyer, not the parcel's recipient.
        customerName: 'Olena Shevchenko',
        city: 'Kyiv',
      });
      // Both in-transaction writes ran.
      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
    });

    // TASK-678 (owner decision B-7 №7): an online order is not a sale until it
    // is paid — it is announced from applyPaymentEvent, not here.
    it.each(['ONLINE', 'INSTALLMENTS'] as const)(
      'does NOT ping at creation for a %s order — the letter is still queued',
      async (paymentMethod) => {
        resolveCreateWithHook(makeOrder({ paymentMethod } as never));
        // NP-routed: a free-text (OTHER) order may not be paid online at all.
        deliveryServiceMock.estimateShipping.mockResolvedValue({ cost: '60.00', etaDays: 2 });

        await service.createOrder(userActor, {
          shippingAddress: { ...address, npCityRef: 'city-ref-1' },
          paymentMethod,
        });

        expect(shopNotifierMock.enqueueNewOrder).not.toHaveBeenCalled();
        expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
      },
    );

    it('pings at creation for an explicit ON_DELIVERY order', async () => {
      resolveCreateWithHook(makeOrder({ paymentMethod: 'ON_DELIVERY' } as never));

      await service.createOrder(userActor, { ...createDto, paymentMethod: 'ON_DELIVERY' });

      expect(shopNotifierMock.enqueueNewOrder).toHaveBeenCalledTimes(1);
    });

    it('names a guest buyer by the name typed at checkout', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue({
        ...cartWithItems,
        userId: null,
        token: GUEST_CART_TOKEN,
      });
      resolveCreateWithHook(makeOrder({ userId: null, guestName: guestContact.name }));

      await service.createOrder(guestActor, createDto);

      expect(shopNotifierMock.enqueueNewOrder).toHaveBeenCalledWith(
        expect.objectContaining({ customerName: guestContact.name }),
        txMock,
      );
    });

    it('fails the whole checkout when the ping cannot be queued (the hook error propagates)', async () => {
      resolveCreateWithHook();
      shopNotifierMock.enqueueNewOrder.mockRejectedValueOnce(new Error('outbox insert failed'));

      // The real repository runs the hook inside its $transaction, so this
      // rejection is what rolls the order back.
      await expect(service.createOrder(userActor, createDto)).rejects.toThrow(
        'outbox insert failed',
      );
    });
  });

  // ─── TASK-680: the buyer's Telegram, next to the letter ─────────────────────

  describe('createOrder — customer Telegram (TASK-680)', () => {
    beforeEach(() => {
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      userRepositoryMock.findById.mockResolvedValue(recipient);
    });

    it.each([
      ['a connected chat', 1],
      ['no chat', 0],
    ])(
      'queues the confirmation LETTER whether or not the account has a chat (%s)',
      async (_label, chats) => {
        customerNotifierMock.enqueueOrderConfirmation.mockResolvedValue(chats);
        resolveCreateWithHook();

        await service.createOrder(userActor, createDto);

        // E-mail always — Telegram is added, never substituted (plan 187).
        expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
        expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledWith(
          expect.objectContaining({ to: recipient.email }),
          txMock,
        );
        expect(customerNotifierMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
      },
    );

    it("queues the account's Telegram confirmation through the ORDER transaction", async () => {
      customerNotifierMock.enqueueOrderConfirmation.mockResolvedValue(1);
      resolveCreateWithHook(makeOrder({ deliveryMethod: DeliveryMethod.PICKUP }));

      await service.createOrder(userActor, createDto);

      expect(customerNotifierMock.enqueueOrderConfirmation).toHaveBeenCalledWith(
        // deliveryMethod: a pickup is worded as a pickup, not a parcel (TASK-680 review).
        {
          orderId: 'order-uuid-1',
          orderNumber: 10045,
          total: '69.97',
          itemsCount: 2,
          deliveryMethod: 'PICKUP',
        },
        // The buyer's account only — never an order a guest could not prove.
        { userId: USER_ID },
        txMock,
      );
    });

    it('asks for no chat at all for a guest checkout — a guest connects one later', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue({
        ...cartWithItems,
        userId: null,
        token: GUEST_CART_TOKEN,
      });
      resolveCreateWithHook(makeOrder({ userId: null, guestName: guestContact.name }));

      await service.createOrder(guestActor, createDto);

      expect(customerNotifierMock.enqueueOrderConfirmation).not.toHaveBeenCalled();
      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
    });

    it('fails the whole checkout when the Telegram row cannot be queued (same transaction)', async () => {
      resolveCreateWithHook();
      customerNotifierMock.enqueueOrderConfirmation.mockRejectedValueOnce(
        new Error('outbox insert failed'),
      );

      await expect(service.createOrder(userActor, createDto)).rejects.toThrow(
        'outbox insert failed',
      );
    });
  });

  // ─── getOrders ──────────────────────────────────────────────────────────────

  describe('getOrders', () => {
    it('should return a paginated list with data and meta', async () => {
      orderRepositoryMock.findByUserId.mockResolvedValue({ orders: [makeOrder()], total: 1 });

      const result = await service.getOrders(USER_ID, {});

      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toBeInstanceOf(OrderEntity);
      expect(result.meta).toEqual({ total: 1, page: 1, limit: 10, totalPages: 1 });
    });

    it('should pass the userId and query to the repository', async () => {
      orderRepositoryMock.findByUserId.mockResolvedValue({ orders: [], total: 0 });
      const query = { status: [OrderStatus.PENDING, OrderStatus.SHIPPED], page: 2, limit: 5 };

      await service.getOrders(USER_ID, query);

      expect(orderRepositoryMock.findByUserId).toHaveBeenCalledWith(USER_ID, query);
    });

    it('should compute totalPages from total and limit', async () => {
      orderRepositoryMock.findByUserId.mockResolvedValue({ orders: [], total: 23 });

      const result = await service.getOrders(USER_ID, { limit: 10 });

      expect(result.meta).toEqual({ total: 23, page: 1, limit: 10, totalPages: 3 });
    });
  });

  // ─── getOrder ─────────────────────────────────────────────────────────────

  describe('getOrder', () => {
    it('should return the order when it belongs to the user', async () => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder());

      const result = await service.getOrder(USER_ID, 'order-uuid-1');

      expect(result).toBeInstanceOf(OrderEntity);
      expect(result.id).toBe('order-uuid-1');
    });

    it('should throw NotFoundException when the order does not exist', async () => {
      orderRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.getOrder(USER_ID, 'missing')).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when the order belongs to another user', async () => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ userId: OTHER_USER_ID }));

      await expect(service.getOrder(USER_ID, 'order-uuid-1')).rejects.toThrow(NotFoundException);
    });
  });

  // ─── cancelOrder ──────────────────────────────────────────────────────────

  describe('cancelOrder', () => {
    it('should cancel a PENDING order owned by the user and release reserved stock', async () => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status: OrderStatus.PENDING }));
      orderRepositoryMock.cancelAndRestock.mockResolvedValue(
        makeOrder({ status: OrderStatus.CANCELLED }),
      );

      const result = await service.cancelOrder(USER_ID, 'order-uuid-1');

      // TASK-251: the customer is the actor for their own self-cancel.
      expect(orderRepositoryMock.cancelAndRestock).toHaveBeenCalledWith('order-uuid-1', USER_ID);
      expect(result.status).toBe(OrderStatus.CANCELLED);
    });

    it('should throw NotFoundException when the order is not found', async () => {
      orderRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.cancelOrder(USER_ID, 'missing')).rejects.toThrow(NotFoundException);
      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when the order belongs to another user', async () => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ userId: OTHER_USER_ID }));

      await expect(service.cancelOrder(USER_ID, 'order-uuid-1')).rejects.toThrow(NotFoundException);
      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
    });

    it.each([
      OrderStatus.CONFIRMED,
      OrderStatus.PROCESSING,
      OrderStatus.SHIPPED,
      OrderStatus.DELIVERED,
    ])('should throw ConflictException when the order status is %s', async (status) => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status }));

      await expect(service.cancelOrder(USER_ID, 'order-uuid-1')).rejects.toThrow(ConflictException);
      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
    });
  });

  // ─── updateStatus (internal) ────────────────────────────────────────────────

  describe('updateStatus', () => {
    it('should update the order status without an ownership check', async () => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status: OrderStatus.PENDING }));
      orderRepositoryMock.updateStatus.mockResolvedValue(
        makeOrder({ status: OrderStatus.CONFIRMED, paymentStatus: PaymentStatus.PENDING }),
      );

      const result = await service.updateStatus('order-uuid-1', OrderStatus.CONFIRMED, ADMIN_ID);

      // TASK-151: paymentStatus is forwarded unchanged (PENDING), not auto-derived.
      // TASK-251: the 2nd arg is now the fromStatus (current status), the 3rd the
      // target, the 5th the acting admin's changedBy, the 6th the TASK-254
      // eviction options (asserted in its own block below).
      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.PENDING,
        OrderStatus.CONFIRMED,
        PaymentStatus.PENDING,
        ADMIN_ID,
        expect.anything(),
      );
      expect(result.status).toBe(OrderStatus.CONFIRMED);
    });

    it('should throw NotFoundException when the order does not exist', async () => {
      orderRepositoryMock.findById.mockResolvedValue(null);

      await expect(
        service.updateStatus('missing', OrderStatus.CONFIRMED, ADMIN_ID),
      ).rejects.toThrow(NotFoundException);
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });
  });

  // ─── updateStatus — the state machine (TASK-332) ─────────────────────────────
  // Until now this endpoint wrote whatever status it was handed. The table in
  // order-state-machine.ts is unit-tested on its own; what matters HERE is that
  // the service consults it, refuses with a 409 carrying a stable code, and —
  // the part that actually protects the audit trail — writes nothing at all when
  // it refuses.

  describe('updateStatus — transition validation', () => {
    const seed = (current: Partial<OrderWithItems>) => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder(current));
    };

    it.each<[OrderStatus, OrderStatus, string]>([
      [OrderStatus.DELIVERED, OrderStatus.SHIPPED, 'a backward move'],
      [OrderStatus.SHIPPED, OrderStatus.PENDING, 'a rewind to the start'],
      [OrderStatus.PENDING, OrderStatus.REFUNDED, 'refunding money that never moved'],
      [OrderStatus.REFUNDED, OrderStatus.PROCESSING, 'resurrecting a refunded order'],
    ])('rejects %s → %s (%s) with a 409', async (from, to) => {
      seed({ status: from, paymentStatus: PaymentStatus.PAID });

      await expect(service.updateStatus('order-uuid-1', to, ADMIN_ID)).rejects.toThrow(
        ConflictException,
      );
    });

    it('carries the stable ORDER_TRANSITION_INVALID code and names both ends', async () => {
      seed({ status: OrderStatus.DELIVERED, paymentStatus: PaymentStatus.PAID });

      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID),
      ).rejects.toMatchObject({
        response: {
          error: 'ORDER_TRANSITION_INVALID',
          message: expect.stringContaining('DELIVERED'),
        },
      });
    });

    it('writes NOTHING when it refuses — no status write, no restock, no revive', async () => {
      seed({ status: OrderStatus.DELIVERED, paymentStatus: PaymentStatus.PAID });

      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.PROCESSING, ADMIN_ID),
      ).rejects.toThrow(ConflictException);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
      expect(orderRepositoryMock.reviveAndReserve).not.toHaveBeenCalled();
    });

    it('404s before it judges the transition when the order does not exist', async () => {
      orderRepositoryMock.findById.mockResolvedValue(null);

      // Not a 409: "you cannot do that to this order" is misleading when there is
      // no such order in the first place.
      await expect(service.updateStatus('missing', OrderStatus.SHIPPED, ADMIN_ID)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── updateStatus — optimistic locking (TASK-332, edge case E-11) ────────────
  // Two admins with the same order open used to produce last-write-wins plus two
  // history rows describing changes only one of which survived.

  describe('updateStatus — optimistic locking', () => {
    const loadedAt = new Date('2026-07-28T10:15:30.000Z');

    const seed = (updatedAt: Date) => {
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.PENDING, updatedAt }),
      );
      orderRepositoryMock.updateStatus.mockImplementation(
        (_id: string, _from: OrderStatus, status: OrderStatus, paymentStatus: PaymentStatus) =>
          Promise.resolve(makeOrder({ status, paymentStatus })),
      );
    };

    it('proceeds when the caller version matches the stored row', async () => {
      seed(loadedAt);

      await service.updateStatus('order-uuid-1', OrderStatus.CONFIRMED, ADMIN_ID, {
        expectedUpdatedAt: new Date(loadedAt),
      });

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.PENDING,
        OrderStatus.CONFIRMED,
        PaymentStatus.PENDING,
        ADMIN_ID,
        // The same token is threaded down so the repository's conditional write —
        // not this comparison — is the arbiter under real concurrency.
        expect.objectContaining({ expectedUpdatedAt: new Date(loadedAt) }),
      );
    });

    it('rejects with ORDER_STALE when the order moved on underneath the caller', async () => {
      seed(new Date('2026-07-28T10:20:00.000Z'));

      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.CONFIRMED, ADMIN_ID, {
          expectedUpdatedAt: loadedAt,
        }),
      ).rejects.toMatchObject({ response: { error: 'ORDER_STALE' } });

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('checks staleness BEFORE the transition, so the operator is told the useful thing', async () => {
      // The stored order has advanced to DELIVERED; the caller still believes it is
      // PENDING and asks for CONFIRMED. Both gates would fire. Reporting "cannot go
      // DELIVERED → CONFIRMED" would describe a starting point the operator never
      // saw; "reload, it changed" is the fact they can act on.
      seed(new Date('2026-07-28T10:20:00.000Z'));
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.DELIVERED, updatedAt: new Date('2026-07-28T10:20:00Z') }),
      );

      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.CONFIRMED, ADMIN_ID, {
          expectedUpdatedAt: loadedAt,
        }),
      ).rejects.toMatchObject({ response: { error: 'ORDER_STALE' } });
    });

    it('skips the check entirely for system callers that declare no version', async () => {
      seed(loadedAt);

      await service.updateStatus('order-uuid-1', OrderStatus.CONFIRMED, null);

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalled();
    });
  });

  // ─── getAllowedTransitions (TASK-332) ────────────────────────────────────────

  describe('getAllowedTransitions', () => {
    it('returns the current status, its legal targets, and the lock token', async () => {
      const updatedAt = new Date('2026-07-28T10:15:30.000Z');
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.PROCESSING, updatedAt }),
      );

      const result = await service.getAllowedTransitions('order-uuid-1');

      expect(result.current).toBe(OrderStatus.PROCESSING);
      expect(result.allowed).toEqual([
        OrderStatus.SHIPPED,
        OrderStatus.DELIVERED,
        OrderStatus.CANCELLED,
      ]);
      expect(result.updatedAt).toEqual(updatedAt);
    });

    it('never offers the current status back (that write would be a no-op)', async () => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status: OrderStatus.SHIPPED }));

      const result = await service.getAllowedTransitions('order-uuid-1');

      expect(result.allowed).not.toContain(OrderStatus.SHIPPED);
    });

    it('returns an empty-but-not-broken set for the derived, terminal REFUNDED (TASK-1969)', async () => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status: OrderStatus.REFUNDED }));

      const result = await service.getAllowedTransitions('order-uuid-1');

      expect(result.allowed).toEqual([]);
    });

    it.each([OrderStatus.SHIPPED, OrderStatus.DELIVERED, OrderStatus.CANCELLED])(
      'never offers REFUNDED from %s — it is derived from the money ledger (TASK-1969)',
      async (status) => {
        orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status }));

        const result = await service.getAllowedTransitions('order-uuid-1');

        expect(result.allowed).not.toContain(OrderStatus.REFUNDED);
      },
    );

    it('throws NotFoundException when the order does not exist', async () => {
      orderRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.getAllowedTransitions('missing')).rejects.toThrow(NotFoundException);
    });
  });

  // ─── The cross-rule, asked from the ORDER side (review of plan 180) ──────────
  //
  // TASK-431 forbids «full refund on a live order» when the PAYMENT moves. The
  // identical pair was reachable when the ORDER moved instead, and reviving is
  // not an exotic path: CANCELLED + REFUNDED is what every cancelled-and-repaid
  // order looks like, and `ORDER_TRANSITIONS[CANCELLED]` contains the whole
  // pre-shipment run. One click produced a PROCESSING order with every hryvnia
  // recorded as returned — goods being picked for a customer who has the money.
  //
  // It was also a one-way door: `PAYMENT_TRANSITIONS[REFUNDED]` is empty by
  // design, so afterwards the operator could not correct the payment label
  // either. That is why this is refused rather than merely warned about — the
  // usual B-1 answer of "make it visible" has nowhere to lead.

  describe('updateStatus — reviving an order whose money is already back', () => {
    const seedRefunded = (status: OrderStatus) =>
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status, paymentStatus: PaymentStatus.REFUNDED }),
      );

    it.each([OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING])(
      'refuses CANCELLED → %s with 409 ORDER_REVIVE_REFUNDED_PAYMENT',
      async (to) => {
        seedRefunded(OrderStatus.CANCELLED);

        await expect(service.updateStatus('order-uuid-1', to, ADMIN_ID)).rejects.toMatchObject({
          response: { error: 'ORDER_REVIVE_REFUNDED_PAYMENT' },
        });
      },
    );

    it('writes nothing when it refuses — no revive, no status write', async () => {
      seedRefunded(OrderStatus.CANCELLED);

      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.PROCESSING, ADMIN_ID),
      ).rejects.toThrow(ConflictException);

      expect(orderRepositoryMock.reviveAndReserve).not.toHaveBeenCalled();
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('refuses CANCELLED → REFUNDED (409): a cancelled order stays cancelled (TASK-1970)', async () => {
      seedRefunded(OrderStatus.CANCELLED);

      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.REFUNDED, ADMIN_ID),
      ).rejects.toMatchObject({ response: { error: 'ORDER_TRANSITION_INVALID' } });
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('leaves a PARTIALLY_REFUNDED order revivable — one line back is an ordinary day', async () => {
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({
          status: OrderStatus.CANCELLED,
          paymentStatus: PaymentStatus.PARTIALLY_REFUNDED,
        }),
      );
      orderRepositoryMock.updateStatus.mockResolvedValue(
        makeOrder({
          status: OrderStatus.PROCESSING,
          paymentStatus: PaymentStatus.PARTIALLY_REFUNDED,
        }),
      );

      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.PROCESSING, ADMIN_ID),
      ).resolves.toBeDefined();
    });

    it('drops the unreachable targets from the picker instead of offering them', async () => {
      seedRefunded(OrderStatus.CANCELLED);

      const result = await service.getAllowedTransitions('order-uuid-1');

      // ORDER_TRANSITIONS[CANCELLED] is [PENDING, CONFIRMED, PROCESSING] — all refused here.
      expect(result.allowed).toEqual([]);
    });
  });

  // ─── updateStatus — decoupled (no auto-derive) (TASK-151) ─────────────────────
  // TASK-151: coupling removed — paymentStatus is no longer auto-derived from the
  // target order status. Advancing the order status leaves the existing payment
  // status untouched; the admin manages payment separately via
  // the order money ledger (R2 A3). This replaces the former TASK-123 coupling block.

  describe('updateStatus — decoupled (no auto-derive)', () => {
    // The repository echoes whatever the service hands it; these tests assert on
    // the call arguments — i.e. that the service forwards the order's CURRENT
    // payment status unchanged rather than deriving a new one.
    const seedAndEcho = (current: Partial<OrderWithItems>) => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder(current));
      orderRepositoryMock.updateStatus.mockImplementation(
        (_id: string, _from: OrderStatus, status: OrderStatus, paymentStatus: PaymentStatus) =>
          Promise.resolve(makeOrder({ status, paymentStatus })),
      );
    };

    it.each([
      OrderStatus.CONFIRMED,
      OrderStatus.PROCESSING,
      OrderStatus.SHIPPED,
      OrderStatus.DELIVERED,
    ])('preserves paymentStatus PENDING when advancing PENDING → %s', async (status) => {
      seedAndEcho({ status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING });

      const result = await service.updateStatus('order-uuid-1', status, ADMIN_ID);

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.PENDING,
        status,
        PaymentStatus.PENDING,
        ADMIN_ID,
        expect.anything(),
      );
      expect(result.paymentStatus).toBe(PaymentStatus.PENDING);
    });

    it.each([OrderStatus.SHIPPED, OrderStatus.DELIVERED])(
      'refuses an operator move %s → REFUNDED (409, TASK-1969: derived, never set by hand)',
      async (from) => {
        seedAndEcho({ status: from, paymentStatus: PaymentStatus.PAID });

        await expect(
          service.updateStatus('order-uuid-1', OrderStatus.REFUNDED, ADMIN_ID),
        ).rejects.toMatchObject({ response: { error: 'ORDER_TRANSITION_INVALID' } });
        expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
      },
    );

    it('leaves an already-PAID order PAID when advanced further', async () => {
      seedAndEcho({ status: OrderStatus.PROCESSING, paymentStatus: PaymentStatus.PAID });

      await service.updateStatus('order-uuid-1', OrderStatus.DELIVERED, ADMIN_ID);

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.PROCESSING,
        OrderStatus.DELIVERED,
        PaymentStatus.PAID,
        ADMIN_ID,
        expect.anything(),
      );
    });
  });

  // ─── updateStatus — shipping without a confirmed payment (TASK-788) ─────────
  // Decision B-1: shipping an online-paid order whose money has not arrived is
  // allowed — but it must leave a trace, so "why did we send this" has an
  // answer a month later. The note is decided from the server's own read of the
  // payment, not from what the client claims.

  describe('updateStatus — shipping without a confirmed payment (TASK-788)', () => {
    const seed = (current: Partial<OrderWithItems>) => {
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.PROCESSING, ...current }),
      );
      orderRepositoryMock.updateStatus.mockResolvedValue(
        makeOrder({ status: OrderStatus.SHIPPED, ...current }),
      );
    };
    const optionsPassed = () =>
      orderRepositoryMock.updateStatus.mock.calls[0][5] as { note?: OrderHistoryNote };

    it.each([PaymentStatus.PENDING, PaymentStatus.FAILED])(
      'notes SHIPPED_UNPAID on an ONLINE order whose payment is %s',
      async (paymentStatus) => {
        seed({ paymentMethod: PaymentMethod.ONLINE, paymentStatus });

        await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID, {
          confirmUnpaidShipment: true,
        });

        expect(optionsPassed().note).toBe(OrderHistoryNote.SHIPPED_UNPAID);
      },
    );

    it('notes it from the payment state even when the client sent no confirmation', async () => {
      seed({ paymentMethod: PaymentMethod.ONLINE, paymentStatus: PaymentStatus.PENDING });

      await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID);

      expect(optionsPassed().note).toBe(OrderHistoryNote.SHIPPED_UNPAID);
    });

    it.each([PaymentStatus.PAID, PaymentStatus.PARTIALLY_REFUNDED])(
      'writes no note when the money arrived (%s) — even if the client asked to confirm',
      async (paymentStatus) => {
        seed({ paymentMethod: PaymentMethod.ONLINE, paymentStatus });

        await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID, {
          confirmUnpaidShipment: true,
        });

        expect(optionsPassed().note).toBeUndefined();
      },
    );

    it('writes no note for cash on delivery — unpaid at shipment is the normal case', async () => {
      seed({ paymentMethod: PaymentMethod.ON_DELIVERY, paymentStatus: PaymentStatus.PENDING });

      await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID);

      expect(optionsPassed().note).toBeUndefined();
    });

    it('writes no note for a move that is not a shipment', async () => {
      seed({
        status: OrderStatus.CONFIRMED,
        paymentMethod: PaymentMethod.ONLINE,
        paymentStatus: PaymentStatus.PENDING,
      });

      await service.updateStatus('order-uuid-1', OrderStatus.PROCESSING, ADMIN_ID);

      expect(optionsPassed().note).toBeUndefined();
    });
  });

  // ─── updateStatus — product cache eviction on pre-shipment boundary (TASK-254) ─
  // A plain status transition that crosses the pre-shipment boundary changes the
  // affected products' DERIVED reservedQty/physicalQty (via getReservedQtyByProductId)
  // without touching `stock`, so the cached admin ProductEntity (findById) must be
  // evicted. The service tells the repository whether to evict via the 4th arg.

  describe('updateStatus — product cache eviction on pre-shipment boundary (TASK-254)', () => {
    const seedAndEcho = (current: Partial<OrderWithItems>) => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder(current));
      orderRepositoryMock.updateStatus.mockImplementation(
        (_id: string, _from: OrderStatus, status: OrderStatus, paymentStatus: PaymentStatus) =>
          Promise.resolve(makeOrder({ status, paymentStatus })),
      );
    };

    it('evicts product caches when leaving pre-shipment (PROCESSING → SHIPPED)', async () => {
      seedAndEcho({ status: OrderStatus.PROCESSING, paymentStatus: PaymentStatus.PAID });

      await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID);

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.PROCESSING,
        OrderStatus.SHIPPED,
        PaymentStatus.PAID,
        ADMIN_ID,
        { evictProductStockCaches: true },
      );
    });

    it('evicts product caches when leaving pre-shipment (CONFIRMED → DELIVERED)', async () => {
      seedAndEcho({ status: OrderStatus.CONFIRMED, paymentStatus: PaymentStatus.PAID });

      await service.updateStatus('order-uuid-1', OrderStatus.DELIVERED, ADMIN_ID);

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.CONFIRMED,
        OrderStatus.DELIVERED,
        PaymentStatus.PAID,
        ADMIN_ID,
        { evictProductStockCaches: true },
      );
    });

    it('evicts product caches when re-entering pre-shipment (CANCELLED → PROCESSING)', async () => {
      // A never-restocked cancelled order (restockedAt null) moved back into a
      // live pre-shipment status takes the plain updateStatus path (not revive).
      seedAndEcho({
        status: OrderStatus.CANCELLED,
        paymentStatus: PaymentStatus.PENDING,
        restockedAt: null,
      });

      await service.updateStatus('order-uuid-1', OrderStatus.PROCESSING, ADMIN_ID);

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.CANCELLED,
        OrderStatus.PROCESSING,
        PaymentStatus.PENDING,
        ADMIN_ID,
        { evictProductStockCaches: true },
      );
    });

    it('does NOT evict when staying within pre-shipment (PENDING → CONFIRMED)', async () => {
      seedAndEcho({ status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING });

      await service.updateStatus('order-uuid-1', OrderStatus.CONFIRMED, ADMIN_ID);

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.PENDING,
        OrderStatus.CONFIRMED,
        PaymentStatus.PENDING,
        ADMIN_ID,
        { evictProductStockCaches: false },
      );
    });

    it('does NOT evict when staying post-shipment (SHIPPED → DELIVERED)', async () => {
      seedAndEcho({ status: OrderStatus.SHIPPED, paymentStatus: PaymentStatus.PAID });

      await service.updateStatus('order-uuid-1', OrderStatus.DELIVERED, ADMIN_ID);

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.SHIPPED,
        OrderStatus.DELIVERED,
        PaymentStatus.PAID,
        ADMIN_ID,
        { evictProductStockCaches: false },
      );
    });
  });

  // ─── updateStatus — stock restock on cancel (TASK-124) ────────────────────────
  // Stock is reserved at order creation. Returning it to inventory is automatic
  // ONLY when an order is cancelled before it ships (PENDING/CONFIRMED/PROCESSING),
  // because the goods are still in the warehouse. Post-shipment cancels (SHIPPED/
  // DELIVERED) and all refunds require a MANUAL stock adjustment after the
  // physical return is received — so the service must NOT auto-restock those.

  describe('updateStatus — stock restock on cancel', () => {
    const seed = (current: Partial<OrderWithItems>) => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder(current));
      orderRepositoryMock.cancelAndRestock.mockImplementation((_id: string) =>
        Promise.resolve(makeOrder({ ...current, status: OrderStatus.CANCELLED })),
      );
      orderRepositoryMock.updateStatus.mockImplementation(
        (_id: string, _from: OrderStatus, status: OrderStatus, paymentStatus: PaymentStatus) =>
          Promise.resolve(makeOrder({ status, paymentStatus })),
      );
    };

    // ── Auto-restock: pre-shipment cancels return the reserved stock ──
    it.each([OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING])(
      'auto-returns reserved stock when cancelling a pre-shipment order (%s → CANCELLED)',
      async (from) => {
        seed({
          status: from,
          paymentStatus: from === OrderStatus.PENDING ? PaymentStatus.PENDING : PaymentStatus.PAID,
        });

        const result = await service.updateStatus('order-uuid-1', OrderStatus.CANCELLED, ADMIN_ID);

        // TASK-251: the acting admin is threaded as changedBy into the restock path.
        // TASK-332: the (here absent) optimistic-lock token rides along as the 3rd arg.
        expect(orderRepositoryMock.cancelAndRestock).toHaveBeenCalledWith(
          'order-uuid-1',
          ADMIN_ID,
          expect.anything(),
        );
        expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
        expect(result.status).toBe(OrderStatus.CANCELLED);
      },
    );

    it('preserves paymentStatus PAID on a paid pre-shipment cancel (refund is a separate step)', async () => {
      seed({ status: OrderStatus.CONFIRMED, paymentStatus: PaymentStatus.PAID });
      orderRepositoryMock.cancelAndRestock.mockResolvedValue(
        makeOrder({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.PAID }),
      );

      const result = await service.updateStatus('order-uuid-1', OrderStatus.CANCELLED, ADMIN_ID);

      expect(result.paymentStatus).toBe(PaymentStatus.PAID);
    });

    // ── Manual restock: post-shipment cancels / refunds do NOT auto-restock ──
    it.each([OrderStatus.SHIPPED, OrderStatus.DELIVERED])(
      'does NOT auto-restock when cancelling a post-shipment order (%s → CANCELLED, manual return)',
      async (from) => {
        seed({ status: from, paymentStatus: PaymentStatus.PAID });

        await service.updateStatus('order-uuid-1', OrderStatus.CANCELLED, ADMIN_ID);

        expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
        expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
          'order-uuid-1',
          from,
          OrderStatus.CANCELLED,
          PaymentStatus.PAID,
          ADMIN_ID,
          expect.anything(),
        );
      },
    );

    it('does NOT auto-restock when cancelling a delivered order (manual return required)', async () => {
      seed({ status: OrderStatus.DELIVERED, paymentStatus: PaymentStatus.PAID });

      await service.updateStatus('order-uuid-1', OrderStatus.CANCELLED, ADMIN_ID);

      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
    });

    // TASK-332 supersedes the old "CANCELLED → CANCELLED is a harmless no-op"
    // behaviour: the state machine refuses a status writing over itself, so the
    // double credit is now impossible one step earlier — the request never
    // reaches a repository at all, and no history row is appended for a change
    // that did not happen.
    it('refuses to re-cancel an already-CANCELLED order (409) and touches no repository', async () => {
      seed({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.PAID });

      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.CANCELLED, ADMIN_ID),
      ).rejects.toThrow(ConflictException);

      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('does NOT restock on a forward transition (PENDING → CONFIRMED)', async () => {
      seed({ status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING });

      await service.updateStatus('order-uuid-1', OrderStatus.CONFIRMED, ADMIN_ID);

      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
    });

    it('throws NotFoundException and restocks nothing when the order does not exist', async () => {
      orderRepositoryMock.findById.mockResolvedValue(null);

      await expect(
        service.updateStatus('missing', OrderStatus.CANCELLED, ADMIN_ID),
      ).rejects.toThrow(NotFoundException);
      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });
  });

  // ─── updateStatus — stock re-reserve on revive (TASK-228) ─────────────────────
  // A pre-shipment cancel credits the order's stock back and stamps restockedAt.
  // TASK-151 lets the admin move the order to ANY status afterwards, so reviving
  // such an order into a live status must re-reserve its stock — otherwise a
  // later re-cancel would credit the same units a second time (the double-credit
  // bug reproduced in manual QA §C2-a).

  describe('updateStatus — stock re-reserve on revive (TASK-228)', () => {
    const restockedAt = new Date('2026-07-04T10:00:00.000Z');

    const seed = (current: Partial<OrderWithItems>) => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder(current));
      orderRepositoryMock.reviveAndReserve.mockImplementation(
        (_id: string, status: OrderStatus, paymentStatus: PaymentStatus) =>
          Promise.resolve(makeOrder({ status, paymentStatus, restockedAt: null })),
      );
      orderRepositoryMock.updateStatus.mockImplementation(
        (_id: string, _from: OrderStatus, status: OrderStatus, paymentStatus: PaymentStatus) =>
          Promise.resolve(makeOrder({ ...current, status, paymentStatus })),
      );
      orderRepositoryMock.cancelAndRestock.mockImplementation((_id: string) =>
        Promise.resolve(makeOrder({ ...current, status: OrderStatus.CANCELLED, restockedAt })),
      );
    };

    // TASK-332 narrows the revive targets to the pre-shipment statuses — the ones
    // whose stock this path re-reserves. CANCELLED → SHIPPED/DELIVERED is refused
    // (see the case below): it would assert a parcel left the building in the same
    // breath as re-reserving the stock that parcel supposedly contains.
    it.each([OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING])(
      're-reserves stock when reviving a restocked CANCELLED order (CANCELLED → %s)',
      async (to) => {
        seed({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.PAID, restockedAt });

        const result = await service.updateStatus('order-uuid-1', to, ADMIN_ID);

        // TASK-251: changedBy is threaded into the revive path as the 4th arg.
        // TASK-332: the optimistic-lock token follows as the 5th.
        expect(orderRepositoryMock.reviveAndReserve).toHaveBeenCalledWith(
          'order-uuid-1',
          to,
          PaymentStatus.PAID,
          ADMIN_ID,
          expect.anything(),
        );
        expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
        expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
        expect(result.status).toBe(to);
      },
    );

    it.each([OrderStatus.SHIPPED, OrderStatus.DELIVERED])(
      'refuses to revive a CANCELLED order straight into %s (409, no stock touched)',
      async (to) => {
        seed({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.PAID, restockedAt });

        await expect(service.updateStatus('order-uuid-1', to, ADMIN_ID)).rejects.toThrow(
          ConflictException,
        );

        expect(orderRepositoryMock.reviveAndReserve).not.toHaveBeenCalled();
        expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
        expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
      },
    );

    it('refuses a restocked CANCELLED order → REFUNDED (409) and touches no stock (TASK-1969)', async () => {
      seed({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.PAID, restockedAt });

      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.REFUNDED, ADMIN_ID),
      ).rejects.toThrow(ConflictException);

      expect(orderRepositoryMock.reviveAndReserve).not.toHaveBeenCalled();
      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    // TASK-332: REFUNDED is terminal but for its twin. The money is already back
    // with the customer, so pulling the order into a live status would be a
    // bookkeeping fiction — the operator's honest move is a NEW order. Only
    // REFUNDED → CANCELLED remains, and that touches no stock.
    it('refuses to revive a restocked REFUNDED order into a live status (409, no stock touched)', async () => {
      seed({ status: OrderStatus.REFUNDED, paymentStatus: PaymentStatus.REFUNDED, restockedAt });

      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.PENDING, ADMIN_ID),
      ).rejects.toThrow(ConflictException);

      expect(orderRepositoryMock.reviveAndReserve).not.toHaveBeenCalled();
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('does NOT reserve when reviving a post-shipment-cancelled order (its stock was never credited back)', async () => {
      seed({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.PAID, restockedAt: null });

      await service.updateStatus('order-uuid-1', OrderStatus.PENDING, ADMIN_ID);

      expect(orderRepositoryMock.reviveAndReserve).not.toHaveBeenCalled();
      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.CANCELLED,
        OrderStatus.PENDING,
        PaymentStatus.PAID,
        ADMIN_ID,
        expect.anything(),
      );
    });

    it('propagates the 409 from the repository and leaves the order terminal when stock is gone', async () => {
      seed({ status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.PAID, restockedAt });
      orderRepositoryMock.reviveAndReserve.mockRejectedValue(
        new ConflictException(
          'Insufficient stock for "iPhone 15 Pro Case" — cannot revive the order',
        ),
      );

      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.PENDING, ADMIN_ID),
      ).rejects.toThrow(ConflictException);
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
    });

    // TASK-627: a live order with `restockedAt` set is no longer an anomaly — it
    // is what ORDER_RESERVATION_EXPIRY=release leaves behind. Cancelling it goes
    // through the same repository path as any pre-shipment cancel, which holds
    // the "never credit twice" rule itself (it credits no stock for an order whose
    // hold is already released) and gives the promo slot back.
    it('cancels a released live order through cancelAndRestock (which credits nothing twice)', async () => {
      seed({ status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING, restockedAt });

      await service.updateStatus('order-uuid-1', OrderStatus.CANCELLED, ADMIN_ID);

      expect(orderRepositoryMock.cancelAndRestock).toHaveBeenCalledWith(
        'order-uuid-1',
        ADMIN_ID,
        expect.anything(),
      );
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    // A released order that the operator confirms must get its stock back first:
    // the revive path re-reserves (or refuses with 409 if the stock is gone).
    it('re-reserves a released live order when the operator advances it (PENDING → CONFIRMED)', async () => {
      seed({ status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING, restockedAt });

      await service.updateStatus('order-uuid-1', OrderStatus.CONFIRMED, ADMIN_ID);

      expect(orderRepositoryMock.reviveAndReserve).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.CONFIRMED,
        PaymentStatus.PENDING,
        ADMIN_ID,
        expect.anything(),
      );
    });
  });

  // ─── Operator-created orders (TASK-341) ──────────────────────────────────────
  // A phone order. The shop still sells at its own price, and the operator is
  // not a reason to oversell.

  describe('adminCreateOrder', () => {
    const catalogueProduct = {
      id: 'product-uuid-1',
      name: 'iPhone 15 Pro Case',
      price: { toString: () => '499.00' },
      stock: 10,
      isActive: true,
      category: { isActive: true, ancestorsActive: true },
      deletedAt: null as Date | null,
    };

    const dto = {
      contact: guestContact,
      shippingAddress: address,
      items: [{ productId: 'product-uuid-1', quantity: 2 }],
    };

    beforeEach(() => {
      orderRepositoryMock.findOrderableProducts.mockResolvedValue([catalogueProduct]);
      orderRepositoryMock.createManual.mockResolvedValue(makeOrder());
    });

    it('never pings the shop — staff took this order (TASK-677)', async () => {
      await service.adminCreateOrder(dto, ADMIN_ID);

      expect(shopNotifierMock.enqueueNewOrder).not.toHaveBeenCalled();
    });

    describe("the account's Telegram (TASK-680)", () => {
      it('queues the confirmation for the named account, after the commit (no tx)', async () => {
        userRepositoryMock.findById.mockResolvedValue(recipient);
        customerNotifierMock.enqueueOrderConfirmation.mockResolvedValue(1);
        orderRepositoryMock.createManual.mockResolvedValue(
          makeOrder({ deliveryMethod: DeliveryMethod.NOVA_POSHTA }),
        );

        await service.adminCreateOrder({ ...dto, userId: USER_ID }, ADMIN_ID);

        expect(customerNotifierMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
        const call = customerNotifierMock.enqueueOrderConfirmation.mock.calls[0];
        expect(call[0]).toEqual({
          orderId: 'order-uuid-1',
          orderNumber: 10045,
          total: '69.97',
          itemsCount: 2,
          deliveryMethod: 'NOVA_POSHTA',
        });
        expect(call[1]).toEqual({ userId: USER_ID });
        expect(call[2]).toBeUndefined();
        // The letter to the dictated address is unchanged.
        expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
      });

      it('asks for no chat for a guest phone order', async () => {
        await service.adminCreateOrder(dto, ADMIN_ID);

        expect(customerNotifierMock.enqueueOrderConfirmation).not.toHaveBeenCalled();
      });

      it('never fails the committed order when the Telegram row cannot be queued', async () => {
        userRepositoryMock.findById.mockResolvedValue(recipient);
        customerNotifierMock.enqueueOrderConfirmation.mockRejectedValueOnce(new Error('db down'));

        await expect(
          service.adminCreateOrder({ ...dto, userId: USER_ID }, ADMIN_ID),
        ).resolves.toEqual(expect.objectContaining({ order: expect.any(OrderEntity) }));
        expect(pinoLoggerMock.error).toHaveBeenCalledWith(
          expect.objectContaining({ event: 'order.customer_telegram_failed' }),
          expect.any(String),
        );
      });
    });

    it('prices the order from the catalogue, never from the request', async () => {
      await service.adminCreateOrder(dto, ADMIN_ID);

      expect(orderRepositoryMock.createManual).toHaveBeenCalledWith(
        expect.objectContaining({
          items: [
            expect.objectContaining({ productId: 'product-uuid-1', quantity: 2, price: '499.00' }),
          ],
        }),
        ADMIN_ID,
      );
    });

    // TASK-643: a phone order is classified by the same rule as a legacy checkout
    // and the TASK-642 backfill — an NP city ref means Nova Poshta, otherwise the
    // address is free text. Pricing of manual orders is untouched.
    it('records a phone order with an NP city ref as NOVA_POSHTA', async () => {
      await service.adminCreateOrder(
        { ...dto, shippingAddress: { ...address, npCityRef: 'city-ref-1' } },
        ADMIN_ID,
      );

      expect(orderRepositoryMock.createManual).toHaveBeenCalledWith(
        expect.objectContaining({ deliveryMethod: 'NOVA_POSHTA', shippingCost: 0 }),
        ADMIN_ID,
      );
    });

    // TASK-1021: the delivery × payment matrix holds for a phone order too — the
    // operator could otherwise send a card link for an OTHER order whose shipping
    // is still to be quoted, i.e. charge an amount known to be wrong.
    describe('the delivery × payment matrix (TASK-1021)', () => {
      it.each(['ONLINE', 'INSTALLMENTS'] as const)(
        'refuses a free-text (OTHER) phone order paid %s with 400 DELIVERY_PAYMENT_NOT_ALLOWED',
        async (paymentMethod) => {
          let caught: unknown;
          try {
            await service.adminCreateOrder({ ...dto, paymentMethod }, ADMIN_ID);
          } catch (err) {
            caught = err;
          }

          expect(caught).toBeInstanceOf(BadRequestException);
          const body = (caught as BadRequestException).getResponse() as {
            error: string;
            message: unknown;
          };
          expect(body.error).toBe('DELIVERY_PAYMENT_NOT_ALLOWED');
          // One Ukrainian sentence for the operator, like the checkout's.
          expect(typeof body.message).toBe('string');
          expect(body.message).toMatch(/[а-щьюяєіїґ]/i);
          // Refused before anything was reserved or written.
          expect(orderRepositoryMock.findOrderableProducts).not.toHaveBeenCalled();
          expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
        },
      );

      it('lets a free-text phone order be paid on delivery', async () => {
        await service.adminCreateOrder({ ...dto, paymentMethod: 'ON_DELIVERY' }, ADMIN_ID);

        expect(orderRepositoryMock.createManual).toHaveBeenCalled();
      });

      // R2 A3 (TASK-2047): «Переказ на рахунок ФОП» — the admin matrix admits
      // it with every delivery method, an OTHER one included.
      it.each([null, 'city-ref-1'])(
        'lets a phone order be paid by BANK_TRANSFER (npCityRef %s)',
        async (npCityRef) => {
          await service.adminCreateOrder(
            {
              ...dto,
              shippingAddress: { ...address, npCityRef: npCityRef ?? undefined },
              paymentMethod: 'BANK_TRANSFER',
            },
            ADMIN_ID,
          );

          expect(orderRepositoryMock.createManual).toHaveBeenCalled();
        },
      );

      it('lets a free-text phone order with no payment method through (it means on delivery)', async () => {
        await service.adminCreateOrder(dto, ADMIN_ID);

        expect(orderRepositoryMock.createManual).toHaveBeenCalled();
      });

      it('lets a Nova Poshta phone order be paid ONLINE', async () => {
        await service.adminCreateOrder(
          {
            ...dto,
            shippingAddress: { ...address, npCityRef: 'city-ref-1' },
            paymentMethod: 'ONLINE',
          },
          ADMIN_ID,
        );

        expect(orderRepositoryMock.createManual).toHaveBeenCalledWith(
          expect.objectContaining({ deliveryMethod: 'NOVA_POSHTA', paymentMethod: 'ONLINE' }),
          ADMIN_ID,
        );
      });
    });

    it('records a free-text phone order as OTHER, its cost still to be agreed', async () => {
      await service.adminCreateOrder(dto, ADMIN_ID);

      const [params] = orderRepositoryMock.createManual.mock.calls[0];
      expect(params.deliveryMethod).toBe('OTHER');
      // TASK-1019: booked 0 like a storefront OTHER, and flagged so no surface
      // renders the 0 as free delivery.
      expect(params.shippingCost).toBe(0);
      expect(params.shippingAddress).toMatchObject({ shippingCostPending: true, carrier: null });
    });

    // TASK-1973 / TASK-1019: the operator chooses the method, like a shopper does.
    describe('an explicit delivery method (TASK-1973)', () => {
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
      const npAddress = { ...address, npCityRef: 'city-ref-1', npWarehouseRef: 'wh-ref-1' };
      const allEnabled = {
        enabledMethods: ['NOVA_POSHTA', 'PICKUP', 'COURIER', 'OTHER'],
        courier: { price: '120.00', freeFrom: null, cityName: 'Київ' },
      };

      const params = () =>
        orderRepositoryMock.createManual.mock.calls[0][0] as Record<string, unknown> & {
          shippingAddress: Record<string, unknown>;
        };

      async function delivery400(promise: Promise<unknown>, code: string): Promise<void> {
        let caught: unknown;
        try {
          await promise;
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(BadRequestException);
        const body = (caught as BadRequestException).getResponse() as {
          error: string;
          message: unknown;
        };
        expect(body.error).toBe(code);
        expect(body.message).toMatch(/[а-щьюяєіїґ]/i);
        expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
      }

      beforeEach(() => {
        deliveryServiceMock.getMethodSettings.mockResolvedValue(allEnabled);
        deliveryServiceMock.resolveActivePickupPoint.mockResolvedValue(point);
      });

      it('books a pickup at an active point with the point frozen into the snapshot', async () => {
        await service.adminCreateOrder(
          { ...dto, shippingAddress: npAddress, deliveryMethod: 'PICKUP', pickupPointId: POINT_ID },
          ADMIN_ID,
        );

        expect(deliveryServiceMock.resolveActivePickupPoint).toHaveBeenCalledWith(POINT_ID);
        const p = params();
        expect(p.deliveryMethod).toBe('PICKUP');
        expect(p.pickupPointId).toBe(POINT_ID);
        expect(p.shippingCost).toBe(0);
        expect(p.shippingAddress).toMatchObject({
          firstName: 'Olena',
          city: 'Київ',
          address1: 'вул. Хрещатик, 1',
          deliveryMethod: 'PICKUP',
          carrier: null,
          pickupPointName: 'Магазин на Хрещатику',
          pickupPointAddress: 'вул. Хрещатик, 1',
          pickupPointHours: 'Пн–Пт 10:00–19:00',
          pickupPointPhone: '+380441234567',
          pickupPointMapUrl: 'https://maps.example.com/p/1',
        });
        // NP refs on a pickup order would make it read as a parcel.
        expect(p.shippingAddress).not.toHaveProperty('npCityRef');
      });

      it('refuses PICKUP without a point', async () => {
        await delivery400(
          service.adminCreateOrder({ ...dto, deliveryMethod: 'PICKUP' }, ADMIN_ID),
          'DELIVERY_PICKUP_POINT_REQUIRED',
        );
      });

      it('refuses a point that is gone or deactivated', async () => {
        deliveryServiceMock.resolveActivePickupPoint.mockResolvedValue(null);

        await delivery400(
          service.adminCreateOrder(
            { ...dto, deliveryMethod: 'PICKUP', pickupPointId: POINT_ID },
            ADMIN_ID,
          ),
          'DELIVERY_PICKUP_POINT_UNAVAILABLE',
        );
      });

      it('adds an agreed OTHER cost to the order and drops the «to be quoted» flag (TASK-1019)', async () => {
        await service.adminCreateOrder(
          { ...dto, shippingAddress: npAddress, deliveryMethod: 'OTHER', shippingCost: 150 },
          ADMIN_ID,
        );

        const p = params();
        expect(p.deliveryMethod).toBe('OTHER');
        expect(p.shippingCost).toBe(150);
        expect(p.shippingAddress).toMatchObject({ deliveryMethod: 'OTHER', carrier: null });
        expect(p.shippingAddress).not.toHaveProperty('shippingCostPending');
        expect(p.shippingAddress).not.toHaveProperty('npCityRef');
      });

      it('books an explicit OTHER without a cost as «to be quoted»', async () => {
        await service.adminCreateOrder({ ...dto, deliveryMethod: 'OTHER' }, ADMIN_ID);

        expect(params().shippingCost).toBe(0);
        expect(params().shippingAddress).toMatchObject({ shippingCostPending: true });
      });

      // B-13 / TASK-2054: the buyer pays Nova Poshta at the branch, so its
      // estimate is not part of what they owe the shop — only a reference the
      // snapshot keeps for the letter and the order pages.
      it('keeps Nova Poshta out of the total and its estimate in the snapshot', async () => {
        deliveryServiceMock.estimateShipping.mockResolvedValue({ cost: '95.00', etaDays: 2 });

        await service.adminCreateOrder(
          { ...dto, shippingAddress: npAddress, deliveryMethod: 'NOVA_POSHTA' },
          ADMIN_ID,
        );

        expect(deliveryServiceMock.estimateShipping).toHaveBeenCalledWith('city-ref-1');
        expect(params().shippingCost).toBe(0);
        expect(params().shippingAddress).toMatchObject({
          deliveryMethod: 'NOVA_POSHTA',
          carrier: 'NOVA_POSHTA',
          npCityRef: 'city-ref-1',
          npShippingEstimate: '95.00',
        });
      });

      it('takes the phone order without the estimate when Nova Poshta fails', async () => {
        deliveryServiceMock.estimateShipping.mockRejectedValue(
          new DeliveryNotConfiguredException(),
        );

        await service.adminCreateOrder(
          { ...dto, shippingAddress: npAddress, deliveryMethod: 'NOVA_POSHTA' },
          ADMIN_ID,
        );

        expect(params().shippingCost).toBe(0);
        expect(params().shippingAddress).not.toHaveProperty('npShippingEstimate');
      });

      it('prices an enabled courier at the shop’s flat rate', async () => {
        await service.adminCreateOrder({ ...dto, deliveryMethod: 'COURIER' }, ADMIN_ID);

        expect(params().deliveryMethod).toBe('COURIER');
        expect(params().shippingCost).toBe(120);
      });

      it.each(['NOVA_POSHTA', 'PICKUP', 'COURIER'] as const)(
        'refuses an agreed cost on %s with 400 DELIVERY_SHIPPING_COST_NOT_ALLOWED',
        async (deliveryMethod) => {
          await delivery400(
            service.adminCreateOrder(
              {
                ...dto,
                shippingAddress: npAddress,
                deliveryMethod,
                pickupPointId: POINT_ID,
                shippingCost: 50,
              },
              ADMIN_ID,
            ),
            'DELIVERY_SHIPPING_COST_NOT_ALLOWED',
          );
        },
      );

      it.each(['PICKUP', 'COURIER', 'OTHER', 'NOVA_POSHTA'] as const)(
        'refuses %s while the shop has it switched off',
        async (deliveryMethod) => {
          deliveryServiceMock.getMethodSettings.mockResolvedValue({
            ...allEnabled,
            enabledMethods: allEnabled.enabledMethods.filter((m) => m !== deliveryMethod),
          });

          await delivery400(
            service.adminCreateOrder(
              { ...dto, shippingAddress: npAddress, deliveryMethod, pickupPointId: POINT_ID },
              ADMIN_ID,
            ),
            'DELIVERY_METHOD_UNAVAILABLE',
          );
        },
      );

      // TASK-1020: «ref ⇔ not OTHER» — a Nova Poshta order without a city ref
      // cannot be handed to the carrier.
      it('refuses an explicit NOVA_POSHTA without an NP city', async () => {
        await delivery400(
          service.adminCreateOrder({ ...dto, deliveryMethod: 'NOVA_POSHTA' }, ADMIN_ID),
          'DELIVERY_NP_CITY_REQUIRED',
        );
      });

      it('lets a pickup order be paid ONLINE — its amount is final', async () => {
        await service.adminCreateOrder(
          { ...dto, deliveryMethod: 'PICKUP', pickupPointId: POINT_ID, paymentMethod: 'ONLINE' },
          ADMIN_ID,
        );

        expect(params()).toMatchObject({ deliveryMethod: 'PICKUP', paymentMethod: 'ONLINE' });
      });

      it('refuses OTHER paid ONLINE even with an agreed cost — the admin matrix is unchanged', async () => {
        await delivery400(
          service.adminCreateOrder(
            { ...dto, deliveryMethod: 'OTHER', shippingCost: 100, paymentMethod: 'ONLINE' },
            ADMIN_ID,
          ),
          'DELIVERY_PAYMENT_NOT_ALLOWED',
        );
      });
    });

    it('records the acting operator on the order', async () => {
      await service.adminCreateOrder(dto, ADMIN_ID);

      // Unlike a self-service order this one HAS an acting user, and recording
      // them is the point of auditing manual orders.
      expect(orderRepositoryMock.createManual).toHaveBeenCalledWith(expect.anything(), ADMIN_ID);
    });

    it('requires either an account or contact details', async () => {
      await expect(
        service.adminCreateOrder({ shippingAddress: address, items: dto.items }, ADMIN_ID),
      ).rejects.toThrow(BadRequestException);

      expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
    });

    it('creates against an existing account when one is named', async () => {
      userRepositoryMock.findById.mockResolvedValue(recipient);

      await service.adminCreateOrder({ ...dto, contact: undefined, userId: USER_ID }, ADMIN_ID);

      expect(orderRepositoryMock.createManual).toHaveBeenCalledWith(
        expect.objectContaining({ userId: USER_ID }),
        ADMIN_ID,
      );
    });

    it('refuses to place an order for a deactivated account', async () => {
      userRepositoryMock.findById.mockResolvedValue(bannedUser);

      await expect(
        service.adminCreateOrder({ ...dto, contact: undefined, userId: USER_ID }, ADMIN_ID),
      ).rejects.toThrow(ForbiddenException);
    });

    it('refuses a product that has been withdrawn from sale', async () => {
      orderRepositoryMock.findOrderableProducts.mockResolvedValue([
        { ...catalogueProduct, isActive: false },
      ]);

      await expect(service.adminCreateOrder(dto, ADMIN_ID)).rejects.toThrow(
        OrderLinesRefusedException,
      );
      expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
    });

    it('refuses a product whose category has been withdrawn from sale', async () => {
      orderRepositoryMock.findOrderableProducts.mockResolvedValue([
        { ...catalogueProduct, category: { isActive: false, ancestorsActive: true } },
      ]);

      await expect(service.adminCreateOrder(dto, ADMIN_ID)).rejects.toThrow(
        OrderLinesRefusedException,
      );
    });

    it('refuses to oversell — an operator is not an exemption', async () => {
      orderRepositoryMock.findOrderableProducts.mockResolvedValue([
        { ...catalogueProduct, stock: 1 },
      ]);

      await expect(service.adminCreateOrder(dto, ADMIN_ID)).rejects.toThrow(
        OrderLinesRefusedException,
      );
      expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
    });

    // TASK-2442: the same coded refusal checkout gives, every failing line at once.
    it('reports every refused line together, a withdrawn one as UNAVAILABLE first', async () => {
      orderRepositoryMock.findOrderableProducts.mockResolvedValue([
        { ...catalogueProduct, stock: 1 },
        // Withdrawn AND short: withdrawal is what the operator can act on.
        {
          ...catalogueProduct,
          id: 'product-uuid-2',
          name: 'Screen Protector',
          stock: 0,
          isActive: false,
        },
      ]);

      const error = (await service
        .adminCreateOrder(
          {
            ...dto,
            items: [
              { productId: 'product-uuid-1', quantity: 2 },
              { productId: 'product-uuid-2', quantity: 1 },
            ],
          },
          ADMIN_ID,
        )
        .catch((e: unknown) => e)) as OrderLinesRefusedException;

      expect(error).toBeInstanceOf(OrderLinesRefusedException);
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({ error: 'PRODUCT_UNAVAILABLE' });
      expect(error.lines).toEqual([
        {
          productId: 'product-uuid-1',
          name: 'iPhone 15 Pro Case',
          reason: 'INSUFFICIENT_STOCK',
          available: 1,
        },
        { productId: 'product-uuid-2', name: 'Screen Protector', reason: 'UNAVAILABLE' },
      ]);
      expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
    });

    // MX review of TASK-2442: a product deleted while the operator was building
    // the order is a coded UNAVAILABLE line next to the other refusals, not an
    // uncoded English 400 that hides them.
    it('reports a product deleted since it was picked as an UNAVAILABLE line, with the rest', async () => {
      orderRepositoryMock.findOrderableProducts.mockResolvedValue([
        { ...catalogueProduct, stock: 1 },
        {
          ...catalogueProduct,
          id: 'product-uuid-2',
          name: 'Screen Protector',
          deletedAt: new Date('2026-12-01T10:00:00Z'),
        },
      ]);

      const error = (await service
        .adminCreateOrder(
          {
            ...dto,
            items: [
              { productId: 'product-uuid-1', quantity: 2 },
              { productId: 'product-uuid-2', quantity: 1 },
            ],
          },
          ADMIN_ID,
        )
        .catch((e: unknown) => e)) as OrderLinesRefusedException;

      expect(error).toBeInstanceOf(OrderLinesRefusedException);
      expect(error.getResponse()).toMatchObject({ error: 'PRODUCT_UNAVAILABLE' });
      expect(error.lines).toEqual([
        {
          productId: 'product-uuid-1',
          name: 'iPhone 15 Pro Case',
          reason: 'INSUFFICIENT_STOCK',
          available: 1,
        },
        { productId: 'product-uuid-2', name: 'Screen Protector', reason: 'UNAVAILABLE' },
      ]);
      expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
    });

    it('refuses a product id that is not in the catalogue', async () => {
      orderRepositoryMock.findOrderableProducts.mockResolvedValue([]);

      await expect(service.adminCreateOrder(dto, ADMIN_ID)).rejects.toThrow(BadRequestException);
    });

    it('returns the operator-only fields on the response', async () => {
      orderRepositoryMock.createManual.mockResolvedValue(
        makeOrder({ internalNotes: 'Paid cash at the counter' }),
      );

      const result = await service.adminCreateOrder(
        { ...dto, internalNotes: 'Paid cash at the counter' },
        ADMIN_ID,
      );

      expect(result.order.internalNotes).toBe('Paid cash at the counter');
    });

    // ── TASK-484: the buyer's way to see a phone order ────────────────────────

    it('mints an access token and stores only its SHA-256', async () => {
      configValues.set('STORE_CLIENT_URL', 'https://shop.example.com');

      const { accessUrl } = await service.adminCreateOrder(dto, ADMIN_ID);

      const rawToken = accessUrl!.split('/').pop()!;
      const [params] = orderRepositoryMock.createManual.mock.calls.at(-1)!;
      expect(params.accessTokenHash).toBe(createHash('sha256').update(rawToken).digest('hex'));
      // The raw value is returned to the caller and never handed to the DB.
      expect(JSON.stringify(params)).not.toContain(rawToken);
    });

    it('hands the operator a link to the same page a guest checkout produces', async () => {
      configValues.set('STORE_CLIENT_URL', 'https://shop.example.com');

      const { accessUrl } = await service.adminCreateOrder(dto, ADMIN_ID);

      expect(accessUrl).toMatch(/^https:\/\/shop\.example\.com\/orders\/guest\/[0-9a-f]{64}$/);
    });

    it('sends the same confirmation letter when the customer dictated an email', async () => {
      configValues.set('STORE_CLIENT_URL', 'https://shop.example.com');

      await service.adminCreateOrder(dto, ADMIN_ID);

      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledWith(
        expect.objectContaining({
          to: guestContact.email,
          orderStatusUrl: expect.stringContaining('/orders/guest/'),
          // TASK-483: and the route back that does not depend on the letter.
          orderLookupUrl: 'https://shop.example.com/orders/status',
        }),
      );
    });

    it('sends no letter when the operator only had a name and a number', async () => {
      // `ManualOrderContactDto.email` is typed `string` on purpose but is absent
      // at runtime when the operator leaves it empty (see the DTO's comment).
      const noEmail = undefined as unknown as string;
      await service.adminCreateOrder(
        { ...dto, contact: { ...guestContact, email: noEmail } },
        ADMIN_ID,
      );

      expect(mailOutboxServiceMock.enqueueOrderConfirmation).not.toHaveBeenCalled();
    });

    it('still stores a token on a dev box with no STORE_CLIENT_URL — only the URL is missing', async () => {
      const { accessUrl } = await service.adminCreateOrder(dto, ADMIN_ID);

      expect(accessUrl).toBeNull();
      const [params] = orderRepositoryMock.createManual.mock.calls.at(-1)!;
      expect(params.accessTokenHash).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  // ─── issueOrderAccessLink (TASK-484) ─────────────────────────────────────────

  describe('issueOrderAccessLink', () => {
    const ORDER_ID = 'order-uuid-1';

    beforeEach(() => {
      configValues.set('STORE_CLIENT_URL', 'https://shop.example.com');
      // A guest order — the only kind a link is issued for (TASK-623).
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ userId: null }));
      orderRepositoryMock.rotateAccessToken.mockResolvedValue(now);
    });

    it('issues a link for a guest order', async () => {
      const { url } = await service.issueOrderAccessLink(ORDER_ID);

      expect(url).toMatch(/^https:\/\/shop\.example\.com\/orders\/guest\/[0-9a-f]+$/);
      expect(orderRepositoryMock.rotateAccessToken).toHaveBeenCalledTimes(1);
    });

    it('409s for an account order, leaving the existing link untouched (TASK-623)', async () => {
      // The account holder reads the order in their cabinet. A 60-day bearer
      // link pasted into a chat would only widen who can read the address.
      orderRepositoryMock.findById.mockResolvedValue(makeOrder({ userId: USER_ID }));

      await expect(service.issueOrderAccessLink(ORDER_ID)).rejects.toThrow(ConflictException);
      expect(orderRepositoryMock.rotateAccessToken).not.toHaveBeenCalled();
    });

    it('409s for a guest order since claimed by an account — the cabinet is the way in now', async () => {
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ userId: USER_ID, guestEmail: 'buyer@example.com' }),
      );

      await expect(service.issueOrderAccessLink(ORDER_ID)).rejects.toThrow(ConflictException);
      expect(orderRepositoryMock.rotateAccessToken).not.toHaveBeenCalled();
    });

    it('writes a fresh hash, so the link the buyer had stops working', async () => {
      const { url } = await service.issueOrderAccessLink(ORDER_ID);

      const rawToken = url.split('/').pop()!;
      expect(orderRepositoryMock.rotateAccessToken).toHaveBeenCalledWith(
        ORDER_ID,
        createHash('sha256').update(rawToken).digest('hex'),
      );
    });

    it('reports when it was issued — the TTL is counted from there, not from the order date', async () => {
      const { issuedAt } = await service.issueOrderAccessLink(ORDER_ID);

      expect(issuedAt).toBe(now);
    });

    it('never returns the same link twice', async () => {
      const first = await service.issueOrderAccessLink(ORDER_ID);
      const second = await service.issueOrderAccessLink(ORDER_ID);

      expect(first.url).not.toBe(second.url);
    });

    it('404s for an order that does not exist, writing nothing', async () => {
      orderRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.issueOrderAccessLink(ORDER_ID)).rejects.toThrow(NotFoundException);
      expect(orderRepositoryMock.rotateAccessToken).not.toHaveBeenCalled();
    });

    it('refuses BEFORE writing when there is no storefront address to link to', async () => {
      // Rotating here would kill a working link and hand back nothing usable.
      configValues.clear();

      await expect(service.issueOrderAccessLink(ORDER_ID)).rejects.toThrow(BadRequestException);
      expect(orderRepositoryMock.rotateAccessToken).not.toHaveBeenCalled();
    });

    it('logs the rotation without the token or the URL that carries it', async () => {
      const { url } = await service.issueOrderAccessLink(ORDER_ID);

      // The operator log is shipped, searched and pasted into tickets. A link in
      // it is a credential in it: anybody who can read the log could then open
      // the customer's order, which is the exact thing hashing at rest prevents
      // on the database side.
      const rawToken = url.split('/').pop()!;
      const logged = pinoLoggerMock.info.mock.calls.filter(
        ([context]) => (context as { event?: string })?.event === 'order.access_link_issued',
      );
      expect(logged).toHaveLength(1);
      expect(JSON.stringify(logged)).not.toContain(rawToken);
      expect(logged[0][0]).toEqual({ event: 'order.access_link_issued', orderId: ORDER_ID });
    });
  });

  // ─── Pre-shipment address correction (TASK-341) ──────────────────────────────

  // TASK-786: the address is one more field of the same admin edit — one
  // service call, one conditional write, one version check.
  describe('adminUpdateDetails — shipping address', () => {
    const newAddress = { ...address, city: 'Львів' };

    beforeEach(() => {
      orderRepositoryMock.updateDetails.mockResolvedValue(makeOrder());
    });

    it.each([OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING])(
      'corrects the address while the order is still %s',
      async (status) => {
        orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status }));

        await service.adminUpdateDetails(
          'order-uuid-1',
          { shippingAddress: newAddress },
          { expectedUpdatedAt: now, actor: staffActor },
        );

        // TASK-1020: written as a delivery snapshot, never as a bare address —
        // a legacy order without an NP ref reads as OTHER.
        expect(orderRepositoryMock.updateDetails).toHaveBeenCalledWith(
          'order-uuid-1',
          { shippingAddress: { ...newAddress, deliveryMethod: 'OTHER', carrier: null } },
          expect.anything(),
        );
      },
    );

    it.each([OrderStatus.SHIPPED, OrderStatus.DELIVERED])(
      'refuses once the parcel is with the courier (%s) — and writes nothing else either',
      async (status) => {
        orderRepositoryMock.findById.mockResolvedValue(makeOrder({ status }));

        // Editing the order would not move the parcel — it would only make the
        // record disagree with reality, and the record is what support reads.
        // The waybill in the same request is refused with it: no half-applied edit.
        await expect(
          service.adminUpdateDetails(
            'order-uuid-1',
            { shippingAddress: newAddress, trackingNumber: '20450000000001' },
            { expectedUpdatedAt: now, actor: staffActor },
          ),
        ).rejects.toThrow(ConflictException);
        expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
      },
    );

    it('writes the address and the waybill in ONE guarded write with the caller’s version', async () => {
      const expectedUpdatedAt = new Date('2026-07-28T10:15:30.000Z');
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.PROCESSING, updatedAt: expectedUpdatedAt }),
      );

      await service.adminUpdateDetails(
        'order-uuid-1',
        { shippingAddress: newAddress, trackingNumber: '20450000000001', internalNotes: 'x' },
        { expectedUpdatedAt, actor: staffActor },
      );

      // Was two calls — the address with the lock, then the waybill WITHOUT it,
      // so a concurrent operator's waybill was silently overwritten.
      expect(orderRepositoryMock.updateDetails).toHaveBeenCalledTimes(1);
      expect(orderRepositoryMock.updateDetails).toHaveBeenCalledWith(
        'order-uuid-1',
        {
          shippingAddress: { ...newAddress, deliveryMethod: 'OTHER', carrier: null },
          trackingNumber: '20450000000001',
          internalNotes: 'x',
        },
        { expectedUpdatedAt, mayCorrectPayments: false, confirmBalanceChange: false },
      );
    });

    it('rejects a stale edit before touching anything', async () => {
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.PENDING, updatedAt: new Date('2026-07-28T10:20:00.000Z') }),
      );

      await expect(
        service.adminUpdateDetails(
          'order-uuid-1',
          { shippingAddress: newAddress, trackingNumber: '20450000000001' },
          { expectedUpdatedAt: new Date('2026-07-28T10:15:30.000Z'), actor: staffActor },
        ),
      ).rejects.toMatchObject({ response: { error: 'ORDER_STALE' } });

      expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
    });

    it('sends the shipment notice only after the write succeeded', async () => {
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.SHIPPED, trackingNumber: null }),
      );
      orderRepositoryMock.updateDetails.mockRejectedValue(new ConflictException('stale'));

      await expect(
        service.adminUpdateDetails(
          'order-uuid-1',
          { trackingNumber: '20450000000001' },
          { expectedUpdatedAt: now, actor: staffActor },
        ),
      ).rejects.toThrow(ConflictException);
      expect(mailOutboxServiceMock.enqueueOrderShipped).not.toHaveBeenCalled();
    });
  });

  // ─── Delivery edit on an existing order (TASK-1973 / 1020 / 1806 / AD-ORD-86) ─
  // The operator changes the method, the point or the agreed OTHER cost through
  // the same PATCH, and a contact edit no longer wipes the snapshot.

  describe('adminUpdateDetails — delivery', () => {
    const POINT_ID = '6f1c1f4e-6d8c-4c86-9d57-2a3f5f0c9a11';
    const OTHER_POINT_ID = '7a2d2e5f-7e9d-4d97-8e68-3b4f6a1d0b22';
    const point = {
      id: OTHER_POINT_ID,
      name: 'Магазин на Подолі',
      city: 'Київ',
      address: 'вул. Сагайдачного, 5',
      phone: null,
      workingHours: 'Щодня 10:00–20:00',
      mapUrl: 'https://maps.example.com/p/2',
    };
    const pickupSnapshot = {
      ...address,
      city: 'Київ',
      address1: 'вул. Хрещатик, 1',
      deliveryMethod: 'PICKUP',
      carrier: null,
      pickupPointName: 'Магазин на Хрещатику',
      pickupPointAddress: 'вул. Хрещатик, 1',
      pickupPointHours: 'Пн–Пт 10:00–19:00',
      pickupPointPhone: '+380441234567',
      pickupPointMapUrl: 'https://maps.example.com/p/1',
    };
    const npAddress = { ...address, npCityRef: 'city-ref-1', npWarehouseRef: 'wh-ref-1' };
    const npSnapshot = { ...npAddress, deliveryMethod: 'NOVA_POSHTA', carrier: 'NOVA_POSHTA' };
    const otherSnapshot = {
      ...address,
      deliveryMethod: 'OTHER',
      carrier: null,
      shippingCostPending: true,
    };

    // Every edit is guarded by the version it was decided on (TASK-2537).
    const edit = (
      fields: Parameters<OrderService['adminUpdateDetails']>[1],
      options: { changedBy?: string; confirmBalanceChange?: boolean } = {},
    ) =>
      service.adminUpdateDetails('order-uuid-1', fields, {
        expectedUpdatedAt: now,
        actor: staffActor,
        ...options,
      });

    const seed = (current: Partial<OrderWithItems>) => {
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ status: OrderStatus.CONFIRMED, ...current }),
      );
      orderRepositoryMock.updateDetails.mockResolvedValue(makeOrder(current));
    };
    const written = () =>
      orderRepositoryMock.updateDetails.mock.calls[0][1] as Record<string, unknown> & {
        shippingAddress: Record<string, unknown>;
      };

    async function refusedWith(promise: Promise<unknown>, code: string): Promise<void> {
      let caught: unknown;
      try {
        await promise;
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(BadRequestException);
      expect((caught as BadRequestException).getResponse()).toMatchObject({ error: code });
      expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
    }

    beforeEach(() => {
      deliveryServiceMock.getMethodSettings.mockResolvedValue({
        enabledMethods: ['NOVA_POSHTA', 'PICKUP', 'OTHER'],
        courier: { price: '120.00', freeFrom: null, cityName: 'Київ' },
      });
      deliveryServiceMock.resolveActivePickupPoint.mockResolvedValue(point);
    });

    // TASK-1020 / TASK-1806: the review of plan 184 U — a contact edit replaced
    // the snapshot and the point's name, hours and phone vanished.
    it('keeps the frozen pickup point when only the contacts change', async () => {
      seed({
        deliveryMethod: 'PICKUP',
        pickupPointId: POINT_ID,
        shippingAddress: pickupSnapshot as never,
      } as Partial<OrderWithItems>);

      await edit({
        shippingAddress: { ...address, firstName: 'Ірина', city: 'typed', address1: 'typed' },
      });

      expect(deliveryServiceMock.resolveActivePickupPoint).not.toHaveBeenCalled();
      const w = written();
      expect(w.shippingAddress).toEqual({ ...pickupSnapshot, firstName: 'Ірина' });
      // Nothing about the method or the money moved.
      expect(w).not.toHaveProperty('deliveryMethod');
      expect(w).not.toHaveProperty('pickupPointId');
      expect(w).not.toHaveProperty('shippingCost');
    });

    it('keeps the «to be quoted» flag of an OTHER order across a contact edit', async () => {
      seed({ deliveryMethod: 'OTHER', shippingAddress: otherSnapshot as never });

      await edit({
        shippingAddress: { ...address, phone: '+380671112233' },
      });

      expect(written().shippingAddress).toEqual({ ...otherSnapshot, phone: '+380671112233' });
    });

    it('keeps an NP order’s carrier and refuses to drop its city ref (ref ⇔ not OTHER)', async () => {
      seed({ deliveryMethod: 'NOVA_POSHTA', shippingAddress: npSnapshot as never });
      // No estimate for the new city: the snapshot carries none (TASK-2054).
      deliveryServiceMock.estimateShipping.mockResolvedValue({ cost: '0.00', etaDays: null });

      await refusedWith(edit({ shippingAddress: address }), 'DELIVERY_NP_CITY_REQUIRED');

      await edit({
        shippingAddress: { ...npAddress, npCityRef: 'city-ref-2' },
      });
      expect(written().shippingAddress).toEqual({ ...npSnapshot, npCityRef: 'city-ref-2' });
    });

    // TASK-2054: the NP estimate is a reference kept in the snapshot. The admin
    // form sends a plain address, so the snapshot is rebuilt on every edit —
    // the estimate must survive a contact edit and follow a new city.
    describe('the Nova Poshta estimate (TASK-2054)', () => {
      const estimated = { ...npSnapshot, npShippingEstimate: '95.00' };

      it('carries the estimate over a contact edit without asking Nova Poshta again', async () => {
        seed({ deliveryMethod: 'NOVA_POSHTA', shippingAddress: estimated as never });

        await edit({ shippingAddress: { ...npAddress, phone: '+380671112233' } });

        expect(deliveryServiceMock.estimateShipping).not.toHaveBeenCalled();
        expect(written().shippingAddress).toEqual({ ...estimated, phone: '+380671112233' });
        expect(written()).not.toHaveProperty('shippingCost');
      });

      it('re-estimates when the city changes — the total is not touched', async () => {
        seed({ deliveryMethod: 'NOVA_POSHTA', shippingAddress: estimated as never });
        deliveryServiceMock.estimateShipping.mockResolvedValue({ cost: '120.00', etaDays: 3 });

        await edit({ shippingAddress: { ...npAddress, npCityRef: 'city-ref-2' } });

        expect(deliveryServiceMock.estimateShipping).toHaveBeenCalledWith('city-ref-2');
        expect(written().shippingAddress).toMatchObject({
          npCityRef: 'city-ref-2',
          npShippingEstimate: '120.00',
        });
        expect(written()).not.toHaveProperty('shippingCost');
      });

      it('drops the old city’s estimate when the new one cannot be had', async () => {
        seed({ deliveryMethod: 'NOVA_POSHTA', shippingAddress: estimated as never });
        deliveryServiceMock.estimateShipping.mockRejectedValue(new Error('NP down'));

        await edit({ shippingAddress: { ...npAddress, npCityRef: 'city-ref-2' } });

        expect(written().shippingAddress).not.toHaveProperty('npShippingEstimate');
      });

      it('estimates an order moved to Nova Poshta — still 0 in the total', async () => {
        seed({ deliveryMethod: 'OTHER', shippingAddress: otherSnapshot as never });
        deliveryServiceMock.estimateShipping.mockResolvedValue({ cost: '95.00', etaDays: 2 });

        await edit({ deliveryMethod: 'NOVA_POSHTA', shippingAddress: npAddress });

        expect(deliveryServiceMock.estimateShipping).toHaveBeenCalledWith('city-ref-1');
        expect(written()).toMatchObject({ deliveryMethod: 'NOVA_POSHTA', shippingCost: 0 });
        expect(written().shippingAddress).toEqual(estimated);
      });

      it('drops the estimate when the order leaves Nova Poshta', async () => {
        seed({ deliveryMethod: 'NOVA_POSHTA', shippingAddress: estimated as never });

        await edit({ deliveryMethod: 'OTHER', shippingAddress: address });

        expect(written().shippingAddress).toEqual(otherSnapshot);
      });
    });

    it('moves an NP order to pickup: point resolved and frozen, NP refs dropped, cost 0', async () => {
      seed({ deliveryMethod: 'NOVA_POSHTA', shippingAddress: npSnapshot as never });

      await edit({
        deliveryMethod: 'PICKUP',
        pickupPointId: OTHER_POINT_ID,
        shippingAddress: npAddress,
      });

      expect(deliveryServiceMock.resolveActivePickupPoint).toHaveBeenCalledWith(OTHER_POINT_ID);
      const w = written();
      expect(w).toMatchObject({
        deliveryMethod: 'PICKUP',
        pickupPointId: OTHER_POINT_ID,
        shippingCost: 0,
      });
      expect(w.shippingAddress).toMatchObject({
        city: 'Київ',
        address1: 'вул. Сагайдачного, 5',
        pickupPointName: 'Магазин на Подолі',
        pickupPointMapUrl: 'https://maps.example.com/p/2',
        carrier: null,
      });
      expect(w.shippingAddress).not.toHaveProperty('npCityRef');
    });

    it('moves a pickup order to another point', async () => {
      seed({
        deliveryMethod: 'PICKUP',
        pickupPointId: POINT_ID,
        shippingAddress: pickupSnapshot as never,
      } as Partial<OrderWithItems>);

      await edit({ pickupPointId: OTHER_POINT_ID });

      expect(written()).toMatchObject({ pickupPointId: OTHER_POINT_ID });
      expect(written().shippingAddress).toMatchObject({
        pickupPointName: 'Магазин на Подолі',
        pickupPointPhone: null,
      });
    });

    it('moves a pickup order to Nova Poshta: the point is cleared from the order', async () => {
      seed({
        deliveryMethod: 'PICKUP',
        pickupPointId: POINT_ID,
        shippingAddress: pickupSnapshot as never,
      } as Partial<OrderWithItems>);
      deliveryServiceMock.estimateShipping.mockResolvedValue({ cost: '0.00', etaDays: null });

      await edit({
        deliveryMethod: 'NOVA_POSHTA',
        shippingAddress: npAddress,
      });

      const w = written();
      expect(w).toMatchObject({
        deliveryMethod: 'NOVA_POSHTA',
        pickupPointId: null,
        shippingCost: 0,
      });
      expect(w.shippingAddress).toEqual(npSnapshot);
    });

    it('refuses PICKUP without a point', async () => {
      seed({ deliveryMethod: 'NOVA_POSHTA', shippingAddress: npSnapshot as never });

      await refusedWith(edit({ deliveryMethod: 'PICKUP' }), 'DELIVERY_PICKUP_POINT_REQUIRED');
    });

    it('refuses a method the shop switched off', async () => {
      seed({ deliveryMethod: 'NOVA_POSHTA', shippingAddress: npSnapshot as never });

      await refusedWith(edit({ deliveryMethod: 'COURIER' }), 'DELIVERY_METHOD_UNAVAILABLE');
    });

    it('refuses a move the payment matrix forbids (a card order to OTHER)', async () => {
      seed({
        deliveryMethod: 'NOVA_POSHTA',
        paymentMethod: 'ONLINE',
        shippingAddress: npSnapshot as never,
      } as Partial<OrderWithItems>);

      await refusedWith(edit({ deliveryMethod: 'OTHER' }), 'DELIVERY_PAYMENT_NOT_ALLOWED');
    });

    it('books a move to OTHER without a cost as «to be quoted»', async () => {
      seed({ deliveryMethod: 'NOVA_POSHTA', shippingAddress: npSnapshot as never });

      await edit({
        deliveryMethod: 'OTHER',
        shippingAddress: address,
      });

      expect(written()).toMatchObject({ deliveryMethod: 'OTHER', shippingCost: 0 });
      expect(written().shippingAddress).toEqual(otherSnapshot);
    });

    // AD-ORD-86 / TASK-1019: the operator quotes the OTHER delivery afterwards.
    it('sets the agreed OTHER cost and clears the «to be quoted» flag', async () => {
      seed({ deliveryMethod: 'OTHER', shippingAddress: otherSnapshot as never });

      await edit({ shippingCost: 180 }, { changedBy: ADMIN_ID });

      const [, w, options] = orderRepositoryMock.updateDetails.mock.calls[0];
      expect(w.shippingCost).toBe(180);
      expect(w).not.toHaveProperty('deliveryMethod');
      expect(w.shippingAddress).toEqual({ ...address, deliveryMethod: 'OTHER', carrier: null });
      // The money write records who quoted it (the ledger's history row).
      expect(options).toEqual({
        expectedUpdatedAt: now,
        changedBy: ADMIN_ID,
        mayCorrectPayments: false,
        confirmBalanceChange: false,
      });
    });

    // TASK-2375: the repository decides under the lock whether the price may
    // move on a paid order; the service only says who is asking.
    describe('the money gate (TASK-2375)', () => {
      beforeEach(() => {
        seed({ deliveryMethod: 'OTHER', shippingAddress: otherSnapshot as never });
      });

      it('asks the permission service about payments:correct for the acting operator', async () => {
        await edit({ shippingCost: 180 });

        expect(permissionServiceMock.actorHasPermission).toHaveBeenCalledWith(
          staffActor,
          'payments:correct',
        );
      });

      it('forwards a granted permission and the operator’s confirmation', async () => {
        permissionServiceMock.actorHasPermission.mockReturnValueOnce(true);

        await edit({ shippingCost: 180 }, { confirmBalanceChange: true });

        expect(orderRepositoryMock.updateDetails.mock.calls[0][2]).toMatchObject({
          mayCorrectPayments: true,
          confirmBalanceChange: true,
        });
      });

      it('forwards a missing permission as false, never as absent', async () => {
        await edit({ shippingCost: 180 }, { confirmBalanceChange: true });

        expect(orderRepositoryMock.updateDetails.mock.calls[0][2]).toMatchObject({
          mayCorrectPayments: false,
          confirmBalanceChange: true,
        });
      });

      it('does not hand the actor itself to the repository', async () => {
        await edit({ shippingCost: 180 });

        expect(orderRepositoryMock.updateDetails.mock.calls[0][2]).not.toHaveProperty('actor');
      });
    });

    it.each(['NOVA_POSHTA', 'PICKUP'] as const)(
      'refuses an agreed cost on a %s order',
      async (deliveryMethod) => {
        seed({
          deliveryMethod,
          pickupPointId: POINT_ID,
          shippingAddress: (deliveryMethod === 'PICKUP' ? pickupSnapshot : npSnapshot) as never,
        } as Partial<OrderWithItems>);

        await refusedWith(edit({ shippingCost: 50 }), 'DELIVERY_SHIPPING_COST_NOT_ALLOWED');
      },
    );

    it.each([OrderStatus.SHIPPED, OrderStatus.DELIVERED])(
      'refuses a delivery change once the order is %s',
      async (status) => {
        seed({ status, deliveryMethod: 'OTHER', shippingAddress: otherSnapshot as never });

        // A code of its own (review R3), not the anonymous 409 the admin read as
        // «замовлення змінилося».
        await expect(edit({ shippingCost: 50 })).rejects.toMatchObject({
          response: { error: 'ORDER_DELIVERY_LOCKED' },
        });
        await expect(edit({ deliveryMethod: 'NOVA_POSHTA' })).rejects.toThrow(ConflictException);
        expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
      },
    );
  });

  // ─── Tracking number + shipment notice (TASK-335) ────────────────────────────
  // Until now a parcel left the warehouse and the customer found out by
  // refreshing the site, if they thought to.

  describe('shipment notice', () => {
    const seedShipped = (current: Partial<OrderWithItems>, updated: Partial<OrderWithItems>) => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder(current));
      orderRepositoryMock.updateStatus.mockResolvedValue(makeOrder(updated));
      orderRepositoryMock.findRecipient.mockResolvedValue({
        email: 'buyer@example.com',
        name: 'Olena',
      });
    };

    it('enqueues the notice when the order reaches SHIPPED, with the waybill', async () => {
      seedShipped(
        { status: OrderStatus.PROCESSING },
        { status: OrderStatus.SHIPPED, trackingNumber: '20450000000001' },
      );

      await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID);

      expect(mailOutboxServiceMock.enqueueOrderShipped).toHaveBeenCalledWith({
        to: 'buyer@example.com',
        customerName: 'Olena',
        order: {
          id: 'order-uuid-1',
          number: 10045,
          trackingNumber: '20450000000001',
          deliveryMethod: null,
        },
      });
    });

    it('passes the delivery method, so a pickup order gets the «готове до видачі» letter', async () => {
      seedShipped(
        { status: OrderStatus.PROCESSING },
        { status: OrderStatus.SHIPPED, deliveryMethod: 'PICKUP', trackingNumber: null },
      );

      await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID);

      expect(mailOutboxServiceMock.enqueueOrderShipped).toHaveBeenCalledWith(
        expect.objectContaining({
          order: {
            id: 'order-uuid-1',
            number: 10045,
            trackingNumber: null,
            deliveryMethod: 'PICKUP',
          },
        }),
      );
    });

    it('still tells the customer when no waybill has been entered yet', async () => {
      seedShipped(
        { status: OrderStatus.PROCESSING },
        { status: OrderStatus.SHIPPED, trackingNumber: null },
      );

      await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID);

      // "On its way" with no number still beats silence.
      expect(mailOutboxServiceMock.enqueueOrderShipped).toHaveBeenCalledWith(
        expect.objectContaining({
          order: { id: 'order-uuid-1', number: 10045, trackingNumber: null, deliveryMethod: null },
        }),
      );
    });

    it('sends nothing on a transition that is not a shipment', async () => {
      seedShipped({ status: OrderStatus.PENDING }, { status: OrderStatus.CONFIRMED });

      await service.updateStatus('order-uuid-1', OrderStatus.CONFIRMED, ADMIN_ID);

      expect(mailOutboxServiceMock.enqueueOrderShipped).not.toHaveBeenCalled();
    });

    it('does NOT fail the status change when the notice cannot be enqueued', async () => {
      seedShipped({ status: OrderStatus.PROCESSING }, { status: OrderStatus.SHIPPED });
      mailOutboxServiceMock.enqueueOrderShipped.mockRejectedValue(new Error('outbox down'));

      // The parcel is physically gone. Failing the transition would leave the
      // operator retrying a move the state machine then refuses — stuck with a
      // shipped parcel and an order that says otherwise.
      await expect(
        service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID),
      ).resolves.toBeInstanceOf(OrderEntity);
    });

    it('warns and sends nothing when the order has no email on file', async () => {
      seedShipped({ status: OrderStatus.PROCESSING }, { status: OrderStatus.SHIPPED });
      orderRepositoryMock.findRecipient.mockResolvedValue(null);

      await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID);

      expect(mailOutboxServiceMock.enqueueOrderShipped).not.toHaveBeenCalled();
      expect(pinoLoggerMock.warn).toHaveBeenCalled();
    });

    describe("the buyer's Telegram (TASK-680)", () => {
      it('tells the chats of the account AND of the order, with the waybill and the carrier', async () => {
        seedShipped({ status: OrderStatus.PROCESSING }, {
          status: OrderStatus.SHIPPED,
          trackingNumber: '20450000000001',
          deliveryMethod: 'NOVA_POSHTA',
        } as never);

        await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID);

        expect(customerNotifierMock.enqueueOrderShipped).toHaveBeenCalledTimes(1);
        expect(customerNotifierMock.enqueueOrderShipped).toHaveBeenCalledWith(
          {
            orderId: 'order-uuid-1',
            orderNumber: 10045,
            trackingNumber: '20450000000001',
            deliveryMethod: 'NOVA_POSHTA',
          },
          { userId: USER_ID, orderId: 'order-uuid-1' },
        );
        // …and the letter as before.
        expect(mailOutboxServiceMock.enqueueOrderShipped).toHaveBeenCalledTimes(1);
      });

      it('reaches a guest order’s chat even when no e-mail is on file', async () => {
        seedShipped(
          { status: OrderStatus.PROCESSING, userId: null },
          { status: OrderStatus.SHIPPED, userId: null },
        );
        orderRepositoryMock.findRecipient.mockResolvedValue(null);

        await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID);

        expect(mailOutboxServiceMock.enqueueOrderShipped).not.toHaveBeenCalled();
        expect(customerNotifierMock.enqueueOrderShipped).toHaveBeenCalledWith(
          expect.objectContaining({ orderId: 'order-uuid-1' }),
          { userId: null, orderId: 'order-uuid-1' },
        );
      });

      it('does NOT fail the status change when the Telegram row cannot be queued', async () => {
        seedShipped({ status: OrderStatus.PROCESSING }, { status: OrderStatus.SHIPPED });
        customerNotifierMock.enqueueOrderShipped.mockRejectedValueOnce(new Error('db down'));

        await expect(
          service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID),
        ).resolves.toBeInstanceOf(OrderEntity);
        expect(pinoLoggerMock.error).toHaveBeenCalledWith(
          expect.objectContaining({ event: 'order.shipped_telegram_failed' }),
          expect.any(String),
        );
      });

      it('a failed LETTER does not stop the Telegram notice', async () => {
        seedShipped({ status: OrderStatus.PROCESSING }, { status: OrderStatus.SHIPPED });
        mailOutboxServiceMock.enqueueOrderShipped.mockRejectedValueOnce(new Error('outbox down'));

        await service.updateStatus('order-uuid-1', OrderStatus.SHIPPED, ADMIN_ID);

        expect(customerNotifierMock.enqueueOrderShipped).toHaveBeenCalledTimes(1);
      });

      it('sends nothing on a transition that is not a shipment', async () => {
        seedShipped({ status: OrderStatus.PENDING }, { status: OrderStatus.CONFIRMED });

        await service.updateStatus('order-uuid-1', OrderStatus.CONFIRMED, ADMIN_ID);

        expect(customerNotifierMock.enqueueOrderShipped).not.toHaveBeenCalled();
      });
    });
  });

  // ─── «оплату не отримано» (TASK-352 (b), decision B-11 №2) ────────────────────

  describe('notifyPaymentExpired', () => {
    const cancelled = () => OrderEntity.fromPrisma(makeOrder({ status: OrderStatus.CANCELLED }));

    it('enqueues one letter with the items and the way back to the shop', async () => {
      configValues.set('STORE_CLIENT_URL', 'https://shop.example.com/');
      orderRepositoryMock.findRecipient.mockResolvedValue({
        email: 'buyer@example.com',
        name: 'Olena',
      });
      const order = cancelled();

      await service.notifyPaymentExpired(order);

      expect(mailOutboxServiceMock.enqueueOrderPaymentExpired).toHaveBeenCalledTimes(1);
      expect(mailOutboxServiceMock.enqueueOrderPaymentExpired).toHaveBeenCalledWith({
        to: 'buyer@example.com',
        customerName: 'Olena',
        order: {
          id: order.id,
          number: order.number,
          items: order.items.map((item) => ({
            name: item.productName,
            quantity: item.quantity,
            url: `https://shop.example.com/products/${item.productSlug}`,
          })),
        },
        reorderUrl: 'https://shop.example.com/catalog',
      });
    });

    it('omits the links on a dev box without STORE_CLIENT_URL', async () => {
      orderRepositoryMock.findRecipient.mockResolvedValue({ email: 'buyer@example.com' });

      await service.notifyPaymentExpired(cancelled());

      const payload = mailOutboxServiceMock.enqueueOrderPaymentExpired.mock.calls[0][0];
      expect(payload).not.toHaveProperty('reorderUrl');
      expect(payload.order.items[0]).not.toHaveProperty('url');
    });

    it('sends nothing when the order has no email on file', async () => {
      orderRepositoryMock.findRecipient.mockResolvedValue(null);

      await service.notifyPaymentExpired(cancelled());

      expect(mailOutboxServiceMock.enqueueOrderPaymentExpired).not.toHaveBeenCalled();
    });

    it('never throws — the cancellation already stands', async () => {
      orderRepositoryMock.findRecipient.mockResolvedValue({ email: 'buyer@example.com' });
      mailOutboxServiceMock.enqueueOrderPaymentExpired.mockRejectedValue(new Error('outbox down'));

      await expect(service.notifyPaymentExpired(cancelled())).resolves.toBeUndefined();
      expect(pinoLoggerMock.error).toHaveBeenCalled();
    });
  });

  // ─── ORDER_RESERVATION_EXPIRY=release (TASK-627) ─────────────────────────────

  describe('releaseExpiredReservation', () => {
    const NOW = new Date('2026-09-24T12:00:00.000Z');

    it('hands the deadline it acted on to the repository and reports a release', async () => {
      orderRepositoryMock.releaseReservation.mockResolvedValue(true);

      await expect(service.releaseExpiredReservation('order-uuid-1', NOW)).resolves.toBe(true);

      expect(orderRepositoryMock.releaseReservation).toHaveBeenCalledWith('order-uuid-1', NOW);
      expect(pinoLoggerMock.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'order.reservation_released', orderId: 'order-uuid-1' }),
        expect.any(String),
      );
    });

    it('reports false, and logs nothing as done, when the order moved first', async () => {
      orderRepositoryMock.releaseReservation.mockResolvedValue(false);

      await expect(service.releaseExpiredReservation('order-uuid-1', NOW)).resolves.toBe(false);

      expect(pinoLoggerMock.info).not.toHaveBeenCalledWith(
        expect.objectContaining({ event: 'order.reservation_released' }),
        expect.any(String),
      );
    });

    it('never touches the order status — the order stays alive', async () => {
      orderRepositoryMock.releaseReservation.mockResolvedValue(true);

      await service.releaseExpiredReservation('order-uuid-1', NOW);

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
    });
  });

  // ─── adminUpdateDetails (TASK-335 / TASK-336) ────────────────────────────────

  describe('adminUpdateDetails', () => {
    const seed = (current: Partial<OrderWithItems>, updated: Partial<OrderWithItems> = {}) => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder(current));
      orderRepositoryMock.updateDetails.mockResolvedValue(makeOrder({ ...current, ...updated }));
      orderRepositoryMock.findRecipient.mockResolvedValue({ email: 'buyer@example.com' });
    };
    /** The version the seeded order carries (TASK-2537: every edit sends one). */
    const fresh = { expectedUpdatedAt: now, actor: staffActor };

    it('forwards only the fields the caller supplied', async () => {
      seed({ status: OrderStatus.PROCESSING });

      await service.adminUpdateDetails(
        'order-uuid-1',
        { internalNotes: 'Call before dispatch' },
        fresh,
      );

      expect(orderRepositoryMock.updateDetails).toHaveBeenCalledWith(
        'order-uuid-1',
        { internalNotes: 'Call before dispatch' },
        expect.anything(),
      );
    });

    it('exposes internalNotes on the response (this is the admin card)', async () => {
      seed({ status: OrderStatus.PROCESSING }, { internalNotes: 'Suspected fraud' });

      const result = await service.adminUpdateDetails(
        'order-uuid-1',
        { internalNotes: 'Suspected fraud' },
        fresh,
      );

      expect(result.internalNotes).toBe('Suspected fraud');
    });

    it('notifies the customer when a waybill first appears on an already-SHIPPED order', async () => {
      seed(
        { status: OrderStatus.SHIPPED, trackingNumber: null },
        { trackingNumber: '20450000000001' },
      );

      await service.adminUpdateDetails('order-uuid-1', { trackingNumber: '20450000000001' }, fresh);

      expect(mailOutboxServiceMock.enqueueOrderShipped).toHaveBeenCalledWith(
        expect.objectContaining({
          order: {
            id: 'order-uuid-1',
            number: 10045,
            trackingNumber: '20450000000001',
            deliveryMethod: null,
          },
        }),
      );
    });

    it('does NOT re-notify when an existing waybill is corrected', async () => {
      seed(
        { status: OrderStatus.SHIPPED, trackingNumber: '20450000000000' },
        { trackingNumber: '20450000000001' },
      );

      await service.adminUpdateDetails('order-uuid-1', { trackingNumber: '20450000000001' }, fresh);

      // Fixing a typo is not news.
      expect(mailOutboxServiceMock.enqueueOrderShipped).not.toHaveBeenCalled();
    });

    it('does NOT notify when the waybill is entered before the parcel ships', async () => {
      seed(
        { status: OrderStatus.PROCESSING, trackingNumber: null },
        { trackingNumber: '20450000000001' },
      );

      await service.adminUpdateDetails('order-uuid-1', { trackingNumber: '20450000000001' }, fresh);

      // The SHIPPED transition carries the number when it happens.
      expect(mailOutboxServiceMock.enqueueOrderShipped).not.toHaveBeenCalled();
    });

    it('does NOT notify when a waybill is cleared', async () => {
      seed({ status: OrderStatus.SHIPPED, trackingNumber: '20450000000001' });

      await service.adminUpdateDetails('order-uuid-1', { trackingNumber: null }, fresh);

      expect(mailOutboxServiceMock.enqueueOrderShipped).not.toHaveBeenCalled();
    });

    it('rejects a stale edit with ORDER_STALE before writing anything', async () => {
      seed({ status: OrderStatus.SHIPPED, updatedAt: new Date('2026-07-28T10:20:00.000Z') });

      await expect(
        service.adminUpdateDetails(
          'order-uuid-1',
          { trackingNumber: '1' },
          { expectedUpdatedAt: new Date('2026-07-28T10:15:30.000Z'), actor: staffActor },
        ),
      ).rejects.toMatchObject({ response: { error: 'ORDER_STALE' } });

      expect(orderRepositoryMock.updateDetails).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the order does not exist', async () => {
      orderRepositoryMock.findById.mockResolvedValue(null);

      await expect(
        service.adminUpdateDetails('missing', { trackingNumber: '1' }, fresh),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── internalNotes containment (TASK-336) ────────────────────────────────────
  // `notes` is the customer's field; `internalNotes` is the operator's. Mixing
  // them leaks internal remarks to the buyer.

  describe('internalNotes is admin-only', () => {
    const withNotes = () =>
      makeOrder({ internalNotes: 'Suspected fraud — call before dispatch', userId: USER_ID });

    it('is absent from a customer order read', async () => {
      orderRepositoryMock.findById.mockResolvedValue(withNotes());

      const result = await service.getOrder(USER_ID, 'order-uuid-1');

      expect(result.internalNotes).toBeUndefined();
    });

    it('is absent from the customer order list', async () => {
      orderRepositoryMock.findByUserId.mockResolvedValue({ orders: [withNotes()], total: 1 });

      const result = await service.getOrders(USER_ID, {});

      expect(result.items[0].internalNotes).toBeUndefined();
    });

    it('is absent from a guest order read', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ userId: null, createdAt: new Date(), internalNotes: 'Do not ship' }),
      );

      const result = await service.getGuestOrder('c'.repeat(64));

      expect(result.internalNotes).toBeUndefined();
    });

    it('IS present on the admin order read', async () => {
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(withNotes());

      const result = await service.adminGetOrder('order-uuid-1');

      expect(result.internalNotes).toBe('Suspected fraud — call before dispatch');
    });

    it('IS present on every row of the admin list', async () => {
      orderRepositoryMock.findAll.mockResolvedValue({ orders: [withNotes()], total: 1 });

      const result = await service.adminGetAllOrders({});

      expect(result.items[0].internalNotes).toBe('Suspected fraud — call before dispatch');
    });
  });

  // ─── Guest checkout (TASK-338) ───────────────────────────────────────────────
  // A guest could always FILL a cart; the barrier stood at order creation, which
  // made the storefront's "order in two minutes, no registration" promise untrue.

  describe('createOrder — guest', () => {
    const guestCart: CartWithItems = { ...cartWithItems, userId: null, token: GUEST_CART_TOKEN };

    beforeEach(() => {
      cartServiceMock.loadForCheckout.mockResolvedValue(guestCart);
      resolveCreateWithHook(makeOrder({ userId: null, guestEmail: guestContact.email }));
    });

    it('loads the cart by its cookie token, never by a user id', async () => {
      await service.createOrder(guestActor, createDto);

      expect(cartServiceMock.loadForCheckout).toHaveBeenCalledTimes(1);
      expect(cartServiceMock.loadForCheckout).toHaveBeenCalledWith({
        type: 'token',
        token: GUEST_CART_TOKEN,
      });
    });

    it('never looks up a user (there is no account to ban-check)', async () => {
      await service.createOrder(guestActor, createDto);

      expect(userRepositoryMock.findById).not.toHaveBeenCalled();
    });

    it('writes the order with a null userId and the contact snapshot', async () => {
      await service.createOrder(guestActor, createDto);

      expect(orderRepositoryMock.createFromCart).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: null,
          guest: expect.objectContaining({
            email: guestContact.email,
            phone: guestContact.phone,
            name: guestContact.name,
          }),
        }),
        expect.any(Function),
      );
    });

    it('stores only a SHA-256 of the access token, never the raw value', async () => {
      await service.createOrder(guestActor, createDto);

      const params = orderRepositoryMock.createFromCart.mock.calls[0][0] as {
        guest: { accessTokenHash: string };
      };
      // 64 hex chars — a SHA-256 digest, not something a leaked dump can use.
      expect(params.guest.accessTokenHash).toMatch(/^[a-f0-9]{64}$/);
    });

    it('mints a different token for every order', async () => {
      await service.createOrder(guestActor, createDto);
      await service.createOrder(guestActor, createDto);

      const first = orderRepositoryMock.createFromCart.mock.calls[0][0] as {
        guest: { accessTokenHash: string };
      };
      const second = orderRepositoryMock.createFromCart.mock.calls[1][0] as {
        guest: { accessTokenHash: string };
      };
      expect(first.guest.accessTokenHash).not.toBe(second.guest.accessTokenHash);
    });

    it('addresses the confirmation email from the ORDER, not from a user row', async () => {
      await service.createOrder(guestActor, createDto);

      expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledWith(
        expect.objectContaining({
          to: guestContact.email,
          customerName: guestContact.name,
        }),
        txMock,
      );
    });

    it('puts the raw token in the emailed status link — the one place it exists', async () => {
      configValues.set('STORE_CLIENT_URL', 'https://shop.example.com');

      await service.createOrder(guestActor, createDto);

      const params = mailOutboxServiceMock.enqueueOrderConfirmation.mock.calls[0][0] as unknown as {
        orderStatusUrl: string;
      };
      expect(params.orderStatusUrl).toMatch(
        /^https:\/\/shop\.example\.com\/orders\/guest\/[a-f0-9]{64}$/,
      );
    });

    it('does not double the slash when STORE_CLIENT_URL has a trailing one', async () => {
      configValues.set('STORE_CLIENT_URL', 'https://shop.example.com/');

      await service.createOrder(guestActor, createDto);

      const params = mailOutboxServiceMock.enqueueOrderConfirmation.mock.calls[0][0] as unknown as {
        orderStatusUrl: string;
      };
      expect(params.orderStatusUrl).toContain('https://shop.example.com/orders/guest/');
    });

    it('sends no status link rather than a localhost one when STORE_CLIENT_URL is unset', async () => {
      await service.createOrder(guestActor, createDto);

      const params = mailOutboxServiceMock.enqueueOrderConfirmation.mock.calls[0][0] as unknown as {
        orderStatusUrl?: string;
      };
      // A default of http://localhost:3000 is exactly the bug this project already
      // paid for once — it works in dev and points real customers at their laptop.
      expect(params.orderStatusUrl).toBeUndefined();
    });

    it('rejects a promo code with 400 DISCOUNT_ACCOUNT_REQUIRED — a code needs an account', async () => {
      const error = await service
        .createOrder(guestActor, { ...createDto, discountCode: 'SUMMER10' })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        error: 'DISCOUNT_ACCOUNT_REQUIRED',
      });
      expect(discountServiceMock.computeDiscount).not.toHaveBeenCalled();
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    // TASK-2010 (B-13 (ж)): a card payment can only be paid from an account, so
    // the server stops taking one the storefront could never pay.
    it.each([PaymentMethod.ONLINE, PaymentMethod.INSTALLMENTS])(
      'rejects %s with 400 PAYMENT_ACCOUNT_REQUIRED',
      async (paymentMethod) => {
        const error = await service
          .createOrder(guestActor, { ...createDto, paymentMethod })
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getResponse()).toMatchObject({
          error: 'PAYMENT_ACCOUNT_REQUIRED',
        });
        expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
      },
    );

    it('still takes a cash-on-delivery guest order on an address that HAS an account', async () => {
      // Without the checkbox nothing is created, so a taken address is no
      // obstacle — exactly as before TASK-2010.
      await service.createOrder(guestActor, createDto);

      expect(checkoutAccountsMock.assertNoAccount).not.toHaveBeenCalled();
      expect(orderRepositoryMock.createFromCart).toHaveBeenCalled();
    });

    it('404s when the guest cart cookie points at nothing', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue(null);

      await expect(service.createOrder(guestActor, createDto)).rejects.toThrow(NotFoundException);
    });

    it('applies the same stock and availability gates as an account order', async () => {
      cartServiceMock.loadForCheckout.mockResolvedValue({
        ...guestCart,
        items: cartWithLowStock.items,
      });

      await expect(service.createOrder(guestActor, createDto)).rejects.toThrow(
        OrderLinesRefusedException,
      );
    });

    it('mints no token at all for an account order', async () => {
      userRepositoryMock.findById.mockResolvedValue(recipient);
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      resolveCreateWithHook();

      await service.createOrder(userActor, createDto);

      const params = orderRepositoryMock.createFromCart.mock.calls[0][0] as { guest?: unknown };
      expect(params.guest).toBeUndefined();
    });

    // TASK-679 (owner decision 2026-10-07): the guest's proof of ownership for
    // the Telegram offer on the success page — the letter's token, handed back
    // by the very request that minted it.
    it('placeOrder hands the guest the raw token whose hash it stored (and the letter carries)', async () => {
      configValues.set('STORE_CLIENT_URL', 'https://shop.example.com');

      const { order, guestAccessToken } = await service.placeOrder(guestActor, createDto);

      expect(order).toBeInstanceOf(OrderEntity);
      expect(guestAccessToken).toMatch(/^[a-f0-9]{64}$/);
      const params = orderRepositoryMock.createFromCart.mock.calls[0][0] as {
        guest: { accessTokenHash: string };
      };
      expect(params.guest.accessTokenHash).toBe(
        createHash('sha256').update(guestAccessToken!).digest('hex'),
      );
      const mail = mailOutboxServiceMock.enqueueOrderConfirmation.mock.calls[0][0] as unknown as {
        orderStatusUrl: string;
      };
      expect(mail.orderStatusUrl).toBe(`https://shop.example.com/orders/guest/${guestAccessToken}`);
    });

    it('placeOrder gives an account order no token', async () => {
      userRepositoryMock.findById.mockResolvedValue(recipient);
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      resolveCreateWithHook();

      await expect(service.placeOrder(userActor, createDto)).resolves.toEqual(
        expect.objectContaining({ guestAccessToken: null }),
      );
    });
  });

  // ─── Checkout sign-up (TASK-2010, B-12 тема 2) ───────────────────────────────
  // «Створити акаунт на цю пошту»: the account is created password-less inside
  // the order's own transaction, owns the order outright, and is signed in.

  describe('createOrder — checkout sign-up (TASK-2010)', () => {
    const NEW_USER_ID = 'user-new-1';
    const signupActor: OrderActor = { ...guestActor, createAccount: true };
    const guestCart: CartWithItems = { ...cartWithItems, userId: null, token: GUEST_CART_TOKEN };
    const session = { userId: NEW_USER_ID, accessToken: 'access', refreshToken: 'refresh' };
    const createdOrder = makeOrder({ userId: NEW_USER_ID });

    beforeEach(() => {
      cartServiceMock.loadForCheckout.mockResolvedValue(guestCart);
      resolveCreateWithHook(createdOrder);
      checkoutAccountsMock.assertNoAccount.mockResolvedValue(undefined);
      checkoutAccountsMock.createPasswordless.mockResolvedValue(NEW_USER_ID);
      checkoutAccountsMock.startSession.mockResolvedValue(session);
    });

    it('refuses an address that already has an account with 409 ACCOUNT_EXISTS — nothing written', async () => {
      checkoutAccountsMock.assertNoAccount.mockRejectedValue(accountExistsError());

      const error = await service.placeOrder(signupActor, createDto).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ error: 'ACCOUNT_EXISTS' });
      expect(checkoutAccountsMock.assertNoAccount).toHaveBeenCalledWith(guestContact.email);
      expect(orderRepositoryMock.createFromCart).not.toHaveBeenCalled();
    });

    it('writes the order with NO guest block and an account closure run inside the transaction', async () => {
      await service.placeOrder(signupActor, createDto);

      const [params] = orderRepositoryMock.createFromCart.mock.calls[0] as [
        {
          userId: string | null;
          guest?: unknown;
          account: { create: (tx: unknown) => Promise<string> };
        },
      ];
      // The order belongs to the account outright: no guest token, no guest
      // columns — the account and its letters are the buyer's way back.
      expect(params.userId).toBeNull();
      expect(params.guest).toBeUndefined();

      await expect(params.account.create(txMock)).resolves.toBe(NEW_USER_ID);
      expect(checkoutAccountsMock.createPasswordless).toHaveBeenCalledWith(
        { email: guestContact.email, name: guestContact.name, phone: guestContact.phone },
        txMock,
      );
    });

    it('queues the «Задайте пароль» link in the same transaction as the order', async () => {
      await service.placeOrder(signupActor, createDto);

      expect(checkoutAccountsMock.issueSetupLink).toHaveBeenCalledWith(
        { id: NEW_USER_ID, email: guestContact.email },
        txMock,
      );
    });

    it('signs the buyer in after the commit and hands back no guest token', async () => {
      const result = await service.placeOrder(signupActor, createDto);

      expect(checkoutAccountsMock.startSession).toHaveBeenCalledWith(NEW_USER_ID);
      expect(result).toEqual(expect.objectContaining({ guestAccessToken: null, session }));
      const created = orderRepositoryMock.createFromCart.mock.invocationCallOrder[0];
      const signedIn = checkoutAccountsMock.startSession.mock.invocationCallOrder[0];
      expect(created).toBeLessThan(signedIn);
    });

    // Review of S5-API: the order and the account are COMMITTED by the time the
    // session is minted. A failure there must not turn a placed order into a
    // 500 the buyer would retry into a second order — log it, answer without a
    // session; the «Задайте пароль» letter is the way in.
    it('answers without a session, not with an error, when signing in fails after the commit', async () => {
      checkoutAccountsMock.startSession.mockRejectedValue(new Error('refresh insert failed'));

      const result = await service.placeOrder(signupActor, createDto);

      expect(result.session).toBeNull();
      expect(result.order.id).toBe(createdOrder.id);
      expect(pinoLoggerMock.error).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'order.signup_session_failed', userId: NEW_USER_ID }),
        expect.any(String),
      );
    });

    it('sends the confirmation to the typed address, with no guest status link', async () => {
      configValues.set('STORE_CLIENT_URL', 'https://shop.example.com');

      await service.placeOrder(signupActor, createDto);

      const mail = mailOutboxServiceMock.enqueueOrderConfirmation.mock.calls[0][0] as unknown as {
        to: string;
        orderStatusUrl?: string;
      };
      expect(mail.to).toBe(guestContact.email);
      expect(mail.orderStatusUrl).toBeUndefined();
    });

    it('takes a card payment — the account will pay for it', async () => {
      await service.placeOrder(signupActor, {
        ...createDto,
        shippingAddress: { ...address, npCityRef: 'city-ref-1' },
        deliveryMethod: DeliveryMethod.NOVA_POSHTA,
        paymentMethod: PaymentMethod.ONLINE,
      });

      expect(orderRepositoryMock.createFromCart).toHaveBeenCalledWith(
        expect.objectContaining({ paymentMethod: PaymentMethod.ONLINE }),
        expect.any(Function),
      );
    });

    it('applies a promo code: validated by the order phone, redeemed for the NEW account', async () => {
      discountServiceMock.computeDiscount.mockResolvedValue({
        discount: { id: 'd1', code: 'SUMMER10', type: 'PERCENT' },
        amount: '3.00',
      });

      await service.placeOrder(signupActor, { ...createDto, discountCode: 'SUMMER10' });

      // No account row yet when the code is checked — only the phone can say
      // "this person already used it".
      expect(discountServiceMock.computeDiscount).toHaveBeenCalledWith(
        'SUMMER10',
        '69.97',
        null,
        '380501234567',
      );
      const [params] = orderRepositoryMock.createFromCart.mock.calls[0] as [
        { discount: { redeem: (id: string, tx: unknown, owner: string | null) => Promise<void> } },
      ];
      await params.discount.redeem('order-1', txMock, NEW_USER_ID);
      expect(discountServiceMock.redeem).toHaveBeenCalledWith(
        'd1',
        NEW_USER_ID,
        'order-1',
        txMock,
        '380501234567',
      );
    });

    it('ignores the box for a signed-in shopper — the actor decides, not the body', async () => {
      userRepositoryMock.findById.mockResolvedValue(recipient);
      cartServiceMock.loadForCheckout.mockResolvedValue(cartWithItems);
      resolveCreateWithHook();

      const result = await service.placeOrder(userActor, createDto);

      expect(checkoutAccountsMock.assertNoAccount).not.toHaveBeenCalled();
      expect(result.session).toBeNull();
    });
  });

  // ─── One-click account from the guest success page (TASK-2010 (д)) ──────────

  describe('createAccountFromGuestOrder', () => {
    const RAW = 'c'.repeat(64);
    const NEW_USER_ID = 'user-new-2';
    const session = { userId: NEW_USER_ID, accessToken: 'access', refreshToken: 'refresh' };
    const guestOrder = makeOrder({
      userId: null,
      guestEmail: 'guest@example.com',
      guestName: 'Гість Гостьович',
      guestPhone: '380671112233',
      createdAt: new Date(),
    });

    beforeEach(() => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(guestOrder);
      checkoutAccountsMock.assertNoAccount.mockResolvedValue(undefined);
      checkoutAccountsMock.createPasswordless.mockResolvedValue(NEW_USER_ID);
      checkoutAccountsMock.startSession.mockResolvedValue(session);
      orderRepositoryMock.assignGuestOrderToNewAccount.mockImplementation(
        async (
          _orderId: string,
          account: { create: (tx: unknown) => Promise<string> },
          afterAssign: (tx: unknown, userId: string) => Promise<void>,
        ) => {
          const userId = await account.create(txMock);
          await afterAssign(txMock, userId);
          return userId;
        },
      );
    });

    it('creates the account on the order e-mail, attaches THIS order and signs in', async () => {
      await expect(service.createAccountFromGuestOrder(RAW)).resolves.toEqual({ session });

      expect(orderRepositoryMock.findByAccessTokenHash).toHaveBeenCalledWith(
        createHash('sha256').update(RAW).digest('hex'),
      );
      expect(orderRepositoryMock.assignGuestOrderToNewAccount).toHaveBeenCalledWith(
        guestOrder.id,
        expect.objectContaining({ create: expect.any(Function) }),
        expect.any(Function),
      );
      expect(checkoutAccountsMock.createPasswordless).toHaveBeenCalledWith(
        { email: 'guest@example.com', name: 'Гість Гостьович', phone: '380671112233' },
        txMock,
      );
      expect(checkoutAccountsMock.issueSetupLink).toHaveBeenCalledWith(
        { id: NEW_USER_ID, email: 'guest@example.com' },
        txMock,
      );
      expect(checkoutAccountsMock.startSession).toHaveBeenCalledWith(NEW_USER_ID);
    });

    it('answers with no session, not an error, when signing in fails after the commit', async () => {
      checkoutAccountsMock.startSession.mockRejectedValue(new Error('refresh insert failed'));

      await expect(service.createAccountFromGuestOrder(RAW)).resolves.toEqual({ session: null });
      expect(pinoLoggerMock.error).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'order.signup_session_failed', userId: NEW_USER_ID }),
        expect.any(String),
      );
    });

    it('answers 409 ACCOUNT_EXISTS when the order e-mail already has an account', async () => {
      checkoutAccountsMock.assertNoAccount.mockRejectedValue(accountExistsError());

      await expect(service.createAccountFromGuestOrder(RAW)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(orderRepositoryMock.assignGuestOrderToNewAccount).not.toHaveBeenCalled();
    });

    it('answers the guest-link 404 for an unknown token', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(null);

      await expect(service.createAccountFromGuestOrder(RAW)).rejects.toThrow(NotFoundException);
      expect(checkoutAccountsMock.assertNoAccount).not.toHaveBeenCalled();
    });

    it('answers the same 404 for an order that already belongs to an account', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue({
        ...guestOrder,
        userId: 'someone',
      });

      await expect(service.createAccountFromGuestOrder(RAW)).rejects.toThrow(NotFoundException);
      expect(orderRepositoryMock.assignGuestOrderToNewAccount).not.toHaveBeenCalled();
    });

    it('refuses (400) an operator phone order that has no e-mail to sign up on', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue({
        ...guestOrder,
        guestEmail: null,
      });

      await expect(service.createAccountFromGuestOrder(RAW)).rejects.toThrow(BadRequestException);
      expect(orderRepositoryMock.assignGuestOrderToNewAccount).not.toHaveBeenCalled();
    });
  });

  // ─── resolveGuestOnlyOrderId (TASK-679) ─────────────────────────────────────
  describe('resolveGuestOnlyOrderId', () => {
    const RAW_TOKEN = 'b'.repeat(64);

    it('the id of a guest order whose token is valid', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ id: 'guest-order-1', userId: null, createdAt: new Date() }),
      );

      await expect(service.resolveGuestOnlyOrderId(RAW_TOKEN)).resolves.toBe('guest-order-1');
      expect(orderRepositoryMock.findByAccessTokenHash).toHaveBeenCalledWith(
        createHash('sha256').update(RAW_TOKEN).digest('hex'),
      );
    });

    it('404s for an order that belongs to an account — the profile manages that one', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ userId: USER_ID, createdAt: new Date() }),
      );

      await expect(service.resolveGuestOnlyOrderId(RAW_TOKEN)).rejects.toThrow(NotFoundException);
    });

    it('404s for an unknown or expired token, exactly like the guest read', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValueOnce(null);
      await expect(service.resolveGuestOnlyOrderId(RAW_TOKEN)).rejects.toThrow(NotFoundException);

      orderRepositoryMock.findByAccessTokenHash.mockResolvedValueOnce(
        makeOrder({ userId: null, createdAt: new Date(Date.now() - 61 * 24 * 60 * 60 * 1000) }),
      );
      await expect(service.resolveGuestOnlyOrderId(RAW_TOKEN)).rejects.toThrow(NotFoundException);
    });
  });

  // ─── resolveGuestOrderId (TASK-1965) ────────────────────────────────────────
  // The guest-returns door. Unlike the Telegram routes it does NOT refuse an
  // order that belongs to an account: an operator's phone order for a signed-up
  // customer also carries a token, and that buyer files a return from the link
  // they were sent.
  describe('resolveGuestOrderId', () => {
    const RAW_TOKEN = 'd'.repeat(64);
    const hashOf = (raw: string) => createHash('sha256').update(raw).digest('hex');

    it('the id of the order behind a valid token, looked up by its hash', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ id: 'guest-order-1', userId: null, createdAt: new Date() }),
      );

      await expect(service.resolveGuestOrderId(RAW_TOKEN)).resolves.toBe('guest-order-1');
      expect(orderRepositoryMock.findByAccessTokenHash).toHaveBeenCalledWith(hashOf(RAW_TOKEN));
    });

    it('also resolves an order that belongs to an account (a phone order with a link)', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ id: 'phone-order-1', userId: USER_ID, createdAt: new Date() }),
      );

      await expect(service.resolveGuestOrderId(RAW_TOKEN)).resolves.toBe('phone-order-1');
    });

    it('counts the window from the re-issue, falling back to the order date', async () => {
      configValues.set('GUEST_ORDER_TOKEN_TTL_DAYS', 30);
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({
          id: 'reissued-1',
          userId: null,
          createdAt: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
          accessTokenIssuedAt: new Date(),
        }),
      );

      await expect(service.resolveGuestOrderId(RAW_TOKEN)).resolves.toBe('reissued-1');
    });

    it('answers unknown and expired with the very same 404 as the guest read', async () => {
      configValues.set('GUEST_ORDER_TOKEN_TTL_DAYS', 1);
      const responseOf = (err: unknown) => (err as NotFoundException).getResponse();

      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(null);
      const unknown = await service.resolveGuestOrderId(RAW_TOKEN).catch(responseOf);

      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ userId: null, createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) }),
      );
      const expired = await service.resolveGuestOrderId(RAW_TOKEN).catch(responseOf);
      const guestRead = await service.getGuestOrder(RAW_TOKEN).catch(responseOf);

      expect(unknown).toEqual(
        expect.objectContaining({ statusCode: 404, message: 'Order not found' }),
      );
      expect(expired).toEqual(unknown);
      expect(guestRead).toEqual(unknown);
    });
  });

  // ─── getGuestOrder (TASK-338) ────────────────────────────────────────────────
  // Edge case E-17: without this a guest goes blind the moment the cart cookie is
  // gone or they open the confirmation email on another device.

  describe('getGuestOrder', () => {
    const RAW_TOKEN = 'a'.repeat(64);
    // SHA-256 of the raw token above — the value the repository is queried with.
    const hashOf = (raw: string) => createHash('sha256').update(raw).digest('hex');

    it('hashes the token before looking it up (the raw value never hits the DB)', async () => {
      // `createdAt` must be relative to real time, like every sibling test here.
      // The default from `makeOrder` is a fixed calendar date, and the service
      // 404s once it is older than the TTL — so leaving it made this a time bomb
      // that passed in CI until the date drifted 60 days past, then failed for a
      // reason that has nothing to do with token hashing.
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ userId: null, createdAt: new Date() }),
      );

      await service.getGuestOrder(RAW_TOKEN);

      expect(orderRepositoryMock.findByAccessTokenHash).toHaveBeenCalledWith(hashOf(RAW_TOKEN));
      expect(orderRepositoryMock.findByAccessTokenHash).not.toHaveBeenCalledWith(RAW_TOKEN);
    });

    it('returns the order for a valid, unexpired token', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ userId: null, createdAt: new Date() }),
      );

      const result = await service.getGuestOrder(RAW_TOKEN);

      expect(result).toBeInstanceOf(OrderEntity);
    });

    it('404s on an unknown token', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(null);

      await expect(service.getGuestOrder(RAW_TOKEN)).rejects.toThrow(NotFoundException);
    });

    it('404s once the link is older than the configured window', async () => {
      configValues.set('GUEST_ORDER_TOKEN_TTL_DAYS', 30);
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ userId: null, createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) }),
      );

      await expect(service.getGuestOrder(RAW_TOKEN)).rejects.toThrow(NotFoundException);
    });

    it('still serves an order inside the configured window', async () => {
      configValues.set('GUEST_ORDER_TOKEN_TTL_DAYS', 30);
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ userId: null, createdAt: new Date(Date.now() - 29 * 24 * 60 * 60 * 1000) }),
      );

      await expect(service.getGuestOrder(RAW_TOKEN)).resolves.toBeInstanceOf(OrderEntity);
    });

    it('defaults to 60 days when the TTL is not configured', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ userId: null, createdAt: new Date(Date.now() - 61 * 24 * 60 * 60 * 1000) }),
      );

      await expect(service.getGuestOrder(RAW_TOKEN)).rejects.toThrow(NotFoundException);
    });

    // ── TASK-484: the clock starts when the LINK was issued ───────────────────
    // An operator can now re-issue a link at any point in an order's life. If the
    // window were still measured from `createdAt`, a link issued into a Viber
    // chat two months after the order would be dead before it was pasted — and
    // it would 404 identically to a stolen one, so nothing would ever report it.

    it('counts the window from the re-issue, not from the order date', async () => {
      configValues.set('GUEST_ORDER_TOKEN_TTL_DAYS', 30);
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({
          userId: null,
          createdAt: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
          accessTokenIssuedAt: new Date(),
        }),
      );

      await expect(service.getGuestOrder(RAW_TOKEN)).resolves.toBeInstanceOf(OrderEntity);
    });

    it('expires a link whose re-issue is itself older than the window', async () => {
      configValues.set('GUEST_ORDER_TOKEN_TTL_DAYS', 30);
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({
          // A recent order whose link was minted long ago is not a thing an
          // operator can produce — but a fresh `createdAt` must not resurrect a
          // stale token if one ever is, so the rule is read off one column only.
          userId: null,
          createdAt: new Date(),
          accessTokenIssuedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
        }),
      );

      await expect(service.getGuestOrder(RAW_TOKEN)).rejects.toThrow(NotFoundException);
    });

    it('falls back to the order date for orders minted before the column existed', async () => {
      configValues.set('GUEST_ORDER_TOKEN_TTL_DAYS', 30);
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({
          userId: null,
          createdAt: new Date(Date.now() - 29 * 24 * 60 * 60 * 1000),
          accessTokenIssuedAt: null,
        }),
      );

      // The migration added the column without a backfill, so every pre-484
      // guest order carries null here. Treating null as "expired" would have
      // broken every link already in a customer's inbox.
      await expect(service.getGuestOrder(RAW_TOKEN)).resolves.toBeInstanceOf(OrderEntity);
    });

    it('answers expired and unknown identically (no oracle for token guessing)', async () => {
      configValues.set('GUEST_ORDER_TOKEN_TTL_DAYS', 1);
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        makeOrder({ userId: null, createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) }),
      );
      const expired = await service.getGuestOrder(RAW_TOKEN).catch((err: Error) => err.message);

      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(null);
      const unknown = await service.getGuestOrder(RAW_TOKEN).catch((err: Error) => err.message);

      expect(expired).toBe(unknown);
    });
  });

  // ─── lookupOrders (TASK-483) ─────────────────────────────────────────────────
  // The public "number + phone" form. Two properties are load-bearing and are
  // asserted here rather than left to the e2e: EVERY failure is the same 404,
  // and the phone is normalised the way the columns were (TASK-466).

  describe('lookupOrders', () => {
    const ORDER_ID = '94f5f971-1111-2222-3333-444455556666';

    const makeRow = (overrides: Partial<PublicOrderRow> = {}): PublicOrderRow => ({
      id: ORDER_ID,
      number: 10045,
      createdAt: now,
      status: OrderStatus.SHIPPED,
      paymentStatus: PaymentStatus.PENDING,
      paymentMethod: null,
      subtotal: '69.97',
      discount: '0.00',
      shippingCost: '70.00',
      addonsTotal: null,
      total: '139.97',
      trackingNumber: '20450000000001',
      shippingAddress: {
        firstName: 'Олена',
        lastName: 'Шевченко',
        address1: 'вул. Хрещатик, 1, кв. 12',
        city: 'Київ',
        phone: '+380671112233',
        npWarehouseName: 'Відділення №12',
      },
      items: [
        {
          quantity: 2,
          price: '29.99',
          product: { name: 'Чохол MagSafe' },
          addons: [{ name: 'Страхування', price: '99.00' }],
        },
      ],
      ...overrides,
    });

    it('queries by the exact 8-character prefix, lowercased, with the "#" stripped', async () => {
      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([makeRow()]);

      await service.lookupOrders({ number: '# 94F5 F971 ', phone: '+380671112233' });

      expect(orderLookupRepositoryMock.findByNumberAndPhone).toHaveBeenCalledWith(
        { idPrefix: '94f5f971' },
        '380671112233',
      );
    });

    // TASK-2051: the human number, typed the way it is printed.
    it('queries by the human number, with the "#" and spaces stripped', async () => {
      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([makeRow()]);

      await service.lookupOrders({ number: '# 10 045 ', phone: '+380671112233' });

      expect(orderLookupRepositoryMock.findByNumberAndPhone).toHaveBeenCalledWith(
        { number: 10045 },
        '380671112233',
      );
    });

    it('queries by both readings when 8 digits could be either number', async () => {
      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([makeRow()]);

      await service.lookupOrders({ number: '12345678', phone: '+380671112233' });

      expect(orderLookupRepositoryMock.findByNumberAndPhone).toHaveBeenCalledWith(
        { number: 12345678, idPrefix: '12345678' },
        '380671112233',
      );
    });

    it.each(['1234', '1234567890', '010045'])(
      '404s on %p WITHOUT querying anything — the same answer as an unknown number',
      async (number) => {
        const malformed = await service
          .lookupOrders({ number, phone: '+380671112233' })
          .catch((err: Error) => err);

        orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([]);
        const unknown = await service
          .lookupOrders({ number: '99999', phone: '+380671112233' })
          .catch((err: Error) => err);

        expect(malformed).toBeInstanceOf(NotFoundException);
        expect((malformed as Error).message).toBe((unknown as Error).message);
        expect(orderLookupRepositoryMock.findByNumberAndPhone).toHaveBeenCalledTimes(1);
      },
    );

    it('normalises the phone the way the columns were normalised (TASK-466)', async () => {
      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([makeRow()]);

      // A customer dictates their number without the country code. `phoneDigits`
      // would leave this as `0671112233` and match nothing at all — the exact
      // defect TASK-466 fixed in the columns.
      await service.lookupOrders({ number: '94f5f971', phone: '067 111 22 33' });

      expect(orderLookupRepositoryMock.findByNumberAndPhone).toHaveBeenCalledWith(
        { idPrefix: '94f5f971' },
        '380671112233',
      );
    });

    it('404s on a number shorter than 8 characters WITHOUT querying anything', async () => {
      // The whole point: a 3-character prefix would match strangers' orders.
      await expect(service.lookupOrders({ number: '94f', phone: '+380671112233' })).rejects.toThrow(
        NotFoundException,
      );

      expect(orderLookupRepositoryMock.findByNumberAndPhone).not.toHaveBeenCalled();
    });

    it('404s on a number that is the right length but not hex', async () => {
      await expect(
        service.lookupOrders({ number: 'ZZZZZZZZ', phone: '+380671112233' }),
      ).rejects.toThrow(NotFoundException);

      expect(orderLookupRepositoryMock.findByNumberAndPhone).not.toHaveBeenCalled();
    });

    it('answers malformed, unknown and wrong-phone with the IDENTICAL message', async () => {
      const malformed = await service
        .lookupOrders({ number: '94f', phone: '+380671112233' })
        .catch((err: Error) => err.message);

      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([]);
      const unknown = await service
        .lookupOrders({ number: '00000000', phone: '+380671112233' })
        .catch((err: Error) => err.message);
      const wrongPhone = await service
        .lookupOrders({ number: '94f5f971', phone: '+380670000000' })
        .catch((err: Error) => err.message);

      expect(malformed).toBe(unknown);
      expect(unknown).toBe(wrongPhone);
    });

    it('returns a LIST — an 8-character prefix can collide, and a collision is one person', async () => {
      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([
        makeRow(),
        makeRow({ id: '94f5f971-9999-8888-7777-666655554444' }),
      ]);

      const result = await service.lookupOrders({ number: '94f5f971', phone: '+380671112233' });

      expect(result).toHaveLength(2);
      expect(result[0]).toBeInstanceOf(PublicOrderEntity);
    });

    it('shows the number, the statuses, the lines, the money, the branch and the ТТН', async () => {
      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([makeRow()]);

      const [order] = await service.lookupOrders({
        number: '94f5f971',
        phone: '+380671112233',
      });

      expect(order.number).toBe('10045');
      expect(order.status).toBe(OrderStatus.SHIPPED);
      expect(order.paymentStatus).toBe(PaymentStatus.PENDING);
      expect(order.items).toEqual([
        {
          productName: 'Чохол MagSafe',
          quantity: 2,
          price: '29.99',
          lineTotal: '59.98',
          addons: ['Страхування'],
        },
      ]);
      expect(order.total).toBe('139.97');
      // TASK-1023/1030: the block also names the pickup point and the pending flag.
      expect(order.delivery).toEqual({
        city: 'Київ',
        warehouse: 'Відділення №12',
        pickupPointName: null,
        pickupPointAddress: null,
        shippingCostPending: false,
        npShippingEstimate: null,
      });
      expect(order.trackingNumber).toBe('20450000000001');
    });

    it('never carries the street, the phone, the email, the notes or the raw id', async () => {
      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([makeRow()]);

      const [order] = await service.lookupOrders({
        number: '94f5f971',
        phone: '+380671112233',
      });

      // Serialised, because that is what actually leaves the process — a field
      // present on the instance but stripped by a decorator would still be a bug
      // here, and a field absent from the class cannot be either.
      const wire = JSON.stringify(order);
      expect(wire).not.toContain('Хрещатик');
      expect(wire).not.toContain('380671112233');
      expect(wire).not.toContain(ORDER_ID);
      expect(order).not.toHaveProperty('id');
      expect(order).not.toHaveProperty('guest');
      expect(order).not.toHaveProperty('notes');
      expect(order).not.toHaveProperty('internalNotes');
      expect(order.delivery).not.toHaveProperty('address1');
    });

    it('shows the city but no branch for a courier delivery (and still no street)', async () => {
      orderLookupRepositoryMock.findByNumberAndPhone.mockResolvedValue([
        makeRow({
          shippingAddress: {
            firstName: 'Олена',
            lastName: 'Шевченко',
            address1: 'вул. Хрещатик, 1, кв. 12',
            city: 'Київ',
          },
        }),
      ]);

      const [order] = await service.lookupOrders({
        number: '94f5f971',
        phone: '+380671112233',
      });

      expect(order.delivery).toEqual({
        city: 'Київ',
        warehouse: null,
        pickupPointName: null,
        pickupPointAddress: null,
        shippingCostPending: false,
        npShippingEstimate: null,
      });
      expect(JSON.stringify(order)).not.toContain('Хрещатик');
    });
  });

  // ─── claimGuestOrders (TASK-338) ─────────────────────────────────────────────

  describe('claimGuestOrders', () => {
    it('claims by normalised email so a mixed-case registration still matches', async () => {
      orderRepositoryMock.claimGuestOrders.mockResolvedValue(2);

      const claimed = await service.claimGuestOrders(USER_ID, '  Guest@Example.COM ');

      expect(orderRepositoryMock.claimGuestOrders).toHaveBeenCalledWith(
        USER_ID,
        'guest@example.com',
      );
      expect(claimed).toBe(2);
    });

    it('is a harmless no-op for an email with no guest orders behind it', async () => {
      orderRepositoryMock.claimGuestOrders.mockResolvedValue(0);

      await expect(service.claimGuestOrders(USER_ID, 'nobody@example.com')).resolves.toBe(0);
    });
  });

  // ─── applyPaymentEvent (TASK-330) ────────────────────────────────────────────
  // The ONE door through which the payment module moves an order. Everything the
  // provider says is translated by the adapter before it gets here; what is
  // decided here is what that translation MEANS for this particular order.

  describe('applyPaymentEvent', () => {
    const PAYMENT_ID = 'payment-uuid-1';

    const makePayment = (
      order: Partial<PaymentWithOrderRow['order']> = {},
      payment: Partial<PaymentWithOrderRow> = {},
    ): PaymentWithOrderRow => ({
      id: PAYMENT_ID,
      orderId: 'order-uuid-1',
      provider: 'liqpay',
      providerPaymentId: null,
      amount: { toString: () => '69.97' },
      currency: 'UAH',
      status: PaymentAttemptStatus.PENDING,
      ...payment,
      order: {
        id: 'order-uuid-1',
        status: OrderStatus.PENDING,
        paymentStatus: PaymentStatus.PENDING,
        paidAt: null,
        reservationExpiresAt: new Date('2026-07-28T10:45:00.000Z'),
        restockedAt: null,
        // TASK-678: a provider event is an online order's normal life.
        paymentMethod: PaymentMethod.ONLINE,
        userId: USER_ID,
        ...order,
      },
    });

    const makeEvent = (overrides: Partial<PaymentEventInput> = {}): PaymentEventInput => ({
      paymentId: PAYMENT_ID,
      providerStatus: 'success',
      providerPaymentId: 'liqpay-9001',
      outcome: PaymentOutcome.SUCCEEDED,
      amount: '69.97',
      currency: 'UAH',
      payload: { status: 'success' },
      ...overrides,
    });

    const seed = (payment: PaymentWithOrderRow) => {
      orderRepositoryMock.findPaymentWithOrder.mockResolvedValue(payment);
      orderRepositoryMock.applyPaymentOutcome.mockResolvedValue(makeOrder());
    };

    /** The plan handed to the repository by the last accepted call. */
    const lastPlan = () =>
      orderRepositoryMock.applyPaymentOutcome.mock.calls[0][0] as PaymentApplyPlan;

    it('throws NotFoundException when the payment does not exist', async () => {
      orderRepositoryMock.findPaymentWithOrder.mockResolvedValue(null);

      await expect(service.applyPaymentEvent(makeEvent())).rejects.toThrow(NotFoundException);
      expect(orderRepositoryMock.applyPaymentOutcome).not.toHaveBeenCalled();
    });

    // ── TASK-627: a success on an order whose hold was released ───────────────
    // ORDER_RESERVATION_EXPIRY=release leaves a live order with `restockedAt` set.
    // The plan names which of the two states it was decided against: the
    // repository joins it to the conditional write (a release committed in
    // between must not be paid over as if the stock were still held) and, for
    // `released`, re-reserves the lines in the same transaction.
    describe('stock hold on a success (TASK-627)', () => {
      it('plans a re-reserve when the order’s hold was released', async () => {
        seed(makePayment({ restockedAt: new Date('2026-09-24T11:00:00.000Z') }));

        await service.applyPaymentEvent(makeEvent());

        expect(lastPlan().stockHold).toBe('released');
        // The money and the confirmation land exactly as for a held order.
        expect(lastPlan().receipt).toEqual({ amountKop: 6_997, occurredAt: expect.any(Date) });
        expect(lastPlan().statusChange).toEqual({
          from: OrderStatus.PENDING,
          to: OrderStatus.CONFIRMED,
        });
      });

      it('pins the hold as held when nothing was released', async () => {
        seed(makePayment());

        await service.applyPaymentEvent(makeEvent());

        expect(lastPlan().stockHold).toBe('held');
      });

      it('leaves the hold out for a success on a CANCELLED order (TASK-619 owns that)', async () => {
        seed(
          makePayment({
            status: OrderStatus.CANCELLED,
            restockedAt: new Date('2026-09-24T11:00:00.000Z'),
          }),
        );

        await service.applyPaymentEvent(makeEvent());

        expect(lastPlan().stockHold).toBeUndefined();
      });
    });

    // The read is unlocked; the repository writes only if these still hold, so a
    // TTL cancel committed in between is not overwritten (TASK-619 under a race).
    it('hands the repository the statuses the plan was decided against', async () => {
      seed(makePayment({ status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING }));

      await service.applyPaymentEvent(makeEvent());

      expect(lastPlan().expected).toEqual({
        status: OrderStatus.PENDING,
        paymentStatus: PaymentStatus.PENDING,
      });
    });

    // ── Rule 2: verify the money before believing it ──────────────────────────

    describe('amount verification', () => {
      it('rejects an event that reports a different amount than was charged', async () => {
        seed(makePayment());

        await expect(service.applyPaymentEvent(makeEvent({ amount: '1.00' }))).rejects.toThrow(
          BadRequestException,
        );
        // Rejected, NOT quietly ignored: a tampered amount is an attack, and
        // `applied: false` would file it next to "still processing".
        expect(orderRepositoryMock.applyPaymentOutcome).not.toHaveBeenCalled();
      });

      it('rejects an event that reports a different currency', async () => {
        seed(makePayment());

        await expect(service.applyPaymentEvent(makeEvent({ currency: 'USD' }))).rejects.toThrow(
          BadRequestException,
        );
      });

      it('accepts the same money written differently ("69.970" vs "69.97")', async () => {
        seed(makePayment());

        const result = await service.applyPaymentEvent(makeEvent({ amount: '69.970' }));

        expect(result.applied).toBe(true);
      });

      it('accepts a lower-case currency code', async () => {
        seed(makePayment());

        const result = await service.applyPaymentEvent(makeEvent({ currency: 'uah' }));

        expect(result.applied).toBe(true);
      });
    });

    // ── SUCCEEDED ─────────────────────────────────────────────────────────────

    describe('SUCCEEDED', () => {
      it('records the money as a receipt, stamps paidAt and lifts the reservation deadline', async () => {
        seed(makePayment());

        const result = await service.applyPaymentEvent(makeEvent());

        expect(result).toEqual({ applied: true, orderId: 'order-uuid-1' });
        const plan = lastPlan();
        expect(plan.attemptStatus).toBe(PaymentAttemptStatus.SUCCEEDED);
        // R2 A2 (TASK-2047): the payment's own amount in kopecks goes to the
        // ledger; the payment STATUS is derived from it, never hand-built here.
        expect(plan.receipt).toEqual({ amountKop: 6_997, occurredAt: expect.any(Date) });
        expect(plan).not.toHaveProperty('paymentStatusChange');
        expect(plan.paidAt).toBeInstanceOf(Date);
        // A paid order's reservation is no longer provisional — leaving the
        // deadline set would let the auto-cancel worker cancel a paid order.
        expect(plan.clearReservation).toBe(true);
      });

      it('advances a still-PENDING order to CONFIRMED', async () => {
        seed(makePayment());

        await service.applyPaymentEvent(makeEvent());

        expect(lastPlan().statusChange).toEqual({
          from: OrderStatus.PENDING,
          to: OrderStatus.CONFIRMED,
        });
      });

      it('records the provider payment id it learned from the callback', async () => {
        seed(makePayment());

        await service.applyPaymentEvent(makeEvent());

        expect(lastPlan().providerPaymentId).toBe('liqpay-9001');
      });

      // ── The reason the state machine had to land first ──────────────────────
      it.each([OrderStatus.PROCESSING, OrderStatus.SHIPPED, OrderStatus.DELIVERED])(
        'records the money but leaves a %s order where the operator put it',
        async (status) => {
          seed(makePayment({ status }));

          await service.applyPaymentEvent(makeEvent());

          const plan = lastPlan();
          expect(plan.receipt?.amountKop).toBe(6_997);
          // → CONFIRMED is not a legal move from here, so the callback must not
          // drag the order backwards the way it would have before TASK-332.
          expect(plan.statusChange).toBeUndefined();
        },
      );

      // ── TASK-619 / owner decision B-11 №3: a success that lands after the
      // reservation lapsed. The money is a fact and is recorded; the order is
      // NOT revived — that needs stock, and deciding it is the operator's job.
      describe('late success on a CANCELLED order (TASK-619)', () => {
        const seedCancelled = (paymentStatus: PaymentStatus = PaymentStatus.PENDING) =>
          seed(
            makePayment(
              { status: OrderStatus.CANCELLED, paymentStatus },
              { status: PaymentAttemptStatus.EXPIRED },
            ),
          );

        it('records the money (a receipt — it is real money)', async () => {
          seedCancelled();

          const result = await service.applyPaymentEvent(makeEvent());

          expect(result).toEqual({ applied: true, orderId: 'order-uuid-1' });
          const plan = lastPlan();
          expect(plan.attemptStatus).toBe(PaymentAttemptStatus.SUCCEEDED);
          expect(plan.receipt).toEqual(expect.objectContaining({ amountKop: 6_997 }));
          expect(plan.paidAt).toBeInstanceOf(Date);
        });

        it('leaves the order CANCELLED (no CANCELLED → CONFIRMED revive)', async () => {
          seedCancelled();

          await service.applyPaymentEvent(makeEvent());

          expect(lastPlan().statusChange).toBeUndefined();
        });

        it('reserves no stock', async () => {
          seedCancelled();

          await service.applyPaymentEvent(makeEvent());

          expect(orderRepositoryMock.reviveAndReserve).not.toHaveBeenCalled();
          expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
        });

        it('marks the payment history row «оплачено після скасування» for the operator', async () => {
          seedCancelled();

          await service.applyPaymentEvent(makeEvent());

          expect(lastPlan().receipt?.note).toBe(OrderHistoryNote.PAID_AFTER_CANCEL);
        });

        it('warns in the log so the late payment is visible before the dashboard reads it', async () => {
          seedCancelled();

          await service.applyPaymentEvent(makeEvent());

          expect(pinoLoggerMock.warn).toHaveBeenCalledWith(
            expect.objectContaining({
              event: 'order.payment_after_cancel',
              orderId: 'order-uuid-1',
              paymentId: PAYMENT_ID,
            }),
            expect.any(String),
          );
        });

        it('marks it the same way after an earlier declined card (FAILED → PAID)', async () => {
          seedCancelled(PaymentStatus.FAILED);

          await service.applyPaymentEvent(makeEvent());

          expect(lastPlan().receipt?.note).toBe(OrderHistoryNote.PAID_AFTER_CANCEL);
          expect(lastPlan().statusChange).toBeUndefined();
        });

        it('carries no note on a success for a live PENDING order', async () => {
          seed(makePayment());

          await service.applyPaymentEvent(makeEvent());

          expect(lastPlan().receipt?.note).toBeUndefined();
          expect(lastPlan().statusChange).toEqual({
            from: OrderStatus.PENDING,
            to: OrderStatus.CONFIRMED,
          });
        });
      });

      // R2 A2: idempotency of MEANING is now per attempt — its receipt is written
      // once — not per order: a second attempt that also succeeded is real money.
      it.each([PaymentAttemptStatus.SUCCEEDED, PaymentAttemptStatus.REFUNDED])(
        'changes nothing when THIS attempt is already %s (a re-delivered callback)',
        async (attemptStatus) => {
          seed(
            makePayment(
              { paymentStatus: PaymentStatus.PAID, paidAt: new Date() },
              { status: attemptStatus },
            ),
          );

          const result = await service.applyPaymentEvent(makeEvent());

          expect(result).toEqual({ applied: false, orderId: 'order-uuid-1' });
          expect(orderRepositoryMock.applyPaymentOutcome).not.toHaveBeenCalled();
        },
      );

      it('records a second attempt on an already PAID order as money too (overpayment)', async () => {
        const paidAt = new Date('2026-07-28T10:00:00.000Z');
        seed(
          makePayment({ status: OrderStatus.CONFIRMED, paymentStatus: PaymentStatus.PAID, paidAt }),
        );

        const result = await service.applyPaymentEvent(makeEvent());

        expect(result.applied).toBe(true);
        const plan = lastPlan();
        expect(plan.receipt?.amountKop).toBe(6_997);
        expect(plan.paidAt).toBe(paidAt);
        // The stock was settled by the first payment; nothing to hold again.
        expect(plan.stockHold).toBeUndefined();
        expect(plan.statusChange).toBeUndefined();
        expect(plan.refusedPaymentStatusChange).toBeUndefined();
      });

      it.each([PaymentStatus.PARTIALLY_REFUNDED, PaymentStatus.REFUNDED])(
        'records a success on a %s order as money, not as a refusal',
        async (paymentStatus) => {
          seed(makePayment({ status: OrderStatus.DELIVERED, paymentStatus }));

          await service.applyPaymentEvent(makeEvent());

          expect(lastPlan().receipt?.amountKop).toBe(6_997);
          expect(lastPlan().refusedPaymentStatusChange).toBeUndefined();
        },
      );
    });

    // ── FAILED ────────────────────────────────────────────────────────────────

    describe('FAILED', () => {
      const failure = makeEvent({
        outcome: PaymentOutcome.FAILED,
        providerStatus: 'failure',
        failureCode: '4159',
        failureMessage: 'Card declined',
      });

      it('fails the attempt, keeps the provider diagnostics and lets the ledger derive the order', async () => {
        seed(makePayment());

        const result = await service.applyPaymentEvent(failure);

        expect(result.applied).toBe(true);
        const plan = lastPlan();
        expect(plan.attemptStatus).toBe(PaymentAttemptStatus.FAILED);
        // R2 review: no hand-built payment status — recompute derives FAILED
        // only when this is the order's last attempt and nothing is paid.
        expect(plan.rederivePaymentStatus).toBe(true);
        expect(plan).not.toHaveProperty('paymentStatusChange');
        expect(plan.failureCode).toBe('4159');
        expect(plan.failureMessage).toBe('Card declined');
      });

      it('never cancels the order or touches its stock (the customer may retry)', async () => {
        seed(makePayment());

        await service.applyPaymentEvent(failure);

        const plan = lastPlan();
        expect(plan.statusChange).toBeUndefined();
        expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
      });

      it('does NOT un-pay an already-PAID order (a late failure for a superseded attempt)', async () => {
        seed(makePayment({ paymentStatus: PaymentStatus.PAID, paidAt: new Date() }));

        await service.applyPaymentEvent(failure);

        const plan = lastPlan();
        // The attempt itself is still recorded as failed — the shopper's first
        // card really was declined — but the order stays paid.
        expect(plan.attemptStatus).toBe(PaymentAttemptStatus.FAILED);
        expect(plan).not.toHaveProperty('paymentStatusChange');
      });
    });

    // ── REFUNDED / PARTIALLY_REFUNDED — the `reversed` callback (R2 A2) ───────
    // TASK-1500: the money of a refund is what WE requested (a REQUESTED ledger
    // entry). The callback only confirms the oldest request, or — when the shop
    // never asked — is recorded as PROVIDER_REFUND_UNMATCHED. Either way the plan
    // is the same; which one happens is decided under the order lock. The
    // provider's `amount` no longer decides partial vs full (its semantics are
    // unconfirmed), so both outcomes plan identically.

    describe.each([PaymentOutcome.REFUNDED, PaymentOutcome.PARTIALLY_REFUNDED])(
      'a %s event',
      (outcome) => {
        const refund = makeEvent({ outcome, providerStatus: 'reversed', amount: '20.00' });

        it('plans a provider-refund confirmation and moves no payment status by itself', async () => {
          seed(
            makePayment(
              { status: OrderStatus.DELIVERED, paymentStatus: PaymentStatus.PAID },
              { status: PaymentAttemptStatus.SUCCEEDED },
            ),
          );

          const result = await service.applyPaymentEvent(refund);

          expect(result).toEqual({ applied: true, orderId: 'order-uuid-1' });
          const plan = lastPlan();
          // TASK-1969 (R2 A4): no order move in the plan — the order's REFUNDED is
          // derived by the ledger recompute the repository runs.
          expect(plan.providerRefund).toEqual({ providerAmountKop: 2_000 });
          // The attempt keeps what it is; the repository marks it REFUNDED once
          // its confirmed refunds cover its receipt.
          expect(plan.attemptStatus).toBe(PaymentAttemptStatus.SUCCEEDED);
          expect(plan.settledAt).toBeUndefined();
          expect(plan).not.toHaveProperty('paymentStatusChange');
          expect(plan.statusChange).toBeUndefined();
          expect(plan.refusedPaymentStatusChange).toBeUndefined();
          expect(plan.receipt).toBeUndefined();
        });

        it.each([OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING])(
          'plans no order move on a live %s order either',
          async (status) => {
            seed(makePayment({ status, paymentStatus: PaymentStatus.PAID }));

            await service.applyPaymentEvent(refund);

            expect(lastPlan().providerRefund).toEqual({ providerAmountKop: 2_000 });
          },
        );

        it('offers no order move on an order already REFUNDED', async () => {
          seed(
            makePayment({ status: OrderStatus.REFUNDED, paymentStatus: PaymentStatus.REFUNDED }),
          );

          await service.applyPaymentEvent(refund);

          expect(lastPlan().providerRefund).toEqual({ providerAmountKop: 2_000 });
        });

        it('is still planned for money never recorded as received — the repository decides', async () => {
          seed(makePayment({ paymentStatus: PaymentStatus.PENDING }));

          const result = await service.applyPaymentEvent(refund);

          expect(result.applied).toBe(true);
          expect(lastPlan().providerRefund).toBeDefined();
        });

        it('never auto-restocks — the goods have to come back first (TASK-124)', async () => {
          seed(makePayment({ status: OrderStatus.DELIVERED, paymentStatus: PaymentStatus.PAID }));

          await service.applyPaymentEvent(refund);

          expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
        });

        it.each([
          ['the full charge', '69.97'],
          ['less than the charge', '0.01'],
        ])('accepts a reported amount of %s (logged, not used)', async (_label, amount) => {
          seed(makePayment({ status: OrderStatus.DELIVERED, paymentStatus: PaymentStatus.PAID }));

          const result = await service.applyPaymentEvent({ ...refund, amount });

          expect(result.applied).toBe(true);
        });

        it.each([
          ['more than the charge', '70.00'],
          ['zero', '0.00'],
          ['an unparsable amount', ''],
        ])('rejects a refund reporting %s', async (_label, amount) => {
          seed(makePayment({ status: OrderStatus.DELIVERED, paymentStatus: PaymentStatus.PAID }));

          await expect(service.applyPaymentEvent({ ...refund, amount })).rejects.toThrow(
            BadRequestException,
          );
          expect(orderRepositoryMock.applyPaymentOutcome).not.toHaveBeenCalled();
        });

        it('rejects a refund in a different currency', async () => {
          seed(makePayment({ status: OrderStatus.DELIVERED, paymentStatus: PaymentStatus.PAID }));

          await expect(service.applyPaymentEvent({ ...refund, currency: 'USD' })).rejects.toThrow(
            BadRequestException,
          );
        });
      },
    );

    // ── IGNORED ───────────────────────────────────────────────────────────────

    it('changes nothing for an IGNORED outcome ("still processing")', async () => {
      seed(makePayment());

      const result = await service.applyPaymentEvent(
        makeEvent({ outcome: PaymentOutcome.IGNORED, providerStatus: 'wait_secure' }),
      );

      expect(result).toEqual({ applied: false, orderId: 'order-uuid-1' });
      expect(orderRepositoryMock.applyPaymentOutcome).not.toHaveBeenCalled();
    });

    it('verifies the amount even on an outcome it will not act upon', async () => {
      // Order matters: an "in progress" notification carrying the wrong money is
      // still evidence of tampering, and reporting it as a boring no-op hides that.
      seed(makePayment());

      await expect(
        service.applyPaymentEvent(makeEvent({ outcome: PaymentOutcome.IGNORED, amount: '0.01' })),
      ).rejects.toThrow(BadRequestException);
    });

    // ── The payment state machine on the WEBHOOK door (TASK-431) ──────────────
    // R2 A2: money events no longer ask the state machine — a success is a
    // receipt and a refund confirms what the shop requested, and the status is
    // derived from the ledger. What this door must still never do is THROW on a
    // provider statement that disagrees with the label: LiqPay would retry it.
    it('never throws on a success for an order whose label says it was refunded', async () => {
      seed(makePayment({ paymentStatus: PaymentStatus.REFUNDED }));

      await expect(service.applyPaymentEvent(makeEvent())).resolves.toEqual({
        applied: true,
        orderId: 'order-uuid-1',
      });
    });

    describe('idempotency of a repeated callback (TASK-431 acceptance)', () => {
      it('treats a second success callback for the same attempt as a no-op', async () => {
        seed(
          makePayment(
            { paymentStatus: PaymentStatus.PAID },
            { status: PaymentAttemptStatus.SUCCEEDED },
          ),
        );

        const result = await service.applyPaymentEvent(makeEvent());

        expect(result).toEqual({ applied: false, orderId: 'order-uuid-1' });
        expect(orderRepositoryMock.applyPaymentOutcome).not.toHaveBeenCalled();
      });

      it('writes no second FAILED history row when the order is already FAILED', async () => {
        seed(
          makePayment(
            { paymentStatus: PaymentStatus.FAILED },
            { status: PaymentAttemptStatus.FAILED },
          ),
        );

        const result = await service.applyPaymentEvent(
          makeEvent({ outcome: PaymentOutcome.FAILED, providerStatus: 'failure' }),
        );

        expect(result.applied).toBe(false);
        expect(orderRepositoryMock.applyPaymentOutcome).not.toHaveBeenCalled();
      });

      it('still records a fresh FAILED attempt on an already-FAILED order, without a status row', async () => {
        // The attempt row is new (a second card was tried and also declined), so
        // it is written — but FAILED → FAILED is not a move, so no history row.
        seed(makePayment({ paymentStatus: PaymentStatus.FAILED }));

        await service.applyPaymentEvent(
          makeEvent({ outcome: PaymentOutcome.FAILED, providerStatus: 'failure' }),
        );

        const plan = lastPlan();
        expect(plan.attemptStatus).toBe(PaymentAttemptStatus.FAILED);
        expect(plan).not.toHaveProperty('paymentStatusChange');
        expect(plan.refusedPaymentStatusChange).toBeUndefined();
      });
    });

    // ── TASK-678: an online order is announced when its payment is confirmed ──
    // The repository is mocked, so these drive the `onPaid` hook the way the real
    // one does — with ITS transaction client and the order it re-read — and only
    // where the real one would (it checks the same plan, see shop-order-ping).
    describe('the shop ping on a confirmed payment (TASK-678)', () => {
      const repoTx = { notificationOutbox: { create: jest.fn() } };

      type OnPaid = (tx: unknown, order: OrderWithItems) => Promise<void>;
      const runHookLikeTheRepository = (paid: OrderWithItems = makeOrder()) =>
        orderRepositoryMock.applyPaymentOutcome.mockImplementation(
          async (plan: PaymentApplyPlan, onPaid?: OnPaid) => {
            if (onPaid && confirmsPaymentOfLiveOrder(plan)) await onPaid(repoTx, paid);
            return paid;
          },
        );

      /** The hook handed to the repository by the last call, if any. */
      const lastHook = () =>
        orderRepositoryMock.applyPaymentOutcome.mock.calls[0]?.[1] as OnPaid | undefined;

      beforeEach(() => {
        userRepositoryMock.findById.mockResolvedValue(recipient);
        shopNotifierMock.enqueueNewOrder.mockResolvedValue(1);
      });

      // clearAllMocks keeps implementations; this one must not leak further.
      afterEach(() => orderRepositoryMock.applyPaymentOutcome.mockReset());

      it('queues the ping for an ONLINE order through the repository transaction', async () => {
        orderRepositoryMock.findPaymentWithOrder.mockResolvedValue(makePayment());
        runHookLikeTheRepository(
          makeOrder({
            status: OrderStatus.CONFIRMED,
            paymentStatus: PaymentStatus.PAID,
            paymentMethod: PaymentMethod.ONLINE,
            deliveryMethod: 'NOVA_POSHTA',
          } as never),
        );

        await service.applyPaymentEvent(makeEvent());

        expect(shopNotifierMock.enqueueNewOrder).toHaveBeenCalledTimes(1);
        const [payload, tx] = shopNotifierMock.enqueueNewOrder.mock.calls[0];
        // The repository's tx — the ping commits with the payment or not at all.
        expect(tx).toBe(repoTx);
        expect(payload).toEqual({
          orderId: 'order-uuid-1',
          orderNumber: '10045',
          total: '69.97',
          paymentMethod: PaymentMethod.ONLINE,
          deliveryMethod: 'NOVA_POSHTA',
          itemsCount: 2,
          // The same name the checkout ping would have printed for this account.
          customerName: 'Olena Shevchenko',
          city: 'Kyiv',
        });
        expect(userRepositoryMock.findById).toHaveBeenCalledWith(USER_ID);
      });

      it('queues it for INSTALLMENTS too, and names a guest from the order row', async () => {
        orderRepositoryMock.findPaymentWithOrder.mockResolvedValue(
          makePayment({ paymentMethod: PaymentMethod.INSTALLMENTS, userId: null }),
        );
        runHookLikeTheRepository(
          makeOrder({
            userId: null,
            guestName: 'Гість Покупець',
            paymentMethod: PaymentMethod.INSTALLMENTS,
          } as never),
        );

        await service.applyPaymentEvent(makeEvent());

        expect(userRepositoryMock.findById).not.toHaveBeenCalled();
        expect(shopNotifierMock.enqueueNewOrder).toHaveBeenCalledWith(
          expect.objectContaining({
            paymentMethod: PaymentMethod.INSTALLMENTS,
            customerName: 'Гість Покупець',
          }),
          repoTx,
        );
      });

      it('passes NO hook for an ON_DELIVERY order paid online — it was announced at creation', async () => {
        orderRepositoryMock.findPaymentWithOrder.mockResolvedValue(
          makePayment({ paymentMethod: PaymentMethod.ON_DELIVERY }),
        );
        runHookLikeTheRepository();

        await service.applyPaymentEvent(makeEvent());

        expect(orderRepositoryMock.applyPaymentOutcome).toHaveBeenCalledTimes(1);
        expect(lastHook()).toBeUndefined();
        expect(shopNotifierMock.enqueueNewOrder).not.toHaveBeenCalled();
      });

      it('does not ping for a success on a CANCELLED order (PAID_AFTER_CANCEL)', async () => {
        orderRepositoryMock.findPaymentWithOrder.mockResolvedValue(
          makePayment({ status: OrderStatus.CANCELLED }),
        );
        runHookLikeTheRepository();

        await service.applyPaymentEvent(makeEvent());

        expect(lastPlan().receipt?.note).toBe(OrderHistoryNote.PAID_AFTER_CANCEL);
        expect(lastHook()).toBeUndefined();
        expect(shopNotifierMock.enqueueNewOrder).not.toHaveBeenCalled();
      });

      it('does not ping again for a second attempt on an order that is already PAID', async () => {
        orderRepositoryMock.findPaymentWithOrder.mockResolvedValue(
          makePayment({ status: OrderStatus.CONFIRMED, paymentStatus: PaymentStatus.PAID }),
        );
        runHookLikeTheRepository();

        const result = await service.applyPaymentEvent(makeEvent());

        // The money is recorded (an overpayment), the shop is not told twice.
        expect(result.applied).toBe(true);
        expect(lastHook()).toBeUndefined();
        expect(shopNotifierMock.enqueueNewOrder).not.toHaveBeenCalled();
      });

      it('passes no hook for a FAILED event', async () => {
        orderRepositoryMock.findPaymentWithOrder.mockResolvedValue(makePayment());
        runHookLikeTheRepository();

        await service.applyPaymentEvent(
          makeEvent({ outcome: PaymentOutcome.FAILED, providerStatus: 'failure' }),
        );

        expect(lastHook()).toBeUndefined();
        expect(shopNotifierMock.enqueueNewOrder).not.toHaveBeenCalled();
      });

      it('lets a failing ping reject the event, so the payment is re-applied on retry', async () => {
        orderRepositoryMock.findPaymentWithOrder.mockResolvedValue(makePayment());
        runHookLikeTheRepository();
        shopNotifierMock.enqueueNewOrder.mockRejectedValueOnce(new Error('outbox insert failed'));

        await expect(service.applyPaymentEvent(makeEvent())).rejects.toThrow(
          'outbox insert failed',
        );
      });
    });
  });

  // ─── TASK-648: delivery facets + the CSV column ─────────────────────────────

  describe('adminGetOrderFacets (TASK-648)', () => {
    it('answers the per-method counts the repository computed for the query', async () => {
      const counts = { NOVA_POSHTA: 4, PICKUP: 1, COURIER: 0, OTHER: 2 };
      orderRepositoryMock.countByDeliveryMethod.mockResolvedValue(counts);
      const query = { deliveryMethod: ['PICKUP' as const], paymentMethod: 'ONLINE' as const };

      await expect(service.adminGetOrderFacets(query)).resolves.toEqual({
        deliveryMethod: counts,
      });
      expect(orderRepositoryMock.countByDeliveryMethod).toHaveBeenCalledWith(query);
    });
  });

  describe('adminExportOrdersCsv — delivery method column (TASK-648)', () => {
    const exportRow = (deliveryMethod: string) => ({
      id: 'abcdef12-0000-4000-8000-000000000001',
      number: 10045,
      createdAt: new Date('2026-10-01T10:00:00Z'),
      status: 'PENDING',
      paymentStatus: 'PENDING',
      paymentMethod: 'ON_DELIVERY',
      deliveryMethod,
      paidAt: null,
      subtotal: '100.00',
      discount: '0.00',
      discountCode: null,
      addonsTotal: '0.00',
      shippingCost: '0.00',
      tax: '0.00',
      total: '100.00',
      trackingNumber: null,
      guestEmail: 'g@example.com',
      guestPhone: '380501112233',
      guestName: 'Гість',
      shippingAddress: { city: 'Київ' },
      user: null,
      _count: { items: 1 },
    });

    /** Split the BOM-prefixed CSV into header cells and data lines. */
    const parse = (csv: string) => {
      const lines = csv.replace(/^﻿/, '').split('\r\n').filter(Boolean);
      return { header: lines[0].split(','), rows: lines.slice(1).map((l) => l.split(',')) };
    };

    // TASK-2051: the digits alone — a «#» would make the column text in a
    // spreadsheet, and the operator sorts by it.
    it('puts the human order number in the first column, without the «#»', async () => {
      orderRepositoryMock.findAllForExport.mockResolvedValue([exportRow('PICKUP')]);

      const { header, rows } = parse(await service.adminExportOrdersCsv({}));

      expect(header[0]).toBe('orderNumber');
      expect(rows[0][0]).toBe('10045');
      expect(rows[0][1]).toBe('abcdef12-0000-4000-8000-000000000001');
    });

    it('adds a «Спосіб доставки» column right after the payment method', async () => {
      orderRepositoryMock.findAllForExport.mockResolvedValue([exportRow('PICKUP')]);

      const csv = await service.adminExportOrdersCsv({});

      expect(csv.startsWith('﻿')).toBe(true);
      const { header } = parse(csv);
      const at = header.indexOf('Спосіб доставки');
      expect(at).toBe(header.indexOf('paymentMethod') + 1);
    });

    it.each([
      ['NOVA_POSHTA', 'Нова Пошта'],
      ['PICKUP', 'Самовивіз'],
      // U+02BC, the apostrophe the admin panel spells «Курʼєр» with.
      ['COURIER', 'Курʼєр'],
      ['OTHER', 'Інша доставка'],
    ])('labels %s as «%s»', async (method, label) => {
      orderRepositoryMock.findAllForExport.mockResolvedValue([exportRow(method)]);

      const { header, rows } = parse(await service.adminExportOrdersCsv({}));

      expect(rows[0][header.indexOf('Спосіб доставки')]).toBe(label);
      // Every row keeps the header's width.
      expect(rows[0]).toHaveLength(header.length);
    });
  });

  // ─── adminGetAllOrders (admin) ──────────────────────────────────────────────

  describe('adminGetAllOrders', () => {
    it('should return a paginated list of all users orders with data and meta', async () => {
      orderRepositoryMock.findAll.mockResolvedValue({
        orders: [makeOrder(), makeOrder({ userId: OTHER_USER_ID })],
        total: 2,
      });

      const result = await service.adminGetAllOrders({});

      expect(result.items).toHaveLength(2);
      expect(result.items[0]).toBeInstanceOf(OrderEntity);
      expect(result.meta).toEqual({ total: 2, page: 1, limit: 10, totalPages: 1 });
    });

    it('should pass the query (status, userId, date range, pagination) to the repository', async () => {
      orderRepositoryMock.findAll.mockResolvedValue({ orders: [], total: 0 });
      const query = {
        status: [OrderStatus.SHIPPED],
        userId: OTHER_USER_ID,
        dateFrom: '2026-01-01',
        dateTo: '2026-12-31',
        page: 2,
        limit: 5,
      };

      await service.adminGetAllOrders(query);

      expect(orderRepositoryMock.findAll).toHaveBeenCalledWith(query);
    });

    it('should compute totalPages from total and limit', async () => {
      orderRepositoryMock.findAll.mockResolvedValue({ orders: [], total: 23 });

      const result = await service.adminGetAllOrders({ limit: 10 });

      expect(result.meta).toEqual({ total: 23, page: 1, limit: 10, totalPages: 3 });
    });
  });

  // ─── adminGetOrder (admin) ──────────────────────────────────────────────────

  describe('adminGetOrder', () => {
    it('should return any order by ID via the admin (customer-joined) read', async () => {
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(makeOrder({ userId: OTHER_USER_ID }));

      const result = await service.adminGetOrder('order-uuid-1');

      expect(result).toBeInstanceOf(OrderEntity);
      expect(result.id).toBe('order-uuid-1');
      expect(result.userId).toBe(OTHER_USER_ID);
    });

    it('should throw NotFoundException when the order does not exist', async () => {
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(null);

      await expect(service.adminGetOrder('missing')).rejects.toThrow(NotFoundException);
    });

    // TASK-2575: the «Посилку повернуто на склад» button is offered from the server's rule.
    it('sets canReturnParcel=true for a refused parcel not yet returned', async () => {
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(
        makeOrder({ status: OrderStatus.CANCELLED }),
      );
      orderRepositoryMock.readParcelReturnFacts.mockResolvedValueOnce({
        status: OrderStatus.CANCELLED,
        restockedAt: null,
        cancelledFrom: OrderStatus.SHIPPED,
        hasOpenReturn: false,
      });

      const result = await service.adminGetOrder('order-uuid-1');

      expect(orderRepositoryMock.readParcelReturnFacts).toHaveBeenCalledWith('order-uuid-1');
      expect(result.canReturnParcel).toBe(true);
    });

    it.each([
      ['cancelled before shipment', { cancelledFrom: OrderStatus.PROCESSING }],
      ['already returned', { restockedAt: new Date() }],
      ['with an open return', { hasOpenReturn: true }],
    ])('sets canReturnParcel=false for an order %s', async (_label, overrides) => {
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(
        makeOrder({ status: OrderStatus.CANCELLED }),
      );
      orderRepositoryMock.readParcelReturnFacts.mockResolvedValueOnce({
        status: OrderStatus.CANCELLED,
        restockedAt: null,
        cancelledFrom: OrderStatus.SHIPPED,
        hasOpenReturn: false,
        ...overrides,
      });

      const result = await service.adminGetOrder('order-uuid-1');

      expect(result.canReturnParcel).toBe(false);
    });
  });

  // ─── returnParcelToStock (admin, TASK-2575) ─────────────────────────────────

  describe('returnParcelToStock', () => {
    it('returns the parcel through the repository, as the acting admin', async () => {
      orderRepositoryMock.returnParcelToStock.mockResolvedValue(
        makeOrder({ status: OrderStatus.CANCELLED, restockedAt: new Date() }),
      );

      const result = await service.returnParcelToStock('order-uuid-1', 'admin-1');

      expect(orderRepositoryMock.returnParcelToStock).toHaveBeenCalledWith(
        'order-uuid-1',
        'admin-1',
      );
      expect(result).toBeInstanceOf(OrderEntity);
      expect(result.restockedAt).not.toBeNull();
    });

    it('answers 404 for a missing order', async () => {
      orderRepositoryMock.returnParcelToStock.mockRejectedValue(
        new ParcelReturnRefusedError('ORDER_NOT_FOUND'),
      );

      await expect(service.returnParcelToStock('missing', 'admin-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it.each([
      ['NOT_CANCELLED_AFTER_SHIPMENT', 'ORDER_NOT_CANCELLED_AFTER_SHIPMENT'],
      ['ALREADY_RETURNED', 'ORDER_PARCEL_ALREADY_RETURNED'],
      ['HAS_RETURN', 'ORDER_HAS_RETURN'],
    ] as const)('maps %s to a 409 with the stable code %s', async (reason, code) => {
      orderRepositoryMock.returnParcelToStock.mockRejectedValue(
        new ParcelReturnRefusedError(reason),
      );

      const error = await service
        .returnParcelToStock('order-uuid-1', 'admin-1')
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ error: code });
    });

    it('lets an unexpected failure through untouched', async () => {
      const boom = new Error('connection reset');
      orderRepositoryMock.returnParcelToStock.mockRejectedValue(boom);

      await expect(service.returnParcelToStock('order-uuid-1', 'admin-1')).rejects.toBe(boom);
    });
  });

  // ─── refuseParcel (admin, TASK-2050) ────────────────────────────────────────

  describe('refuseParcel', () => {
    const loadedAt = new Date('2026-07-28T10:15:30.000Z');
    const input = {
      reason: OrderRefusalReason.NOT_PICKED_UP,
      note: 'Storage period ran out',
      expectedUpdatedAt: loadedAt,
    };

    const seed = (current: Partial<OrderWithItems>) => {
      orderRepositoryMock.findById.mockResolvedValue(
        makeOrder({ updatedAt: loadedAt, ...current }),
      );
      orderRepositoryMock.updateStatus.mockImplementation(
        (
          _id: string,
          _from: OrderStatus,
          status: OrderStatus,
          paymentStatus: PaymentStatus,
          _by: string | null,
          options: { refusal?: { reason: OrderRefusalReason; note: string | null } },
        ) =>
          Promise.resolve(
            makeOrder({
              status,
              paymentStatus,
              refusalReason: options.refusal?.reason ?? null,
              refusalNote: options.refusal?.note ?? null,
            }),
          ),
      );
    };

    it('cancels the shipped order through the plain status write, with the note and the refusal', async () => {
      seed({ status: OrderStatus.SHIPPED, paymentStatus: PaymentStatus.PAID });

      await service.refuseParcel('order-uuid-1', ADMIN_ID, input);

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledTimes(1);
      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.SHIPPED,
        OrderStatus.CANCELLED,
        // The payment label is forwarded untouched — the ledger re-derives it.
        PaymentStatus.PAID,
        ADMIN_ID,
        {
          // SHIPPED → CANCELLED stays past the pre-shipment boundary: no reserve moved.
          evictProductStockCaches: false,
          expectedUpdatedAt: loadedAt,
          note: OrderHistoryNote.PARCEL_REFUSED,
          refusal: { reason: OrderRefusalReason.NOT_PICKED_UP, note: 'Storage period ran out' },
        },
      );
    });

    it('never restocks — the parcel is still with the carrier', async () => {
      seed({ status: OrderStatus.SHIPPED });

      await service.refuseParcel('order-uuid-1', ADMIN_ID, input);

      expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
      expect(orderRepositoryMock.returnParcelToStock).not.toHaveBeenCalled();
      expect(orderRepositoryMock.reviveAndReserve).not.toHaveBeenCalled();
    });

    it('stores a null note when the operator gave none', async () => {
      seed({ status: OrderStatus.SHIPPED });

      await service.refuseParcel('order-uuid-1', ADMIN_ID, {
        reason: OrderRefusalReason.REFUSED_AT_PICKUP,
        expectedUpdatedAt: loadedAt,
      });

      expect(orderRepositoryMock.updateStatus).toHaveBeenCalledWith(
        'order-uuid-1',
        OrderStatus.SHIPPED,
        OrderStatus.CANCELLED,
        PaymentStatus.PENDING,
        ADMIN_ID,
        expect.objectContaining({
          refusal: { reason: OrderRefusalReason.REFUSED_AT_PICKUP, note: null },
        }),
      );
    });

    it('answers with the admin view of the order: the refusal and «parcel on its way back»', async () => {
      seed({ status: OrderStatus.SHIPPED });

      const result = await service.refuseParcel('order-uuid-1', ADMIN_ID, input);

      expect(result).toBeInstanceOf(OrderEntity);
      expect(result.status).toBe(OrderStatus.CANCELLED);
      expect(result.refusalReason).toBe(OrderRefusalReason.NOT_PICKED_UP);
      expect(result.refusalNote).toBe('Storage period ran out');
      expect(result.parcelReturning).toBe(true);
    });

    it('answers 404 for a missing order', async () => {
      orderRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.refuseParcel('missing', ADMIN_ID, input)).rejects.toThrow(
        NotFoundException,
      );
      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it.each([
      OrderStatus.PENDING,
      OrderStatus.CONFIRMED,
      OrderStatus.PROCESSING,
      OrderStatus.DELIVERED,
      OrderStatus.CANCELLED,
      OrderStatus.REFUNDED,
    ])(
      'answers 409 ORDER_NOT_SHIPPED for an order that is %s, and writes nothing',
      async (status) => {
        seed({ status });

        const error = await service
          .refuseParcel('order-uuid-1', ADMIN_ID, input)
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({
          error: 'ORDER_NOT_SHIPPED',
        });
        expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
        expect(orderRepositoryMock.cancelAndRestock).not.toHaveBeenCalled();
      },
    );

    it('rejects with ORDER_STALE when the order moved on underneath the operator', async () => {
      seed({ status: OrderStatus.SHIPPED, updatedAt: new Date('2026-07-28T10:20:00.000Z') });

      await expect(service.refuseParcel('order-uuid-1', ADMIN_ID, input)).rejects.toMatchObject({
        response: { error: 'ORDER_STALE' },
      });

      expect(orderRepositoryMock.updateStatus).not.toHaveBeenCalled();
    });

    it('checks staleness BEFORE the status, so a stale screen is told to reload', async () => {
      // Another operator already marked it delivered: the screen is stale AND the
      // status no longer fits — the answer is «reload», not «not shipped».
      seed({ status: OrderStatus.DELIVERED, updatedAt: new Date('2026-07-28T10:20:00.000Z') });

      await expect(service.refuseParcel('order-uuid-1', ADMIN_ID, input)).rejects.toMatchObject({
        response: { error: 'ORDER_STALE' },
      });
    });
  });

  describe('the parcel refusal is admin-only (TASK-2050)', () => {
    const refused = () =>
      makeOrder({
        userId: USER_ID,
        status: OrderStatus.CANCELLED,
        refusalReason: OrderRefusalReason.REFUSED_AT_PICKUP,
        refusalNote: 'Buyer was rude on the phone',
      });

    it('keeps the refusal out of the customer’s own order', async () => {
      orderRepositoryMock.findById.mockResolvedValue(refused());

      const result = await service.getOrder(USER_ID, 'order-uuid-1');

      expect(result.refusalNote).toBeUndefined();
      expect(result.refusalReason).toBeUndefined();
      expect(result.parcelReturning).toBeUndefined();
    });

    it('shows it on the admin card, with «parcel on its way back»', async () => {
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(refused());

      const result = await service.adminGetOrder('order-uuid-1');

      expect(result.refusalReason).toBe(OrderRefusalReason.REFUSED_AT_PICKUP);
      expect(result.refusalNote).toBe('Buyer was rude on the phone');
      expect(result.parcelReturning).toBe(true);
    });

    it('drops «parcel on its way back» once the parcel is returned to stock', async () => {
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue({
        ...refused(),
        restockedAt: new Date(),
      });

      const result = await service.adminGetOrder('order-uuid-1');

      expect(result.refusalReason).toBe(OrderRefusalReason.REFUSED_AT_PICKUP);
      expect(result.parcelReturning).toBe(false);
    });

    it('reports no refusal on an ordinary admin order', async () => {
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(
        makeOrder({ status: OrderStatus.CANCELLED }),
      );

      const result = await service.adminGetOrder('order-uuid-1');

      expect(result.refusalReason).toBeNull();
      expect(result.refusalNote).toBeNull();
      expect(result.parcelReturning).toBe(false);
    });
  });

  // ─── «Оплачу при отриманні» (TASK-2083) ─────────────────────────────────────

  describe('switchToPayOnDelivery / switchGuestToPayOnDelivery', () => {
    const RAW_TOKEN = 'e'.repeat(64);
    const onlineOrder = (overrides: Partial<OrderWithItems> = {}) =>
      makeOrder({
        paymentMethod: PaymentMethod.ONLINE,
        paymentStatus: PaymentStatus.FAILED,
        reservationExpiresAt: new Date(Date.now() + 60_000),
        ...overrides,
      });
    const switchedOrder = (overrides: Partial<OrderWithItems> = {}) =>
      onlineOrder({
        paymentMethod: PaymentMethod.ON_DELIVERY,
        paymentStatus: PaymentStatus.PENDING,
        reservationExpiresAt: null,
        ...overrides,
      });

    /** Mirror the real repository: run the in-transaction hook, then resolve. */
    const resolveSwitchWithHook = (switched: OrderWithItems) =>
      orderRepositoryMock.switchToPayOnDelivery.mockImplementation(
        async (
          _orderId: string,
          _changedBy: string | null,
          _now: Date,
          onSwitched: (tx: unknown, order: OrderWithItems) => Promise<void>,
        ) => {
          await onSwitched(txMock, switched);
          return switched;
        },
      );

    it('switches the owner’s order as the owner and pings the shop once, as cash on delivery', async () => {
      orderRepositoryMock.findById.mockResolvedValue(onlineOrder());
      userRepositoryMock.findById.mockResolvedValue({ firstName: 'Олена', lastName: 'Шевченко' });
      shopNotifierMock.enqueueNewOrder.mockResolvedValue(1);
      resolveSwitchWithHook(switchedOrder());

      const result = await service.switchToPayOnDelivery(USER_ID, 'order-uuid-1');

      expect(orderRepositoryMock.switchToPayOnDelivery).toHaveBeenCalledWith(
        'order-uuid-1',
        USER_ID,
        expect.any(Date),
        expect.any(Function),
      );
      expect(shopNotifierMock.enqueueNewOrder).toHaveBeenCalledTimes(1);
      const [payload, tx] = shopNotifierMock.enqueueNewOrder.mock.calls[0];
      expect(payload).toMatchObject({
        orderId: 'order-uuid-1',
        paymentMethod: PaymentMethod.ON_DELIVERY,
        customerName: 'Олена Шевченко',
      });
      expect(tx).toBe(txMock);
      expect(result).toBeInstanceOf(OrderEntity);
      expect(result.paymentMethod).toBe(PaymentMethod.ON_DELIVERY);
      expect(result.reservationExpiresAt).toBeNull();
      expect(pinoLoggerMock.info).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'order.payment_method.switched_to_on_delivery',
          orderId: 'order-uuid-1',
        }),
        expect.any(String),
      );
    });

    it('answers 404 for a missing order and switches nothing', async () => {
      orderRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.switchToPayOnDelivery(USER_ID, 'missing')).rejects.toThrow(
        NotFoundException,
      );
      expect(orderRepositoryMock.switchToPayOnDelivery).not.toHaveBeenCalled();
    });

    it('answers 404 for somebody else’s order and switches nothing', async () => {
      orderRepositoryMock.findById.mockResolvedValue(onlineOrder({ userId: OTHER_USER_ID }));

      await expect(service.switchToPayOnDelivery(USER_ID, 'order-uuid-1')).rejects.toThrow(
        NotFoundException,
      );
      expect(orderRepositoryMock.switchToPayOnDelivery).not.toHaveBeenCalled();
    });

    it.each([
      ['NOT_ONLINE', 'PAY_ON_DELIVERY_NOT_ONLINE'],
      ['ALREADY_PAID', 'PAY_ON_DELIVERY_ALREADY_PAID'],
      ['DEADLINE_PASSED', 'PAY_ON_DELIVERY_DEADLINE_PASSED'],
    ] as const)(
      'maps %s to a 409 with the stable code %s, and pings nobody',
      async (reason, code) => {
        orderRepositoryMock.findById.mockResolvedValue(onlineOrder());
        orderRepositoryMock.switchToPayOnDelivery.mockRejectedValue(
          new PayOnDeliveryRefusedError(reason),
        );

        const error = await service
          .switchToPayOnDelivery(USER_ID, 'order-uuid-1')
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toMatchObject({ error: code });
        expect(shopNotifierMock.enqueueNewOrder).not.toHaveBeenCalled();
      },
    );

    it('maps a delivery the matrix refuses to the existing 400 DELIVERY_PAYMENT_NOT_ALLOWED', async () => {
      orderRepositoryMock.findById.mockResolvedValue(onlineOrder());
      orderRepositoryMock.switchToPayOnDelivery.mockRejectedValue(
        new PayOnDeliveryRefusedError('DELIVERY_NOT_ALLOWED'),
      );

      const error = await service
        .switchToPayOnDelivery(USER_ID, 'order-uuid-1')
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        error: 'DELIVERY_PAYMENT_NOT_ALLOWED',
      });
    });

    it('maps an order that vanished under the lock to 404', async () => {
      orderRepositoryMock.findById.mockResolvedValue(onlineOrder());
      orderRepositoryMock.switchToPayOnDelivery.mockRejectedValue(
        new PayOnDeliveryRefusedError('ORDER_NOT_FOUND'),
      );

      await expect(service.switchToPayOnDelivery(USER_ID, 'order-uuid-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('lets an unexpected failure through untouched', async () => {
      const boom = new Error('connection reset');
      orderRepositoryMock.findById.mockResolvedValue(onlineOrder());
      orderRepositoryMock.switchToPayOnDelivery.mockRejectedValue(boom);

      await expect(service.switchToPayOnDelivery(USER_ID, 'order-uuid-1')).rejects.toBe(boom);
    });

    it('a guest switches by token, as nobody (changedBy null), pinged under the guest name', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        onlineOrder({ id: 'guest-order-1', userId: null, createdAt: new Date() }),
      );
      shopNotifierMock.enqueueNewOrder.mockResolvedValue(1);
      resolveSwitchWithHook(
        switchedOrder({ id: 'guest-order-1', userId: null, guestName: 'Гість Гостьович' }),
      );

      const result = await service.switchGuestToPayOnDelivery(RAW_TOKEN);

      expect(orderRepositoryMock.switchToPayOnDelivery).toHaveBeenCalledWith(
        'guest-order-1',
        null,
        expect.any(Date),
        expect.any(Function),
      );
      expect(shopNotifierMock.enqueueNewOrder).toHaveBeenCalledTimes(1);
      expect(shopNotifierMock.enqueueNewOrder.mock.calls[0][0]).toMatchObject({
        paymentMethod: PaymentMethod.ON_DELIVERY,
        customerName: 'Гість Гостьович',
      });
      expect(result.paymentMethod).toBe(PaymentMethod.ON_DELIVERY);
    });

    it('answers a bad guest token with the guest read’s 404 and switches nothing', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(null);

      await expect(service.switchGuestToPayOnDelivery(RAW_TOKEN)).rejects.toThrow(
        NotFoundException,
      );
      expect(orderRepositoryMock.switchToPayOnDelivery).not.toHaveBeenCalled();
    });
  });

  // ─── getOrderHistory — who changed it (TASK-1975) ─────────────────────────────

  describe('getOrderHistory — who changed it (TASK-1975)', () => {
    const row = (
      changedBy: string | null,
      actor: {
        id: string;
        email: string;
        originalEmail: string | null;
        firstName: string | null;
        lastName: string | null;
      } | null,
    ) => ({
      id: `h-${changedBy ?? 'system'}`,
      orderId: 'order-uuid-1',
      changeType: OrderHistoryChangeType.STATUS,
      fromStatus: OrderStatus.PENDING,
      toStatus: OrderStatus.CONFIRMED,
      fromPaymentStatus: null,
      toPaymentStatus: null,
      changedBy,
      note: null,
      rejectedPaymentStatus: null,
      changedAt: new Date('2026-11-02T10:00:00.000Z'),
      actor,
    });

    it('names the actor by first + last name, else the readable email; null stays null', async () => {
      orderRepositoryMock.findById.mockResolvedValue(makeOrder());
      orderRepositoryMock.findHistoryByOrderId.mockResolvedValue([
        row(null, null),
        row('admin-1', {
          id: 'admin-1',
          email: 'olena@example.com',
          originalEmail: null,
          firstName: ' Олена ',
          lastName: 'Коваль',
        }),
        row('admin-2', {
          id: 'admin-2',
          email: 'staff@example.com',
          originalEmail: null,
          firstName: null,
          lastName: '',
        }),
        // Soft-deleted (TASK-104): `email` is mangled, `originalEmail` is readable.
        row('admin-3', {
          id: 'admin-3',
          email: 'deleted:admin-3:gone@example.com',
          originalEmail: 'gone@example.com',
          firstName: null,
          lastName: null,
        }),
        // An id with no account at all.
        row('unknown-1', null),
      ]);

      const result = await service.getOrderHistory('order-uuid-1');

      expect(result.map((entry) => entry.actor)).toEqual([
        null,
        { id: 'admin-1', name: 'Олена Коваль' },
        { id: 'admin-2', name: 'staff@example.com' },
        { id: 'admin-3', name: 'gone@example.com' },
        null,
      ]);
      expect(result[4].changedBy).toBe('unknown-1');
    });

    it('404s before reading history when the order does not exist', async () => {
      orderRepositoryMock.findById.mockResolvedValue(null);

      await expect(service.getOrderHistory('missing')).rejects.toThrow(NotFoundException);
      expect(orderRepositoryMock.findHistoryByOrderId).not.toHaveBeenCalled();
    });
  });

  // ─── adminGetOrder — customer data (TASK-125) ─────────────────────────────────
  // Admin order reads join the owning user so the admin can see who placed the
  // order (account email + name). Customer-facing reads must NOT load this.

  describe('adminGetOrder — customer data', () => {
    const customer = {
      id: OTHER_USER_ID,
      email: 'buyer@example.com',
      firstName: 'Ivan',
      lastName: 'Petrenko',
    };

    it('reads via findByIdForAdmin, not the lean findById', async () => {
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(
        makeOrder({ userId: OTHER_USER_ID, user: customer }),
      );

      await service.adminGetOrder('order-uuid-1');

      expect(orderRepositoryMock.findByIdForAdmin).toHaveBeenCalledWith('order-uuid-1');
      expect(orderRepositoryMock.findById).not.toHaveBeenCalled();
    });

    it('maps the joined user onto OrderEntity.customer', async () => {
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(
        makeOrder({ userId: OTHER_USER_ID, user: customer }),
      );

      const result = await service.adminGetOrder('order-uuid-1');

      expect(result.customer).toEqual(customer);
    });

    it('leaves customer undefined when the order has no joined user', async () => {
      orderRepositoryMock.findByIdForAdmin.mockResolvedValue(makeOrder());

      const result = await service.adminGetOrder('order-uuid-1');

      expect(result.customer).toBeUndefined();
    });

    it('exposes customer on every order in the admin list', async () => {
      orderRepositoryMock.findAll.mockResolvedValue({
        orders: [makeOrder({ userId: OTHER_USER_ID, user: customer })],
        total: 1,
      });

      const result = await service.adminGetAllOrders({});

      expect(result.items[0].customer).toEqual(customer);
    });
  });

  // ─── OrderEntity.fromPrisma — customer mapping (TASK-125) ─────────────────────

  describe('OrderEntity.fromPrisma — customer mapping', () => {
    it('sets customer with all four fields when user is present', () => {
      const entity = OrderEntity.fromPrisma(
        makeOrder({
          user: { id: 'u-1', email: 'a@b.ua', firstName: 'Ada', lastName: 'Byron' },
        }),
      );

      expect(entity.customer).toEqual({
        id: 'u-1',
        email: 'a@b.ua',
        firstName: 'Ada',
        lastName: 'Byron',
      });
    });

    it('leaves customer undefined when user is absent', () => {
      const entity = OrderEntity.fromPrisma(makeOrder());

      expect(entity.customer).toBeUndefined();
    });

    it('maps null first/last names through', () => {
      const entity = OrderEntity.fromPrisma(
        makeOrder({
          user: { id: 'u-2', email: 'c@d.ua', firstName: null, lastName: null },
        }),
      );

      expect(entity.customer).toEqual({
        id: 'u-2',
        email: 'c@d.ua',
        firstName: null,
        lastName: null,
      });
    });
  });

  // ─── OrderEntity.fromPrisma — restockedAt pass-through (TASK-254) ─────────────

  describe('OrderEntity.fromPrisma — restockedAt', () => {
    it('round-trips restockedAt when null (order still holds stock / never restocked)', () => {
      const entity = OrderEntity.fromPrisma(makeOrder({ restockedAt: null }));

      expect(entity.restockedAt).toBeNull();
    });

    it('round-trips restockedAt when a Date (stock returned on cancellation, TASK-228)', () => {
      const restockedAt = new Date('2026-07-08T10:30:00.000Z');
      const entity = OrderEntity.fromPrisma(makeOrder({ restockedAt }));

      expect(entity.restockedAt).toEqual(restockedAt);
    });
  });

  // ─── OrderEntity.fromPrisma — refundedTotal (TASK-472, R2 A4) ────────────────
  // The X of "Повернуто X з Y": the ledger's refundedKop since R2 A4, reported
  // only on admin reads (the ones that join the returns).

  describe('OrderEntity.fromPrisma — refundedTotal', () => {
    it('omits the field entirely when the read did not join the returns', () => {
      const entity = OrderEntity.fromPrisma(makeOrder());

      // Absent, NOT '0.00': a customer-facing read has not measured anything, and
      // a zero would assert that nothing was refunded.
      expect(entity.refundedTotal).toBeUndefined();
      expect('refundedTotal' in entity).toBe(false);
    });

    it('reports 0.00 for an admin read of an order nothing went back on', () => {
      const entity = OrderEntity.fromPrisma(makeOrder({ returns: [] }));

      expect(entity.refundedTotal).toBe('0.00');
    });

    it('is the ledger Σ OUT in kopecks, padded like every money string', () => {
      const entity = OrderEntity.fromPrisma(makeOrder({ returns: [], refundedKop: 9_999 }));

      expect(entity.refundedTotal).toBe('99.99');
    });
  });

  // ─── TASK-2048: «Створити копію» ──────────────────────────────────────────

  describe('order copy (TASK-2048)', () => {
    const SOURCE_ID = 'source-uuid-1';

    const sourceLine = (
      over: { stock?: number; isActive?: boolean; quantity?: number; productId?: string } = {},
    ) => ({
      productId: over.productId ?? 'product-uuid-1',
      quantity: over.quantity ?? 1,
      product: {
        id: over.productId ?? 'product-uuid-1',
        name: 'iPhone 15 Pro Case',
        sku: 'CASE-15',
        price: { toString: () => '549.00' },
        stock: over.stock ?? 10,
        isActive: over.isActive ?? true,
        deletedAt: null,
        category: { isActive: true, ancestorsActive: true },
      },
    });

    const makeSource = (over: Record<string, unknown> = {}) => ({
      id: SOURCE_ID,
      number: 10045,
      status: OrderStatus.PROCESSING,
      restockedAt: null,
      userId: null,
      user: null,
      guestEmail: 'guest@example.com',
      guestPhone: '+380671112233',
      guestName: 'Гість Гостьович',
      paymentMethod: PaymentMethod.ON_DELIVERY,
      deliveryMethod: DeliveryMethod.NOVA_POSHTA,
      pickupPointId: null,
      shippingAddress: {
        ...address,
        npCityRef: 'city-ref-1',
        npWarehouseRef: 'wh-ref-1',
        npWarehouseName: 'Відділення №12',
        deliveryMethod: 'NOVA_POSHTA',
        carrier: 'NOVA_POSHTA',
      },
      shippingCost: { toString: () => '0' },
      discountCode: 'SPRING10',
      notes: 'Подзвонити заздалегідь',
      paidKop: 0,
      refundedKop: 0,
      items: [sourceLine()],
      ...over,
    });

    describe('adminGetCopyDraft', () => {
      it('is a 404 for an order that does not exist', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(null);

        await expect(service.adminGetCopyDraft(SOURCE_ID)).rejects.toThrow(NotFoundException);
      });

      it('prefills customer, delivery and lines at today’s price; the promo stays behind', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(makeSource());

        const draft = await service.adminGetCopyDraft(SOURCE_ID);

        expect(draft).toMatchObject({
          sourceOrderId: SOURCE_ID,
          sourceOrderNumber: 10045,
          sourceStatus: OrderStatus.PROCESSING,
          canCancelOriginal: true,
          userId: null,
          customer: null,
          contact: { name: 'Гість Гостьович', phone: '+380671112233', email: 'guest@example.com' },
          paymentMethod: PaymentMethod.ON_DELIVERY,
          deliveryMethod: DeliveryMethod.NOVA_POSHTA,
          pickupPointId: null,
          shippingCost: null,
          notes: 'Подзвонити заздалегідь',
          shippingAddress: {
            firstName: 'Olena',
            lastName: 'Shevchenko',
            phone: '+380501234567',
            city: 'Kyiv',
            npCityRef: 'city-ref-1',
            npWarehouseRef: 'wh-ref-1',
          },
          items: [
            {
              productId: 'product-uuid-1',
              productName: 'iPhone 15 Pro Case',
              price: '549.00',
              quantity: 1,
            },
          ],
          dropped: [],
          heldKop: 0,
        });
        expect(draft).not.toHaveProperty('discountCode');
      });

      it('counts the unit the original would give back — the last unit can move', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(
          makeSource({ items: [sourceLine({ stock: 0 })] }),
        );

        const draft = await service.adminGetCopyDraft(SOURCE_ID);

        expect(draft.items).toEqual([expect.objectContaining({ quantity: 1, stock: 1 })]);
        expect(draft.dropped).toEqual([]);
      });

      it('lists what was dropped or clamped', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(
          makeSource({
            status: OrderStatus.CANCELLED,
            items: [
              sourceLine({ isActive: false }),
              sourceLine({ productId: 'product-uuid-2', stock: 1, quantity: 3 }),
            ],
          }),
        );

        const draft = await service.adminGetCopyDraft(SOURCE_ID);

        expect(draft.canCancelOriginal).toBe(false);
        expect(draft.dropped).toEqual([
          expect.objectContaining({ productId: 'product-uuid-1', reason: 'INACTIVE', copied: 0 }),
          expect.objectContaining({ productId: 'product-uuid-2', reason: 'CLAMPED', copied: 1 }),
        ]);
      });

      it('names the account of an account order and what the original holds', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(
          makeSource({
            userId: USER_ID,
            user: {
              id: USER_ID,
              email: 'olena@example.com',
              firstName: 'Olena',
              lastName: 'Shevchenko',
              phone: '+380501234567',
            },
            guestEmail: null,
            guestPhone: null,
            guestName: null,
            paidKop: 80_000,
            refundedKop: 10_000,
          }),
        );

        const draft = await service.adminGetCopyDraft(SOURCE_ID);

        expect(draft.userId).toBe(USER_ID);
        expect(draft.customer).toEqual({
          id: USER_ID,
          email: 'olena@example.com',
          firstName: 'Olena',
          lastName: 'Shevchenko',
          phone: '+380501234567',
        });
        expect(draft.contact).toBeNull();
        expect(draft.heldKop).toBe(70_000);
      });

      it('carries an agreed OTHER cost, never a «to be quoted» placeholder', async () => {
        const other = {
          deliveryMethod: DeliveryMethod.OTHER,
          shippingAddress: { ...address, deliveryMethod: 'OTHER', carrier: null },
          shippingCost: { toString: () => '150.00' },
        };
        orderRepositoryMock.findCopySource.mockResolvedValueOnce(makeSource(other));
        expect((await service.adminGetCopyDraft(SOURCE_ID)).shippingCost).toBe('150.00');

        orderRepositoryMock.findCopySource.mockResolvedValueOnce(
          makeSource({
            ...other,
            shippingAddress: { ...other.shippingAddress, shippingCostPending: true },
            shippingCost: { toString: () => '0' },
          }),
        );
        expect((await service.adminGetCopyDraft(SOURCE_ID)).shippingCost).toBeNull();
      });
    });

    describe('adminCreateOrder with copyOfOrderId', () => {
      const catalogueProduct = {
        id: 'product-uuid-1',
        name: 'iPhone 15 Pro Case',
        price: { toString: () => '549.00' },
        stock: 0,
        isActive: true,
        category: { isActive: true, ancestorsActive: true },
      };

      const dto = {
        contact: guestContact,
        shippingAddress: address,
        items: [{ productId: 'product-uuid-1', quantity: 1 }],
        copyOfOrderId: SOURCE_ID,
        cancelOriginal: true,
      };

      beforeEach(() => {
        configValues.set('STORE_CLIENT_URL', 'https://shop.test');
        orderRepositoryMock.findCopySource.mockResolvedValue(makeSource());
        orderRepositoryMock.findOrderableProducts.mockResolvedValue([catalogueProduct]);
        armCopy(true);
      });

      /** The repository double: runs the in-transaction hook like the real one. */
      const armCopy = (replaced: boolean) =>
        orderRepositoryMock.createManualCopy.mockImplementation(
          async (
            _params: unknown,
            _copy: unknown,
            _changedBy: unknown,
            afterCopy?: (
              tx: unknown,
              created: OrderWithItems,
              o: { replaced: boolean },
            ) => Promise<void>,
          ) => {
            const order = makeOrder({ id: 'copy-uuid-1' });
            if (afterCopy) await afterCopy(txMock, order, { replaced });
            return { order, offsetKop: 0, replaced };
          },
        );

      it('cancels and copies in one repository call, never a plain create', async () => {
        await service.adminCreateOrder(dto, ADMIN_ID);

        expect(orderRepositoryMock.createManualCopy).toHaveBeenCalledWith(
          expect.objectContaining({
            items: [expect.objectContaining({ productId: 'product-uuid-1', price: '549.00' })],
          }),
          { sourceOrderId: SOURCE_ID, cancelOriginal: true },
          ADMIN_ID,
          expect.any(Function),
        );
        expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
      });

      it('lets the last unit move when the original is cancelled with the copy', async () => {
        // Shelf stock 0, the original holds 1: the pre-check counts it as released.
        await expect(service.adminCreateOrder(dto, ADMIN_ID)).resolves.toBeDefined();
      });

      it('refuses the last unit when the original stays live', async () => {
        await expect(
          service.adminCreateOrder({ ...dto, cancelOriginal: false }, ADMIN_ID),
        ).rejects.toThrow(OrderLinesRefusedException);
        expect(orderRepositoryMock.createManualCopy).not.toHaveBeenCalled();
      });

      it('never copies the promo code', async () => {
        await service.adminCreateOrder(dto, ADMIN_ID);

        const [params] = orderRepositoryMock.createManualCopy.mock.calls[0];
        expect(params).not.toHaveProperty('discountCode');
        expect(params).not.toHaveProperty('discount');
      });

      it('is a 404 when the original does not exist', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(null);

        await expect(service.adminCreateOrder(dto, ADMIN_ID)).rejects.toThrow(NotFoundException);
      });

      it('is a 409 when «Скасувати» meets an original that already shipped', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(
          makeSource({ status: OrderStatus.SHIPPED }),
        );

        await expect(service.adminCreateOrder(dto, ADMIN_ID)).rejects.toMatchObject({
          response: { error: 'ORDER_COPY_ORIGINAL_NOT_CANCELLABLE' },
        });
        expect(orderRepositoryMock.createManualCopy).not.toHaveBeenCalled();
      });

      it('queues «замінено» to the contact, in the copy transaction', async () => {
        await service.adminCreateOrder(dto, ADMIN_ID);

        expect(mailOutboxServiceMock.enqueueOrderReplaced).toHaveBeenCalledWith(
          {
            to: 'guest@example.com',
            customerName: 'Гість Гостьович',
            oldOrderId: SOURCE_ID,
            newOrderId: 'copy-uuid-1',
            // TASK-2051: the letter names both orders by their human numbers.
            oldOrderNumber: expect.any(Number),
            newOrderNumber: expect.any(Number),
            orderStatusUrl: expect.stringContaining('/orders/guest/'),
          },
          txMock,
        );
      });

      it('addresses an account copy to the account, without a guest link', async () => {
        userRepositoryMock.findById.mockResolvedValue(recipient);
        orderRepositoryMock.findCopySource.mockResolvedValue(
          makeSource({ userId: USER_ID, guestEmail: null, guestPhone: null, guestName: null }),
        );

        await service.adminCreateOrder({ ...dto, contact: undefined, userId: USER_ID }, ADMIN_ID);

        expect(mailOutboxServiceMock.enqueueOrderReplaced).toHaveBeenCalledWith(
          {
            to: 'olena@example.com',
            customerName: 'Olena',
            oldOrderId: SOURCE_ID,
            newOrderId: 'copy-uuid-1',
            oldOrderNumber: expect.any(Number),
            newOrderNumber: expect.any(Number),
          },
          txMock,
        );
      });

      it('is a 409 when a cancelling copy is made out to another customer', async () => {
        await expect(
          service.adminCreateOrder(
            { ...dto, contact: { ...guestContact, phone: '+380509998877' } },
            ADMIN_ID,
          ),
        ).rejects.toMatchObject({ response: { error: 'ORDER_COPY_CUSTOMER_CHANGED' } });
        expect(orderRepositoryMock.createManualCopy).not.toHaveBeenCalled();
        expect(mailOutboxServiceMock.enqueueOrderReplaced).not.toHaveBeenCalled();
      });

      it('is a 409 when the copy would take a cancelled original’s money for someone else', async () => {
        userRepositoryMock.findById.mockResolvedValue(recipient);
        orderRepositoryMock.findCopySource.mockResolvedValue(
          makeSource({ status: OrderStatus.CANCELLED, paidKop: 54_900 }),
        );

        await expect(
          service.adminCreateOrder(
            { ...dto, cancelOriginal: false, contact: undefined, userId: USER_ID },
            ADMIN_ID,
          ),
        ).rejects.toMatchObject({ response: { error: 'ORDER_COPY_CUSTOMER_CHANGED' } });
        expect(orderRepositoryMock.createManualCopy).not.toHaveBeenCalled();
      });

      it('lets a copy that keeps the original live go to another customer', async () => {
        orderRepositoryMock.findOrderableProducts.mockResolvedValue([
          { ...catalogueProduct, stock: 5 },
        ]);
        armCopy(false);

        await expect(
          service.adminCreateOrder(
            { ...dto, cancelOriginal: false, contact: { ...guestContact, phone: '+380509998877' } },
            ADMIN_ID,
          ),
        ).resolves.toBeDefined();
      });

      it('sends nothing to a walk-in with no email', async () => {
        await service.adminCreateOrder(
          { ...dto, contact: { name: 'Гість', phone: '+380671112233' } as never },
          ADMIN_ID,
        );

        expect(mailOutboxServiceMock.enqueueOrderReplaced).not.toHaveBeenCalled();
      });

      it('sends no «replaced» letter while the original stays live', async () => {
        orderRepositoryMock.findOrderableProducts.mockResolvedValue([
          { ...catalogueProduct, stock: 5 },
        ]);
        armCopy(false);

        await service.adminCreateOrder({ ...dto, cancelOriginal: false }, ADMIN_ID);

        expect(mailOutboxServiceMock.enqueueOrderReplaced).not.toHaveBeenCalled();
      });

      it('sends none for an original cancelled long ago — this copy replaced nothing', async () => {
        orderRepositoryMock.findCopySource.mockResolvedValue(
          makeSource({ status: OrderStatus.CANCELLED }),
        );
        orderRepositoryMock.findOrderableProducts.mockResolvedValue([
          { ...catalogueProduct, stock: 5 },
        ]);
        armCopy(false);

        await service.adminCreateOrder({ ...dto, cancelOriginal: false }, ADMIN_ID);

        expect(mailOutboxServiceMock.enqueueOrderReplaced).not.toHaveBeenCalled();
      });

      it('fails the copy with the letter — enqueue and commit are one', async () => {
        mailOutboxServiceMock.enqueueOrderReplaced.mockRejectedValueOnce(new Error('db down'));

        await expect(service.adminCreateOrder(dto, ADMIN_ID)).rejects.toThrow('db down');
      });
    });

    // ─── TASK-2049: «Заміна із заліком» ─────────────────────────────────────

    describe('replacement for a return (TASK-2049)', () => {
      const RETURN_ID = 'return-uuid-1';

      /** A delivered, fully paid 549 ₴ order whose one line came back as a REPLACEMENT. */
      const makeReplacementSource = (over: Record<string, unknown> = {}) => ({
        returnId: RETURN_ID,
        status: ReturnStatus.RECEIVED,
        decision: ReturnDecision.REPLACEMENT,
        replacementOrderId: null,
        creditKop: 54_900,
        paidOutKop: 0,
        lines: [sourceLine()],
        order: makeSource({
          status: OrderStatus.DELIVERED,
          paidKop: 54_900,
          items: [sourceLine(), sourceLine({ productId: 'product-uuid-2' })],
        }),
        ...over,
      });

      describe('adminGetReplacementDraft', () => {
        it('is a 404 RETURN_NOT_FOUND for an unknown return', async () => {
          orderRepositoryMock.findReplacementSource.mockResolvedValue(null);

          await expect(service.adminGetReplacementDraft(RETURN_ID)).rejects.toMatchObject({
            response: { error: 'RETURN_NOT_FOUND' },
          });
        });

        it('prefills the customer and delivery of the original, the RETURNED lines at today’s price and the offset', async () => {
          orderRepositoryMock.findReplacementSource.mockResolvedValue(makeReplacementSource());

          const draft = await service.adminGetReplacementDraft(RETURN_ID);

          expect(draft).toMatchObject({
            sourceOrderId: SOURCE_ID,
            sourceStatus: OrderStatus.DELIVERED,
            replacementOfReturnId: RETURN_ID,
            offsetKop: 54_900,
            // A replacement never cancels the original, and takes none of its
            // money beyond the return's credit.
            canCancelOriginal: false,
            heldKop: 0,
            contact: {
              name: 'Гість Гостьович',
              phone: '+380671112233',
              email: 'guest@example.com',
            },
            deliveryMethod: DeliveryMethod.NOVA_POSHTA,
            shippingAddress: { npCityRef: 'city-ref-1', npWarehouseRef: 'wh-ref-1' },
            // Only the returned line — not the second line of the order.
            items: [{ productId: 'product-uuid-1', price: '549.00', quantity: 1 }],
            dropped: [],
          });
        });

        it('counts only the shelf — nothing is released by a replacement', async () => {
          orderRepositoryMock.findReplacementSource.mockResolvedValue(
            makeReplacementSource({ lines: [sourceLine({ stock: 0 })] }),
          );

          const draft = await service.adminGetReplacementDraft(RETURN_ID);

          expect(draft.items).toEqual([]);
          expect(draft.dropped).toEqual([
            expect.objectContaining({ productId: 'product-uuid-1', reason: 'OUT_OF_STOCK' }),
          ]);
        });

        it.each([
          ['what was already paid out on the return', { paidOutKop: 20_000 }, 34_900],
          ['an unpaid original', { order: makeSource({ status: OrderStatus.DELIVERED }) }, 0],
        ])('the offset is net of %s', async (_label, over, offsetKop) => {
          orderRepositoryMock.findReplacementSource.mockResolvedValue(makeReplacementSource(over));

          expect((await service.adminGetReplacementDraft(RETURN_ID)).offsetKop).toBe(offsetKop);
        });

        it('is a 409 RETURN_REPLACEMENT_EXISTS once the replacement was created', async () => {
          orderRepositoryMock.findReplacementSource.mockResolvedValue(
            makeReplacementSource({ replacementOrderId: 'replacement-uuid-1' }),
          );

          await expect(service.adminGetReplacementDraft(RETURN_ID)).rejects.toMatchObject({
            response: { error: 'RETURN_REPLACEMENT_EXISTS' },
          });
        });

        it.each([
          ['a REFUND decision', { decision: ReturnDecision.REFUND }],
          ['an undecided request', { decision: null, status: ReturnStatus.REQUESTED }],
          [
            'a refused return',
            { decision: ReturnDecision.REPLACEMENT, status: ReturnStatus.REJECTED },
          ],
        ])('is a 409 RETURN_NOT_REPLACEABLE for %s', async (_label, over) => {
          orderRepositoryMock.findReplacementSource.mockResolvedValue(makeReplacementSource(over));

          await expect(service.adminGetReplacementDraft(RETURN_ID)).rejects.toMatchObject({
            response: { error: 'RETURN_NOT_REPLACEABLE' },
          });
        });
      });

      describe('adminCreateOrder with replacementOfReturnId', () => {
        const catalogueProduct = {
          id: 'product-uuid-1',
          name: 'iPhone 15 Pro Case',
          price: { toString: () => '549.00' },
          stock: 3,
          isActive: true,
          category: { isActive: true, ancestorsActive: true },
        };

        const dto = {
          contact: guestContact,
          shippingAddress: address,
          items: [{ productId: 'product-uuid-1', quantity: 1 }],
          replacementOfReturnId: RETURN_ID,
        };

        beforeEach(() => {
          configValues.set('STORE_CLIENT_URL', 'https://shop.test');
          orderRepositoryMock.findReplacementSource.mockResolvedValue(makeReplacementSource());
          orderRepositoryMock.findOrderableProducts.mockResolvedValue([catalogueProduct]);
          orderRepositoryMock.createManualReplacement.mockResolvedValue({
            order: makeOrder({ id: 'replacement-uuid-1' }),
            offsetKop: 54_900,
          });
        });

        it('creates the replacement in one repository call, never a plain create or a copy', async () => {
          const result = await service.adminCreateOrder(dto, ADMIN_ID);

          expect(orderRepositoryMock.createManualReplacement).toHaveBeenCalledWith(
            expect.objectContaining({
              items: [expect.objectContaining({ productId: 'product-uuid-1', price: '549.00' })],
            }),
            { returnId: RETURN_ID, orderId: SOURCE_ID },
            ADMIN_ID,
          );
          expect(orderRepositoryMock.createManual).not.toHaveBeenCalled();
          expect(orderRepositoryMock.createManualCopy).not.toHaveBeenCalled();
          expect(result.order.id).toBe('replacement-uuid-1');
        });

        it('logs order.replacement_created with the offset', async () => {
          await service.adminCreateOrder(dto, ADMIN_ID);

          expect(pinoLoggerMock.info).toHaveBeenCalledWith(
            expect.objectContaining({
              event: 'order.replacement_created',
              orderId: 'replacement-uuid-1',
              sourceOrderId: SOURCE_ID,
              returnId: RETURN_ID,
              offsetKop: 54_900,
              adminUserId: ADMIN_ID,
            }),
            expect.any(String),
          );
        });

        it('sends the ordinary confirmation letter and no «replaced» one', async () => {
          await service.adminCreateOrder(dto, ADMIN_ID);

          expect(mailOutboxServiceMock.enqueueOrderConfirmation).toHaveBeenCalledTimes(1);
          expect(mailOutboxServiceMock.enqueueOrderReplaced).not.toHaveBeenCalled();
        });

        it('is a 404 RETURN_NOT_FOUND for an unknown return', async () => {
          orderRepositoryMock.findReplacementSource.mockResolvedValue(null);

          await expect(service.adminCreateOrder(dto, ADMIN_ID)).rejects.toMatchObject({
            response: { error: 'RETURN_NOT_FOUND' },
          });
          expect(orderRepositoryMock.createManualReplacement).not.toHaveBeenCalled();
        });

        it('is a 409 when the replacement is made out to another customer — the credit is not theirs', async () => {
          await expect(
            service.adminCreateOrder(
              { ...dto, contact: { ...guestContact, phone: '+380509998877' } },
              ADMIN_ID,
            ),
          ).rejects.toMatchObject({ response: { error: 'ORDER_COPY_CUSTOMER_CHANGED' } });
          expect(orderRepositoryMock.createManualReplacement).not.toHaveBeenCalled();
        });

        it('is a 409 when an account order’s replacement names another account', async () => {
          userRepositoryMock.findById.mockResolvedValue(recipient);
          orderRepositoryMock.findReplacementSource.mockResolvedValue(
            makeReplacementSource({
              order: makeSource({ status: OrderStatus.DELIVERED, userId: 'someone-else' }),
            }),
          );

          await expect(
            service.adminCreateOrder({ ...dto, contact: undefined, userId: USER_ID }, ADMIN_ID),
          ).rejects.toMatchObject({ response: { error: 'ORDER_COPY_CUSTOMER_CHANGED' } });
          expect(orderRepositoryMock.createManualReplacement).not.toHaveBeenCalled();
        });

        it('answers fast with 409 RETURN_REPLACEMENT_EXISTS on a second click', async () => {
          orderRepositoryMock.findReplacementSource.mockResolvedValue(
            makeReplacementSource({ replacementOrderId: 'replacement-uuid-1' }),
          );

          await expect(service.adminCreateOrder(dto, ADMIN_ID)).rejects.toMatchObject({
            response: { error: 'RETURN_REPLACEMENT_EXISTS' },
          });
          expect(orderRepositoryMock.createManualReplacement).not.toHaveBeenCalled();
        });

        it('answers fast with 409 RETURN_NOT_REPLACEABLE for a return that is not an open REPLACEMENT', async () => {
          orderRepositoryMock.findReplacementSource.mockResolvedValue(
            makeReplacementSource({ decision: ReturnDecision.REPAIR }),
          );

          await expect(service.adminCreateOrder(dto, ADMIN_ID)).rejects.toMatchObject({
            response: { error: 'RETURN_NOT_REPLACEABLE' },
          });
          expect(orderRepositoryMock.createManualReplacement).not.toHaveBeenCalled();
        });

        it('counts only the shelf: the returned unit is not on it until the operator restocks it', async () => {
          orderRepositoryMock.findOrderableProducts.mockResolvedValue([
            { ...catalogueProduct, stock: 0 },
          ]);

          await expect(service.adminCreateOrder(dto, ADMIN_ID)).rejects.toThrow(
            OrderLinesRefusedException,
          );
          expect(orderRepositoryMock.createManualReplacement).not.toHaveBeenCalled();
        });
      });
    });
  });
});
