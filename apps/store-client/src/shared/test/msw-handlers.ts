import { http, HttpResponse } from "msw";
import type { CartEntity, CartItemEntity } from "@/entities/cart";
import type { OrderEntity, OrderItemEntity } from "@/entities/order";
import type { ReturnEntity } from "@/entities/return";
import type { UserEntity } from "@/entities/user";
import type {
  DeliveryMethodsDto,
  NpCityDto,
  NpWarehouseDto,
  PickupPointPublicDto,
} from "@/entities/delivery";

/**
 * Default MSW handlers for store-client component tests.
 *
 * Patterns use a leading `*` so the origin (default `http://localhost:3001`) is
 * absorbed regardless of `NEXT_PUBLIC_API_URL`. Each handler returns the same
 * `{ data, meta? }` envelope shape the real API emits, keyed to the generated
 * model types (see `@/shared/api/generated/models`). Override per-test with
 * `server.use(...)`.
 */

/** Build a cart item with sensible defaults; override any field per-test. */
export function makeCartItem(
  overrides: Partial<CartItemEntity> = {},
): CartItemEntity {
  return {
    id: "item-1",
    productId: "product-1",
    quantity: 2,
    productName: "iPhone 15 Pro Case — Clear",
    productSlug: "iphone-15-pro-case-clear",
    imageUrl: null,
    price: "499.00",
    maxQty: 50,
    isActive: true,
    lineTotal: "998.00",
    // Add-on services (TASK-174) — resolved server-side per line. Default: none
    // offered, none selected; add-on tests override both.
    availableAddons: [],
    selectedAddonIds: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

/** Build a cart envelope from a list of items, deriving totals. */
export function makeCart(items: CartItemEntity[] = [makeCartItem()]): {
  data: CartEntity;
} {
  const itemCount = items.reduce((sum, i) => sum + i.quantity, 0);
  const subtotalCents = items.reduce(
    (cents, i) => cents + Math.round(Number(i.price) * 100) * i.quantity,
    0,
  );
  // Add-ons (TASK-174): the EFFECTIVE price of each SELECTED add-on, once per
  // line — flat, never multiplied by quantity. Mirrors the server's arithmetic.
  const addonsCents = items.reduce((cents, i) => {
    const selected = new Set(i.selectedAddonIds);
    return (
      cents +
      i.availableAddons
        .filter((addon) => selected.has(addon.addonServiceId))
        .reduce((sum, addon) => sum + Math.round(Number(addon.price) * 100), 0)
    );
  }, 0);
  return {
    data: {
      id: "cart-1",
      userId: null,
      items,
      totals: {
        subtotal: (subtotalCents / 100).toFixed(2),
        itemCount,
        uniqueItems: items.length,
        addonsTotal: (addonsCents / 100).toFixed(2),
      },
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    },
  };
}

/** Build an order line item with sensible defaults; override any field per-test. */
export function makeOrderItem(
  overrides: Partial<OrderItemEntity> = {},
): OrderItemEntity {
  return {
    id: "order-item-1",
    productId: "product-1",
    productName: "iPhone 15 Pro Case — Clear",
    productSlug: "iphone-15-pro-case-clear",
    imageUrl: null,
    quantity: 2,
    price: "499.00",
    lineTotal: "998.00",
    // Frozen add-on snapshots (TASK-174) — none by default.
    addons: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

/**
 * Build an order envelope with a UA shipping address by default (the shape the
 * checkout flow produces: `deliveryAddress` → `address1`, `country: "UA"`).
 */
export function makeOrder(overrides: Partial<OrderEntity> = {}): {
  data: OrderEntity;
} {
  return {
    data: {
      id: "order-1",
      number: 10045,
      userId: "user-1",
      status: "PENDING",
      paymentStatus: "PENDING",
      // R2 ledger totals (integer kopecks) — nothing paid yet.
      paidKop: 0,
      refundedKop: 0,
      offsetOutKop: 0,
      returnCreditKop: 0,
      // TASK-2048 — not a copy of another order.
      copiedFromId: null,
      balanceKop: 99_800,
      refundedAfterCancel: false,
      subtotal: "998.00",
      addonsTotal: "0.00",
      discount: "0.00",
      discountCode: null,
      // Required-but-nullable on OrderEntity since TASK-335. Spelled out rather
      // than left to the `overrides` spread: `Partial<OrderEntity>` makes it
      // optional, so omitting it here widens the field to `| undefined` and the
      // factory stops satisfying its own return type.
      trackingNumber: null,
      // Required-but-nullable on OrderEntity since TASK-330. Spelled out for the
      // same reason as trackingNumber: Partial<OrderEntity> makes them optional,
      // so relying on the overrides spread widens them to | undefined.
      paymentMethod: "ON_DELIVERY",
      // Required on OrderEntity since TASK-642 (M184A): same reason as above.
      deliveryMethod: "NOVA_POSHTA",
      // Required-but-nullable on OrderEntity since TASK-1023: same reason as above.
      pickupPointId: null,
      paidAt: null,
      // Required-but-nullable on OrderEntity since TASK-471, which exposed the
      // reservation deadline so the derived «Очікує оплати · N хв» / «Резерв
      // сплив» marks have something to count from. Same reason as the two above:
      // left to the overrides spread it widens to | undefined and the factory
      // stops satisfying its own return type.
      reservationExpiresAt: null,
      shippingCost: "0.00",
      tax: "0.00",
      total: "998.00",
      shippingAddress: {
        firstName: "Олег",
        lastName: "Коваль",
        phone: "+380501234567",
        city: "Київ",
        address1: "Відділення №1",
        country: "UA",
      },
      billingAddress: null,
      notes: null,
      items: [makeOrderItem()],
      // TASK-254: OrderEntity now carries restockedAt (null unless auto-restocked).
      restockedAt: null,
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
      ...overrides,
    },
  };
}

/**
 * Build a current-user profile envelope with UA defaults; override any field
 * per-test (e.g. `makeUser({ phone: null })`). Matches `GET /api/users/me`.
 */
export function makeUser(overrides: Partial<UserEntity> = {}): {
  data: UserEntity;
} {
  return {
    data: {
      id: "user-1",
      email: "oleg@example.com",
      firstName: "Олег",
      lastName: "Коваль",
      phone: "+380501234567",
      role: "CUSTOMER",
      isActive: true,
      // Required-but-nullable since TASK-342/314. A verified default keeps the
      // account banner quiet in unrelated suites; the verification tests override
      // it with null to assert the unverified state.
      emailVerifiedAt: "2026-06-01T00:00:00.000Z",
      lockedUntil: null,
      failedLoginAttempts: 0,
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
      ...overrides,
    },
  };
}

/** Build a Nova Poshta city result; override any field per-test. */
export function makeCity(overrides: Partial<NpCityDto> = {}): NpCityDto {
  return {
    ref: "city-ref-1",
    name: "м. Київ, Київська обл.",
    area: "Київська",
    warehouses: 1234,
    ...overrides,
  };
}

/** Build a Nova Poshta warehouse result; override any field per-test. */
export function makeWarehouse(
  overrides: Partial<NpWarehouseDto> = {},
): NpWarehouseDto {
  return {
    ref: "wh-ref-1",
    description: "Відділення №1: вул. Хрещатик, 22",
    number: "1",
    typeOfWarehouse: "type-1",
    ...overrides,
  };
}

/** Build an active pickup point; override any field per-test. */
export function makePickupPoint(
  overrides: Partial<PickupPointPublicDto> = {},
): PickupPointPublicDto {
  return {
    id: "pp-1",
    name: "Магазин на Хрещатику",
    city: "Київ",
    address: "вул. Хрещатик, 22",
    phone: "+380441234567",
    workingHours: "Пн–Сб 10:00–20:00",
    mapUrl: "https://maps.example/khreshchatyk",
    ...overrides,
  };
}

/**
 * Build the `GET /api/delivery/methods` payload (TASK-646). Defaults to the
 * full offer — all four methods, one pickup point, a Kyiv courier at 150 ₴
 * free from 2 000 ₴ — with the server's own payment matrix (OTHER: on
 * delivery only). Override per-test, e.g. `{ methods: ["NOVA_POSHTA"] }`.
 */
export function makeDeliveryMethods(
  overrides: Partial<DeliveryMethodsDto> = {},
): DeliveryMethodsDto {
  return {
    methods: ["NOVA_POSHTA", "PICKUP", "COURIER", "OTHER"],
    courier: { price: "150.00", freeFrom: "2000.00", cityName: "Київ" },
    pickupPoints: [makePickupPoint()],
    paymentMatrix: {
      NOVA_POSHTA: ["ON_DELIVERY", "ONLINE", "INSTALLMENTS"],
      PICKUP: ["ON_DELIVERY", "ONLINE", "INSTALLMENTS"],
      COURIER: ["ON_DELIVERY", "ONLINE", "INSTALLMENTS"],
      OTHER: ["ON_DELIVERY"],
    },
    ...overrides,
  };
}

/**
 * Build a customer-facing return request (TASK-1962) — the public projection,
 * so no operator notes, actors or repair notes. Override any field per-test.
 */
export function makeReturn(
  overrides: Partial<ReturnEntity> = {},
): ReturnEntity {
  return {
    id: "return-1",
    orderId: "order-1",
    status: "REQUESTED",
    reason: null,
    requestedAt: "2026-06-10T10:00:00.000Z",
    resolvedAt: null,
    restockedAt: null,
    updatedAt: "2026-06-10T10:00:00.000Z",
    refundedAmount: null,
    requestedOutcome: null,
    channel: "ACCOUNT",
    decision: null,
    decisionReason: null,
    decidedAt: null,
    decisionLegacy: false,
    repairSteps: [],
    items: [
      {
        id: "return-item-1",
        orderItemId: "item-1",
        quantity: 1,
        productName: "iPhone 15 Pro Case — Clear",
        price: "499.00",
      },
    ],
    ...overrides,
  };
}

export const handlers = [
  // Cart read — a populated guest cart by default.
  http.get("*/api/cart", () => HttpResponse.json(makeCart())),

  // Current-user profile — a populated UA profile by default.
  http.get("*/api/users/me", () => HttpResponse.json(makeUser())),

  // Telegram order notifications (TASK-679) — bot available, nothing
  // connected, for the account and for a guest order. Override per-test.
  http.get("*/api/users/me/notifications/telegram", () =>
    HttpResponse.json({
      data: { available: true, connected: false, botUsername: "casestore_bot" },
    }),
  ),
  http.get("*/api/orders/guest/:token/notifications/telegram", () =>
    HttpResponse.json({
      data: { available: true, connected: false, botUsername: "casestore_bot" },
    }),
  ),

  // Nova Poshta delivery proxy (TASK-080) — sensible defaults; override per-test.
  http.get("*/api/delivery/cities", () =>
    HttpResponse.json({ data: [makeCity()] }),
  ),
  http.get("*/api/delivery/warehouses", () =>
    HttpResponse.json({ data: [makeWarehouse()] }),
  ),
  http.get("*/api/delivery/estimate", () =>
    HttpResponse.json({ data: { cost: "60.00", etaDays: 2 } }),
  ),
  // Delivery methods (TASK-646) — the full offer; override per-test.
  http.get("*/api/delivery/methods", () =>
    HttpResponse.json({ data: makeDeliveryMethods() }),
  ),

  // Cart mutations — echo a minimal success envelope; tests assert the call,
  // and components refetch the cart afterwards.
  // Add-on selection (TASK-174) — echo the cart; tests assert the call and the
  // optimistic patch, and the component refetches afterwards.
  http.post("*/api/cart/items/:itemId/addons/:addonServiceId", () =>
    HttpResponse.json(makeCart()),
  ),
  http.delete("*/api/cart/items/:itemId/addons/:addonServiceId", () =>
    HttpResponse.json(makeCart()),
  ),
  http.patch("*/api/cart/items/:itemId", () => HttpResponse.json(makeCart())),
  http.delete("*/api/cart/items/:itemId", () =>
    HttpResponse.json(makeCart([])),
  ),
  http.delete("*/api/cart", () => HttpResponse.json(makeCart([]))),
  http.post("*/api/cart/items", () =>
    HttpResponse.json(makeCart(), { status: 201 }),
  ),

  // Orders — create returns a minimal order envelope.
  http.post("*/api/orders", () =>
    HttpResponse.json(
      { data: { id: "order-1", status: "PENDING" } },
      { status: 201 },
    ),
  ),

  // Order cancel — returns the order with the new CANCELLED status.
  http.patch("*/api/orders/:orderId/cancel", () =>
    HttpResponse.json(makeOrder({ status: "CANCELLED" })),
  ),

  // Auth — login/register return a token envelope.
  http.post("*/api/auth/login", () =>
    HttpResponse.json({ data: { accessToken: "test.access.token" } }),
  ),
  http.post("*/api/auth/register", () =>
    HttpResponse.json(
      { data: { accessToken: "test.access.token" } },
      { status: 201 },
    ),
  ),
  http.post("*/api/auth/refresh", () =>
    HttpResponse.json({ data: {} }, { status: 401 }),
  ),

  // TASK-2010 — the account in checkout. Defaults: the address has no account,
  // the «Задайте пароль» link works with nothing to claim, the one-click
  // account signs in, and a guest's promo preview prices the cart cookie with
  // `requiresAccount`. Override per-test for the 409 / 400 / 403 branches.
  http.post("*/api/auth/checkout/email-status", () =>
    HttpResponse.json({ data: { hasAccount: false } }),
  ),
  http.post("*/api/auth/account-setup/confirm", () =>
    HttpResponse.json({
      data: { accessToken: "test.access.token", claimedOrders: 0 },
    }),
  ),
  http.post("*/api/orders/guest/:token/account", () =>
    HttpResponse.json(
      { data: { accessToken: "test.access.token" } },
      { status: 201 },
    ),
  ),
  http.post("*/api/auth/email/verify/confirm", () =>
    HttpResponse.json({
      data: { message: "Email address verified.", claimedOrders: 0 },
    }),
  ),
  http.post("*/api/cart/discount/preview", () =>
    HttpResponse.json({
      data: {
        code: "WELCOME10",
        type: "PERCENT",
        amount: "49.90",
        newTotal: "449.10",
        requiresAccount: true,
      },
    }),
  ),

  // Password reset — request always succeeds with a generic message
  // (existence-hiding); confirm succeeds by default. Override per-test.
  http.post("*/api/auth/password-reset/request", () =>
    HttpResponse.json({ data: { message: "ok" } }),
  ),
  http.post("*/api/auth/password-reset/confirm", () =>
    HttpResponse.json({ data: { message: "ok" } }),
  ),

  // CSRF token fetched lazily by the axios instance before guest mutations.
  http.get("*/api/csrf-token", () =>
    HttpResponse.json({ data: { csrfToken: "test-csrf" } }),
  ),

  // Contact message submission — succeeds by default; override per-test for the
  // rate-limit / error path.
  http.post("*/api/contact", () =>
    HttpResponse.json({ data: { id: "contact-1" } }, { status: 201 }),
  ),

  // The caller's own review of a product (TASK-446). Defaults to "none", which
  // is the shape every suite that merely MOUNTS the PDP wants: the submit form
  // asks for this the moment an authenticated user sees it, and with
  // `onUnhandledRequest: "error"` an unhandled call fails the whole suite.
  // Tests about editing an existing review override it with `server.use(...)`.
  http.get("*/api/products/:productId/reviews/mine", () =>
    HttpResponse.json({ data: null }),
  ),

  // The caller's returns across all orders (TASK-608). The order history asks
  // for it on every mount; "no returns" is the shape every suite that merely
  // renders the history wants. Status tests override it with `server.use(...)`.
  http.get("*/api/returns", () => HttpResponse.json({ data: [] })),

  // One order's returns (TASK-1962). The account order detail and the
  // confirmation page show the order's return history on every mount; "no
  // returns" is what every suite that merely renders those pages wants.
  http.get("*/api/orders/:orderId/returns", () =>
    HttpResponse.json({ data: [] }),
  ),

  // A guest order's returns, by its access token (TASK-1965). The guest order
  // page shows the return history on every visit; "no returns" is what every
  // suite that merely renders that page wants.
  http.get("*/api/orders/guest/:token/returns", () =>
    HttpResponse.json({ data: [] }),
  ),

  // The visitor's wishlist (TASK-531). Every `ProductCard` mounts a
  // `WishlistToggleButton`, which asks for it — without a default each suite
  // that merely renders a card logged one "[MSW] intercepted a request without
  // a matching request handler" per card. "Empty wishlist" is the shape those
  // suites want; wishlist tests override it with `server.use(...)`.
  http.get("*/api/wishlist", () =>
    HttpResponse.json({
      data: {
        id: "wishlist-1",
        userId: null,
        items: [],
        itemCount: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    }),
  ),
];
