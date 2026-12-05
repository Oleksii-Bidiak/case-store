import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  MoneyEntryKind,
  OrderStatus,
  PaymentStatus,
  PaymentMethod,
  PaymentAttemptStatus,
  OrderHistoryChangeType,
  OrderHistoryNote,
  OrderRefusalReason,
  Prisma,
} from '@prisma/client';
import { PENDING_STALE_HOURS } from '../dashboard/dashboard.types';
import { OrderRepository } from './order.repository';
import { OrderLinesRefusedException } from './order.errors';
import type { OrderMoneyRepository } from './order-money.repository';
import { PrismaService } from '../prisma';
import {
  CacheService,
  productDetailIdKey,
  productDetailSlugKey,
  PRODUCT_LIST_PREFIX,
} from '../cache';
import { ProductIndexer } from '../search/product-indexer';
import type { CreateOrderParams } from './order.types';
import type { CartWithItems } from '../cart/cart.repository';
import { returnStock, takeStock } from './stock-counter';

// TASK-2704: every stock write goes through the raw-SQL helpers, which leave the product's
// edit version alone. Their SQL is pinned in stock-counter.spec.ts; here they are seams.
jest.mock('./stock-counter');
const takeStockMock = jest.mocked(takeStock);
const returnStockMock = jest.mocked(returnStock);

// ─── CacheService mock ────────────────────────────────────────────────────────

const cacheMock = {
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue(undefined),
  del: jest.fn().mockResolvedValue(undefined),
  delByPrefix: jest.fn().mockResolvedValue(undefined),
};

// ─── ProductIndexer mock (TASK-417: stock movement must refresh `inStock`) ────

const productIndexerMock = {
  index: jest.fn().mockResolvedValue(undefined),
  remove: jest.fn().mockResolvedValue(undefined),
};

// ─── OrderMoneyRepository mock (TASK-1500 / TASK-2047, R2 A2) ─────────────────

const moneyMock = {
  lockOrder: jest.fn(),
  findProviderEntry: jest.fn(),
  insertEntry: jest.fn(),
  recompute: jest.fn(),
  confirmOldestRequestedRefund: jest.fn(),
  findOldestRequestedRefund: jest.fn(),
  syncAttemptStatus: jest.fn(),
  paymentProviderTotals: jest.fn(),
  // TASK-2048: what the original still holds when its money moves to a copy.
  totalsFromLedger: jest.fn(),
};

// ─── Prisma mock ────────────────────────────────────────────────────────────

const makeTx = () => ({
  order: {
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    findUniqueOrThrow: jest.fn(),
  },
  // TASK-2521: createFromCart clears exactly the lines it read and checks the
  // count. By default every requested line is still there (no concurrent order).
  cartItem: {
    deleteMany: jest.fn(({ where }: { where: { id?: { in: string[] } } }) =>
      Promise.resolve({ count: where.id?.in.length ?? 0 }),
    ),
  },
  // TASK-627: the lines a released reservation gives back / a late payment re-takes.
  orderItem: {
    findMany: jest.fn(),
  },
  // TASK-330: the payment attempt is settled in the same transaction as the order.
  payment: {
    update: jest.fn(),
    // Review R3: a live attempt blocks a re-price of the delivery.
    count: jest.fn().mockResolvedValue(0),
  },
  // TASK-251: history rows are written inside every mutation transaction.
  orderStatusHistory: {
    create: jest.fn(),
  },
  // TASK-771: cancel releases the promo redemption, revive re-claims it.
  discountRedemption: {
    findUnique: jest.fn(),
    deleteMany: jest.fn(),
    count: jest.fn(),
    create: jest.fn(),
  },
  discount: {
    findUnique: jest.fn(),
  },
  // TASK-2656: the promo counter writes are raw SQL (they leave `updated_at` alone).
  $executeRaw: jest.fn().mockResolvedValue(1),
});

const prismaMock = {
  $transaction: jest.fn(),
  order: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
    update: jest.fn(),
    // TASK-485: claiming guest orders onto a freshly-verified account.
    updateMany: jest.fn(),
    // TASK-786: the admin details write re-reads the row it just wrote.
    findUniqueOrThrow: jest.fn(),
    // TASK-648: the delivery-method facet counts.
    groupBy: jest.fn(),
  },
  // TASK-251: history read path.
  orderStatusHistory: {
    findMany: jest.fn(),
    // TASK-620: who set the REFUNDED mark a correction would lift.
    findFirst: jest.fn(),
  },
  // TASK-1975: the history timeline names the accounts behind `changedBy`.
  user: {
    findMany: jest.fn(),
  },
  // TASK-771: the revive's cap check compares against a field reference.
  discount: {
    fields: { maxRedemptions: { name: 'maxRedemptions', modelName: 'Discount' } },
  },
};

// ─── Test data ──────────────────────────────────────────────────────────────

const firstItem: CartWithItems['items'][number] = {
  id: 'cart-item-1',
  productId: 'product-uuid-1',
  quantity: 2,
  createdAt: new Date(),
  updatedAt: new Date(),
  addons: [],
  product: {
    id: 'product-uuid-1',
    name: 'iPhone 15 Pro Case',
    slug: 'iphone-15-pro-case',
    price: { toString: () => '29.99' },
    compareAtPrice: null,
    stock: 50,
    isActive: true,
    categoryId: 'category-uuid-1',
    category: { isActive: true, ancestorsActive: true },
    images: [],
  },
};

const secondItem: CartWithItems['items'][number] = {
  id: 'cart-item-2',
  productId: 'product-uuid-2',
  quantity: 1,
  createdAt: new Date(),
  updatedAt: new Date(),
  addons: [],
  product: {
    id: 'product-uuid-2',
    name: 'Screen Protector',
    slug: 'screen-protector',
    price: { toString: () => '9.99' },
    compareAtPrice: null,
    stock: 30,
    isActive: true,
    categoryId: 'category-uuid-1',
    category: { isActive: true, ancestorsActive: true },
    images: [],
  },
};

const baseParams: CreateOrderParams = {
  userId: 'user-uuid-1',
  cartId: 'cart-uuid-1',
  cartItems: [firstItem, secondItem],
  shippingAddress: {
    firstName: 'Olena',
    lastName: 'Shevchenko',
    phone: '+380501234567',
    address1: 'Нова Пошта, відділення №12',
    city: 'Kyiv',
    country: 'UA',
  },
  // TASK-643: the service always resolves a method; a free-text address is OTHER.
  deliveryMethod: 'OTHER',
};

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('OrderRepository', () => {
  let repository: OrderRepository;

  beforeEach(() => {
    jest.clearAllMocks();
    // Reset, not clear: a test's "stock is short" must not leak into the next one.
    takeStockMock.mockReset().mockResolvedValue(1);
    returnStockMock.mockReset().mockResolvedValue(undefined);
    cacheMock.get.mockResolvedValue(null);
    cacheMock.set.mockResolvedValue(undefined);
    cacheMock.del.mockResolvedValue(undefined);
    cacheMock.delByPrefix.mockResolvedValue(undefined);
    productIndexerMock.index.mockResolvedValue(undefined);
    repository = new OrderRepository(
      prismaMock as unknown as PrismaService,
      cacheMock as unknown as CacheService,
      productIndexerMock as unknown as ProductIndexer,
      moneyMock as unknown as OrderMoneyRepository,
    );
  });

  // ─── createFromCart — stock decrement guard (CRITICAL / TASK-053) ──────────

  describe('createFromCart — stock decrement', () => {
    it('decrements stock with a conditional WHERE stock >= quantity for each position', async () => {
      const tx = makeTx();
      tx.order.create.mockResolvedValue({ id: 'order-1', items: [] });
      takeStockMock.mockResolvedValue(1);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));

      await repository.createFromCart(baseParams);

      // Every ordered position is decremented on its own product row.
      expect(takeStockMock).toHaveBeenCalledTimes(2);
      expect(takeStockMock).toHaveBeenCalledWith(tx, 'product-uuid-1', 2);
    });

    // ── The guest link's two columns move together (review of plan 180) ───────
    // `rotateAccessToken`'s docblock states the invariant: a path that writes the
    // hash without the issue time produces either an eternal link or a stillborn
    // one, because the TTL is counted from `accessTokenIssuedAt`. This path used
    // to be that path, and survived only on `getGuestOrder`'s `?? createdAt`
    // fallback — remove that as dead code and every confirmation mail would ship
    // an already-expired link.

    it('stamps the guest link with the moment it was issued, not just its hash', async () => {
      const tx = makeTx();
      tx.order.create.mockResolvedValue({ id: 'order-1', items: [] });
      takeStockMock.mockResolvedValue(1);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));

      await repository.createFromCart({
        ...baseParams,
        userId: null,
        guest: {
          email: 'guest@example.com',
          phone: '+380501234567',
          name: 'Olena',
          accessTokenHash: 'sha256-of-the-raw-token',
        },
      } as CreateOrderParams);

      const data = tx.order.create.mock.calls[0][0].data;
      expect(data.accessTokenHash).toBe('sha256-of-the-raw-token');
      expect(data.accessTokenIssuedAt).toBeInstanceOf(Date);
    });

    it('throws ConflictException and aborts when no stock row is affected (oversell guard)', async () => {
      const tx = makeTx();
      tx.order.create.mockResolvedValue({ id: 'order-1', items: [] });
      // Stock was consumed by a racing order: the conditional update affects 0 rows.
      takeStockMock.mockResolvedValue(0);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));

      // TASK-2442: the coded refusal, with the line the race emptied.
      await expect(repository.createFromCart(baseParams)).rejects.toMatchObject({
        status: 409,
        lines: [expect.objectContaining({ reason: 'INSUFFICIENT_STOCK' })],
      });
    });

    // ── TASK-103-F: in-transaction afterCreate hook (mail-outbox enqueue seam) ──
    it('invokes the afterCreate hook inside the transaction with the tx client and created order', async () => {
      const tx = makeTx();
      const created = { id: 'order-1', items: [] };
      tx.order.create.mockResolvedValue(created);
      takeStockMock.mockResolvedValue(1);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      const afterCreate = jest.fn().mockResolvedValue(undefined);

      await repository.createFromCart(baseParams, afterCreate);

      expect(afterCreate).toHaveBeenCalledTimes(1);
      // Receives the SAME tx client used for the order write, plus the order.
      expect(afterCreate).toHaveBeenCalledWith(tx, created);
    });

    it('rolls the order back when the afterCreate hook throws (atomic outbox write)', async () => {
      const tx = makeTx();
      tx.order.create.mockResolvedValue({ id: 'order-1', items: [] });
      takeStockMock.mockResolvedValue(1);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      const afterCreate = jest.fn().mockRejectedValue(new Error('outbox write failed'));

      await expect(repository.createFromCart(baseParams, afterCreate)).rejects.toThrow(
        'outbox write failed',
      );
    });

    // ── TASK-251: initial status-history row inside the order transaction ──
    it('writes an initial null→PENDING system-authored history row in the same transaction', async () => {
      const tx = makeTx();
      tx.order.create.mockResolvedValue({ id: 'order-1', items: [] });
      takeStockMock.mockResolvedValue(1);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));

      await repository.createFromCart(baseParams);

      // The order's birth record: fromStatus null, toStatus PENDING, no actor.
      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-1',
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus: null,
          toStatus: OrderStatus.PENDING,
          changedBy: null,
        },
      });
    });
  });

  // ─── createFromCart — at most one order per cart (TASK-2521) ───────────────

  describe('createFromCart — at most one order per cart (TASK-2521)', () => {
    it('throws CART_ALREADY_ORDERED and writes nothing when a read line is already gone', async () => {
      const tx = makeTx();
      // A concurrent request ordered the cart: one of the two read lines is left.
      tx.cartItem.deleteMany.mockResolvedValue({ count: 1 });
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      const account = { create: jest.fn() };
      const afterCreate = jest.fn();

      const attempt = repository.createFromCart({ ...baseParams, account }, afterCreate);

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toMatchObject({
        response: { error: 'CART_ALREADY_ORDERED' },
      });
      // The guard is the first statement: nothing after it ran.
      expect(account.create).not.toHaveBeenCalled();
      expect(tx.order.create).not.toHaveBeenCalled();
      expect(takeStockMock).not.toHaveBeenCalled();
      expect(afterCreate).not.toHaveBeenCalled();
    });
  });

  // ─── createFromCart — checkout sign-up (TASK-2010) ─────────────────────────
  // The account is written INSIDE the order transaction, before the order, and
  // the order is written for it — so a failed checkout leaves no account behind.

  describe('createFromCart — checkout sign-up (TASK-2010)', () => {
    const arrange = () => {
      const tx = makeTx();
      tx.order.create.mockResolvedValue({ id: 'order-1', userId: 'user-new', items: [] });
      takeStockMock.mockResolvedValue(1);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      return tx;
    };

    it('creates the account first, through the order tx, and writes the order for it', async () => {
      const tx = arrange();
      const create = jest.fn().mockResolvedValue('user-new');

      await repository.createFromCart({ ...baseParams, userId: null, account: { create } });

      expect(create).toHaveBeenCalledWith(tx);
      expect(tx.order.create.mock.calls[0][0].data.userId).toBe('user-new');
      expect(create.mock.invocationCallOrder[0]).toBeLessThan(
        tx.order.create.mock.invocationCallOrder[0],
      );
    });

    it('hands the redeem closure the order owner — the new account', async () => {
      const tx = arrange();
      const redeem = jest.fn();

      await repository.createFromCart({
        ...baseParams,
        userId: null,
        account: { create: jest.fn().mockResolvedValue('user-new') },
        discount: { amount: '5.00', code: 'SAVE5', redeem },
      });

      expect(redeem).toHaveBeenCalledWith('order-1', tx, 'user-new');
    });

    it('hands an account order its own user id as the owner', async () => {
      const tx = arrange();
      const redeem = jest.fn();

      await repository.createFromCart({
        ...baseParams,
        discount: { amount: '5.00', code: 'SAVE5', redeem },
      });

      expect(redeem).toHaveBeenCalledWith('order-1', tx, baseParams.userId);
    });

    it('lets an oversell roll the account back with the order (it throws out of the tx)', async () => {
      const tx = arrange();
      takeStockMock.mockResolvedValue(0);
      const create = jest.fn().mockResolvedValue('user-new');

      await expect(
        repository.createFromCart({ ...baseParams, userId: null, account: { create } }),
      ).rejects.toThrow(OrderLinesRefusedException);
      // Proven against a real Postgres in test/order-create-from-cart.int-spec.ts.
      expect(create).toHaveBeenCalledWith(tx);
    });
  });

  // ─── assignGuestOrderToNewAccount (TASK-2010, the one-click account) ────────

  describe('assignGuestOrderToNewAccount', () => {
    it('creates the account and attaches the still-unowned order in one transaction', async () => {
      const tx = makeTx();
      tx.order.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      const create = jest.fn().mockResolvedValue('user-new');
      const afterAssign = jest.fn();

      await expect(
        repository.assignGuestOrderToNewAccount('order-1', { create }, afterAssign),
      ).resolves.toBe('user-new');

      expect(create).toHaveBeenCalledWith(tx);
      // `userId: null` in the WHERE: an order claimed in between is not re-pointed.
      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', userId: null, deletedAt: null },
        data: { userId: 'user-new' },
      });
      expect(afterAssign).toHaveBeenCalledWith(tx, 'user-new');
    });

    it('rolls everything back with a 404 when the order was claimed meanwhile', async () => {
      const tx = makeTx();
      tx.order.updateMany.mockResolvedValue({ count: 0 });
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      const afterAssign = jest.fn();

      await expect(
        repository.assignGuestOrderToNewAccount(
          'order-1',
          { create: jest.fn().mockResolvedValue('user-new') },
          afterAssign,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(afterAssign).not.toHaveBeenCalled();
    });
  });

  // ─── createFromCart — price snapshot & subtotal (TASK-057 / TASK-058) ──────

  describe('createFromCart — price snapshot & subtotal', () => {
    it('snapshots unit prices, derives the subtotal/total from those rows, and clears the cart', async () => {
      const tx = makeTx();
      tx.order.create.mockResolvedValue({ id: 'order-1', items: [] });
      takeStockMock.mockResolvedValue(1);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));

      await repository.createFromCart(baseParams);

      const { data } = tx.order.create.mock.calls[0][0] as {
        data: {
          subtotal: { toString(): string };
          total: { toString(): string };
          items: { create: Array<{ productId: string; price: { toString(): string } }> };
        };
      };

      // Each line snapshots its position's price.
      expect(data.items.create[0].price.toString()).toBe('29.99');
      expect(data.items.create[1].price.toString()).toBe('9.99');

      // subtotal = 2 × 29.99 + 1 × 9.99 = 69.97; total mirrors subtotal in the MVP.
      expect(data.subtotal.toString()).toBe('69.97');
      expect(data.total.toString()).toBe('69.97');

      // Exactly the lines that were read are cleared, so the cart is ordered once.
      expect(tx.cartItem.deleteMany).toHaveBeenCalledWith({
        where: { cartId: 'cart-uuid-1', id: { in: ['cart-item-1', 'cart-item-2'] } },
      });
    });

    it('zero-pads sub-dollar cents without float drift', async () => {
      const tx = makeTx();
      tx.order.create.mockResolvedValue({ id: 'order-1', items: [] });
      takeStockMock.mockResolvedValue(1);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));

      // Single line at 9.05 → 905 cents → "9.05" (exercises the pad branch).
      const params: CreateOrderParams = {
        ...baseParams,
        cartItems: [
          {
            ...secondItem,
            quantity: 1,
            product: { ...secondItem.product, price: { toString: () => '9.05' } as never },
          },
        ],
      };

      await repository.createFromCart(params);

      const { data } = tx.order.create.mock.calls[0][0] as {
        data: { subtotal: { toString(): string } };
      };
      expect(data.subtotal.toString()).toBe('9.05');
    });
  });

  // ─── createFromCart — add-on snapshots & the discount invariant (TASK-174) ──
  //
  // Plan 150 cases 22–24. The hard invariant under test:
  //   total = subtotal + shipping + addonsTotal - discount
  // with `discount` computed and clamped against `subtotal` ALONE — a coupon can
  // never reduce what an add-on contributes to the payable total.

  // ─── createFromCart / createManual — delivery method (TASK-643) ─────────────
  // The column defaults to NOVA_POSHTA, so a write that forgets the method books
  // a free-text order as a Nova Poshta parcel. The method is always written.

  describe('delivery method (TASK-643)', () => {
    const orderData = (tx: ReturnType<typeof makeTx>) =>
      (tx.order.create.mock.calls[0][0] as { data: Record<string, unknown> }).data;

    const withTx = () => {
      const tx = makeTx();
      tx.order.create.mockResolvedValue({ id: 'order-1', items: [] });
      takeStockMock.mockResolvedValue(1);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      return tx;
    };

    it('createFromCart writes the resolved method', async () => {
      const tx = withTx();

      await repository.createFromCart({ ...baseParams, deliveryMethod: 'COURIER' });

      expect(orderData(tx).deliveryMethod).toBe('COURIER');
      expect(orderData(tx)).not.toHaveProperty('pickupPointId');
    });

    it('createFromCart links the pickup point of a PICKUP order', async () => {
      const tx = withTx();

      await repository.createFromCart({
        ...baseParams,
        deliveryMethod: 'PICKUP',
        pickupPointId: 'point-uuid-1',
        shippingCost: 0,
      });

      expect(orderData(tx)).toMatchObject({
        deliveryMethod: 'PICKUP',
        pickupPointId: 'point-uuid-1',
      });
    });

    // TASK-1022 (fix round): an order whose buyer sent no billing address stores
    // SQL NULL, meaning "same as shipping". Every copy of the shipping snapshot,
    // whole or address fields only, differs from the snapshot itself, so the
    // admin card and the storefront summary rendered a redundant «Платіжна
    // адреса» block. For a PICKUP order that block showed the shop's own address.
    it('createFromCart stores a NULL billingAddress when the buyer sent none', async () => {
      const tx = withTx();

      await repository.createFromCart({
        ...baseParams,
        deliveryMethod: 'PICKUP',
        pickupPointId: 'point-uuid-1',
        shippingAddress: {
          ...baseParams.shippingAddress,
          npCityRef: 'city-ref-1',
          deliveryMethod: 'PICKUP',
          carrier: null,
          shippingCostPending: true,
          pickupPointName: 'Точка',
          pickupPointAddress: 'вул. Хрещатик, 1',
        },
      });

      expect(orderData(tx).billingAddress).toBe(Prisma.DbNull);
    });

    it('createFromCart keeps an explicit billing address as sent', async () => {
      const tx = withTx();
      const billing = {
        firstName: 'Олена',
        lastName: 'Коваль',
        phone: '+380671112233',
        address1: 'вул. Городоцька, 5',
        city: 'Львів',
      };

      await repository.createFromCart({ ...baseParams, billingAddress: billing as never });

      expect(orderData(tx).billingAddress).toEqual(billing);
    });

    it('createManual stores a NULL billingAddress when none was sent', async () => {
      const tx = withTx();

      await repository.createManual(
        {
          userId: 'user-uuid-1',
          items: [{ productId: 'product-uuid-1', quantity: 1, price: '10.00', name: 'Case' }],
          shippingAddress: {
            ...baseParams.shippingAddress,
            npCityRef: 'city-ref-1',
            npWarehouseRef: 'wh-ref-1',
          } as never,
          deliveryMethod: 'NOVA_POSHTA',
        },
        'admin-uuid-1',
      );

      expect(orderData(tx).billingAddress).toBe(Prisma.DbNull);
    });

    it('createManual keeps an explicit billing address as sent', async () => {
      const tx = withTx();
      const billing = {
        firstName: 'Олена',
        lastName: 'Коваль',
        city: 'Львів',
        address1: 'вул. Городоцька, 5',
      };

      await repository.createManual(
        {
          userId: 'user-uuid-1',
          items: [{ productId: 'product-uuid-1', quantity: 1, price: '10.00', name: 'Case' }],
          shippingAddress: baseParams.shippingAddress as never,
          billingAddress: billing as never,
          deliveryMethod: 'NOVA_POSHTA',
        },
        'admin-uuid-1',
      );

      expect(orderData(tx).billingAddress).toEqual(billing);
    });

    it('createManual writes the method it is given', async () => {
      const tx = withTx();

      await repository.createManual(
        {
          userId: 'user-uuid-1',
          items: [{ productId: 'product-uuid-1', quantity: 1, price: '10.00', name: 'Case' }],
          shippingAddress: baseParams.shippingAddress as never,
          deliveryMethod: 'OTHER',
        },
        'admin-uuid-1',
      );

      expect(orderData(tx).deliveryMethod).toBe('OTHER');
    });

    // TASK-1973 / TASK-1019: the point of a pickup phone order, and an agreed
    // OTHER cost that the buyer owes with the goods.
    it('createManual writes the pickup point and puts the shipping cost into the total', async () => {
      const tx = withTx();

      await repository.createManual(
        {
          userId: 'user-uuid-1',
          items: [{ productId: 'product-uuid-1', quantity: 1, price: '10.00', name: 'Case' }],
          shippingAddress: baseParams.shippingAddress as never,
          deliveryMethod: 'PICKUP',
          pickupPointId: 'point-uuid-1',
          shippingCost: 150,
        },
        'admin-uuid-1',
      );

      const data = orderData(tx) as unknown as Record<string, { toString(): string } | number>;
      expect(data.pickupPointId).toBe('point-uuid-1');
      expect(data.shippingCost.toString()).toBe('150');
      expect(data.total.toString()).toBe('160');
      expect(data.balanceKop).toBe(16000);
    });
  });

  describe('createFromCart — add-on snapshots (TASK-174)', () => {
    const arrangeTx = () => {
      const tx = makeTx();
      tx.order.create.mockResolvedValue({ id: 'order-1', items: [] });
      takeStockMock.mockResolvedValue(1);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      return tx;
    };

    const createdData = (tx: ReturnType<typeof makeTx>) =>
      (
        tx.order.create.mock.calls[0][0] as {
          data: {
            subtotal: { toString(): string };
            discount: { toString(): string };
            shippingCost: { toString(): string };
            addonsTotal: { toString(): string };
            total: { toString(): string };
            items: {
              create: Array<{
                productId: string;
                addons?: { create: Array<{ name: string; price: { toString(): string } }> };
              }>;
            };
          };
        }
      ).data;

    it('case 22 — freezes the selected add-on onto its line and folds it into addonsTotal/total', async () => {
      const tx = arrangeTx();

      await repository.createFromCart({
        ...baseParams,
        shippingCost: 10,
        addonsByCartItemId: new Map([
          ['cart-item-1', [{ addonServiceId: 'svc-warranty', name: 'Warranty', price: '499.00' }]],
        ]),
      });

      const data = createdData(tx);

      // The add-on is snapshotted on line 1 only — line 2 has none.
      expect(data.items.create[0].addons?.create).toEqual([
        { addonServiceId: 'svc-warranty', name: 'Warranty', price: expect.anything() },
      ]);
      expect(data.items.create[0].addons?.create[0].price.toString()).toBe('499');
      expect(data.items.create[1].addons).toBeUndefined();

      // subtotal 69.97 + shipping 10 + addons 499 - discount 0
      expect(data.subtotal.toString()).toBe('69.97');
      expect(data.addonsTotal.toString()).toBe('499');
      expect(data.total.toString()).toBe('578.97');
    });

    it('charges an add-on FLAT — line quantity 2 does not double it', async () => {
      const tx = arrangeTx();

      await repository.createFromCart({
        ...baseParams,
        addonsByCartItemId: new Map([
          [
            'cart-item-1', // this line has quantity 2
            [{ addonServiceId: 'svc-warranty', name: 'Warranty', price: '499.00' }],
          ],
        ]),
      });

      expect(createdData(tx).addonsTotal.toString()).toBe('499');
    });

    it('sums add-ons across several lines with integer-cents arithmetic (no float drift)', async () => {
      const tx = arrangeTx();

      await repository.createFromCart({
        ...baseParams,
        addonsByCartItemId: new Map([
          [
            'cart-item-1',
            [
              { addonServiceId: 'svc-a', name: 'A', price: '0.10' },
              { addonServiceId: 'svc-b', name: 'B', price: '0.20' },
            ],
          ],
          ['cart-item-2', [{ addonServiceId: 'svc-c', name: 'C', price: '0.05' }]],
        ]),
      });

      expect(createdData(tx).addonsTotal.toString()).toBe('0.35');
    });

    it('writes addonsTotal 0 and no addon rows when nothing was selected', async () => {
      const tx = arrangeTx();

      await repository.createFromCart(baseParams);

      const data = createdData(tx);
      expect(data.addonsTotal.toString()).toBe('0');
      expect(data.items.create[0].addons).toBeUndefined();
      expect(data.total.toString()).toBe('69.97'); // unchanged from the pre-TASK-174 behaviour
    });

    it('case 24 — HARD INVARIANT: the discount is clamped to the SUBTOTAL, never reduced by add-ons', async () => {
      const redeem = jest.fn();

      // Run the SAME cart + SAME coupon twice: once with no add-on, once with a
      // large one. The discount amount must be byte-identical in both — only the
      // add-on's contribution to `total` may differ.
      const withoutAddons = arrangeTx();
      await repository.createFromCart({
        ...baseParams,
        discount: { amount: '20.00', code: 'SAVE20', redeem },
      });
      const plain = createdData(withoutAddons);

      const withAddons = arrangeTx();
      await repository.createFromCart({
        ...baseParams,
        discount: { amount: '20.00', code: 'SAVE20', redeem },
        addonsByCartItemId: new Map([
          [
            'cart-item-1',
            [{ addonServiceId: 'svc-insurance', name: 'Insurance', price: '899.00' }],
          ],
        ]),
      });
      const withAddon = createdData(withAddons);

      // The discount did NOT grow because the cart got more expensive via add-ons.
      expect(plain.discount.toString()).toBe('20');
      expect(withAddon.discount.toString()).toBe('20');
      expect(withAddon.subtotal.toString()).toBe(plain.subtotal.toString());

      // total = subtotal + shipping + addonsTotal - discount
      expect(plain.total.toString()).toBe('49.97'); // 69.97 + 0 + 0 - 20
      expect(withAddon.total.toString()).toBe('948.97'); // 69.97 + 0 + 899 - 20

      // The add-on's full price reached the total, undiscounted: the delta between
      // the two totals is EXACTLY the add-on price.
      expect(Number(withAddon.total.toString()) - Number(plain.total.toString())).toBeCloseTo(
        899,
        2,
      );
    });
  });

  // ─── cancelAndRestock — release reserved stock (WARNING / TASK-054) ────────

  describe('cancelAndRestock', () => {
    /**
     * `won` = whether this transaction's conditional cancel claimed the order.
     * TASK-315 made that conditional updateMany the arbiter between two racing
     * cancels; a loser must return without incrementing any stock.
     */
    const seedCancelTx = ({ won = true }: { won?: boolean } = {}) => {
      const tx = makeTx();
      tx.order.findUniqueOrThrow
        .mockResolvedValueOnce({
          id: 'order-1',
          status: OrderStatus.PROCESSING,
          items: [
            { productId: 'product-uuid-1', quantity: 2 },
            { productId: 'product-uuid-2', quantity: 1 },
          ],
        })
        // Re-read after the flip, to return the updated order with its includes.
        .mockResolvedValue({
          id: 'order-1',
          status: OrderStatus.CANCELLED,
          items: [],
        });
      tx.order.updateMany.mockResolvedValue({ count: won ? 1 : 0 });
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      return tx;
    };

    it('increments stock for each position and sets the order to CANCELLED', async () => {
      const tx = seedCancelTx();

      await repository.cancelAndRestock('order-1', 'admin-uuid-1');

      // Every position on the order is restocked.
      expect(returnStockMock).toHaveBeenCalledTimes(2);
      expect(returnStockMock).toHaveBeenCalledWith(tx, 'product-uuid-1', 2);
      // TASK-228: the restock is stamped so a later revive re-reserves.
      // TASK-315: guarded on restockedAt IS NULL, so it can only ever fire once.
      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', restockedAt: null },
        data: { status: OrderStatus.CANCELLED, restockedAt: expect.any(Date) },
      });
    });

    // The regression this guard exists for: a losing concurrent cancel must not
    // credit stock back a second time. The integration suite proves it against a
    // real Postgres; this proves the code path takes the early exit.
    it('touches no stock when a concurrent cancel already claimed the order', async () => {
      const tx = seedCancelTx({ won: false });

      await expect(repository.cancelAndRestock('order-1', 'admin-uuid-1')).rejects.toThrow(
        ConflictException,
      );

      expect(returnStockMock).not.toHaveBeenCalled();
      expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
    });

    // ── TASK-251: history row uses the pre-cancel status as fromStatus ──
    it('writes a STATUS history row (order.status → CANCELLED) in the same transaction', async () => {
      const tx = seedCancelTx();

      await repository.cancelAndRestock('order-1', 'admin-uuid-1');

      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-1',
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus: OrderStatus.PROCESSING,
          toStatus: OrderStatus.CANCELLED,
          changedBy: 'admin-uuid-1',
        },
      });
    });

    it('threads a null changedBy through for system-authored cancels', async () => {
      const tx = seedCancelTx();

      await repository.cancelAndRestock('order-1', null);

      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ changedBy: null }) }),
      );
    });

    // ── TASK-627: cancelling a live order whose hold was already released ──
    // ORDER_RESERVATION_EXPIRY=release leaves PENDING orders with `restockedAt`
    // set. Their stock is already back, so the cancel must credit NOTHING — but it
    // must still happen (the customer's own cancel used to answer 409 «already
    // returned») and still give the promo slot back.
    describe('an order whose hold was released (TASK-627)', () => {
      const seedReleasedTx = ({ won = true }: { won?: boolean } = {}) => {
        const tx = seedCancelTx();
        tx.order.updateMany
          .mockReset()
          // The held-stock arbiter matches nothing: restockedAt is already set…
          .mockResolvedValueOnce({ count: 0 })
          // …the released-hold arbiter decides.
          .mockResolvedValueOnce({ count: won ? 1 : 0 });
        return tx;
      };

      it('cancels it without crediting any stock', async () => {
        const tx = seedReleasedTx();

        await repository.cancelAndRestock('order-1', 'user-uuid-1');

        expect(tx.order.updateMany).toHaveBeenLastCalledWith({
          where: {
            id: 'order-1',
            restockedAt: { not: null },
            status: { in: [OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING] },
          },
          data: { status: OrderStatus.CANCELLED },
        });
        expect(returnStockMock).not.toHaveBeenCalled();
      });

      it('gives the promo slot back and writes the history row', async () => {
        const tx = seedReleasedTx();
        tx.discountRedemption.findUnique.mockResolvedValue({
          id: 'redemption-1',
          discountId: 'discount-1',
        });
        tx.discountRedemption.deleteMany.mockResolvedValue({ count: 1 });

        await repository.cancelAndRestock('order-1', 'user-uuid-1');

        expect(tx.discountRedemption.deleteMany).toHaveBeenCalled();
        expect(tx.orderStatusHistory.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ toStatus: OrderStatus.CANCELLED }),
          }),
        );
      });

      it('carries the optimistic lock into the released-hold arbiter too', async () => {
        const tx = seedReleasedTx();
        const expectedUpdatedAt = new Date('2026-09-24T10:00:00.000Z');

        await repository.cancelAndRestock('order-1', null, { expectedUpdatedAt });

        expect(tx.order.updateMany).toHaveBeenLastCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ updatedAt: expectedUpdatedAt }),
          }),
        );
      });

      it('still refuses when neither arbiter matches (already cancelled)', async () => {
        const tx = seedReleasedTx({ won: false });

        await expect(repository.cancelAndRestock('order-1', null)).rejects.toThrow(
          ConflictException,
        );
        expect(returnStockMock).not.toHaveBeenCalled();
        expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
      });
    });

    // ── TASK-771: the promo slot goes back together with the stock ──
    describe('promo redemption release (TASK-771)', () => {
      it('deletes the order’s redemption and decrements redeemedCount by the rows deleted', async () => {
        const tx = seedCancelTx();
        tx.discountRedemption.findUnique.mockResolvedValue({
          id: 'redemption-1',
          discountId: 'discount-1',
        });
        tx.discountRedemption.deleteMany.mockResolvedValue({ count: 1 });
        tx.$executeRaw.mockResolvedValue(1);

        await repository.cancelAndRestock('order-1', null);

        expect(tx.discountRedemption.findUnique).toHaveBeenCalledWith({
          where: { orderId: 'order-1' },
          select: { id: true, discountId: true },
        });
        expect(tx.discountRedemption.deleteMany).toHaveBeenCalledWith({
          where: { id: 'redemption-1' },
        });
        // Guarded so a drifted counter can never go negative; raw SQL so it does
        // not move the code's edit version (TASK-2656).
        expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
        const [sql, ...params] = tx.$executeRaw.mock.calls[0] as [
          TemplateStringsArray,
          ...unknown[],
        ];
        expect(sql.join('?')).toMatch(/"redeemed_count" >= \?/);
        expect(sql.join('?')).not.toMatch(/updated_at/);
        expect(params).toEqual([1, 'discount-1', 1]);
      });

      it('does not decrement when no redemption row was actually deleted', async () => {
        const tx = seedCancelTx();
        tx.discountRedemption.findUnique.mockResolvedValue({
          id: 'redemption-1',
          discountId: 'discount-1',
        });
        tx.discountRedemption.deleteMany.mockResolvedValue({ count: 0 });

        await repository.cancelAndRestock('order-1', null);

        expect(tx.$executeRaw).not.toHaveBeenCalled();
      });

      it('touches no discount when the order redeemed no promo code', async () => {
        const tx = seedCancelTx();
        tx.discountRedemption.findUnique.mockResolvedValue(null);

        await repository.cancelAndRestock('order-1', null);

        expect(tx.discountRedemption.findUnique).toHaveBeenCalled();
        expect(tx.discountRedemption.deleteMany).not.toHaveBeenCalled();
        expect(tx.$executeRaw).not.toHaveBeenCalled();
      });

      it('a losing concurrent cancel releases nothing', async () => {
        const tx = seedCancelTx({ won: false });
        tx.discountRedemption.findUnique.mockResolvedValue({
          id: 'redemption-1',
          discountId: 'discount-1',
        });

        await expect(repository.cancelAndRestock('order-1', null)).rejects.toThrow(
          ConflictException,
        );

        expect(tx.discountRedemption.deleteMany).not.toHaveBeenCalled();
        expect(tx.$executeRaw).not.toHaveBeenCalled();
      });
    });
  });

  // ─── reviveAndReserve — re-reserve stock on revive (CRITICAL / TASK-228) ────

  describe('reviveAndReserve', () => {
    const seedTx = () => {
      const tx = makeTx();
      // First read: the order as it stands; last read (after the R2 A4 recompute):
      // the revived order the caches are evicted from.
      tx.order.findUniqueOrThrow
        .mockResolvedValueOnce({
          id: 'order-1',
          status: OrderStatus.CANCELLED,
          items: [
            { productId: 'product-uuid-1', quantity: 2, product: { name: 'iPhone 15 Pro Case' } },
            { productId: 'product-uuid-2', quantity: 1, product: { name: 'Screen Protector' } },
          ],
        })
        .mockResolvedValue({
          id: 'order-1',
          status: OrderStatus.PENDING,
          items: [{ productId: 'product-uuid-1', product: { slug: 'iphone-15-pro-case' } }],
        });
      // TASK-627: the restockedAt arbiter claims the row before any stock moves.
      tx.order.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      return tx;
    };

    // TASK-627: two paths now re-take a released hold — this one and a late
    // payment (applyPaymentOutcome). Each claims the row on `restockedAt IS NOT
    // NULL` before decrementing, so whichever commits second finds nothing to
    // re-take and decrements nothing: the stock is never taken twice.
    it('claims the row on restockedAt IS NOT NULL (and the status it read) before any stock moves', async () => {
      const tx = seedTx();
      takeStockMock.mockResolvedValue(1);

      await repository.reviveAndReserve('order-1', OrderStatus.PENDING, PaymentStatus.PAID, null);

      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', status: OrderStatus.CANCELLED, restockedAt: { not: null } },
        data: { restockedAt: null },
      });
      expect(tx.order.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
        takeStockMock.mock.invocationCallOrder[0],
      );
    });

    it('re-takes nothing when the hold was already re-taken by someone else (409)', async () => {
      const tx = seedTx();
      tx.order.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        repository.reviveAndReserve('order-1', OrderStatus.PENDING, PaymentStatus.PAID, null),
      ).rejects.toThrow(ConflictException);
      expect(takeStockMock).not.toHaveBeenCalled();
      expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
    });

    it('conditionally re-decrements stock per position, sets the new status, and clears restockedAt', async () => {
      const tx = seedTx();
      takeStockMock.mockResolvedValue(1);

      await repository.reviveAndReserve('order-1', OrderStatus.PENDING, PaymentStatus.PAID, null);

      // Same oversell guard as order creation: WHERE stock >= quantity.
      expect(takeStockMock).toHaveBeenCalledTimes(2);
      expect(takeStockMock).toHaveBeenCalledWith(tx, 'product-uuid-1', 2);
      expect(tx.order.update).toHaveBeenCalledWith({
        where: { id: 'order-1' },
        data: {
          status: OrderStatus.PENDING,
          paymentStatus: PaymentStatus.PAID,
          restockedAt: null,
          // TASK-2050: an order that leaves CANCELLED is no longer a refused parcel.
          refusalReason: null,
          refusalNote: null,
        },
      });
      // R2 A4: the balance moves with the status, in the same transaction.
      expect(moneyMock.lockOrder).toHaveBeenCalledWith(tx, 'order-1');
      expect(moneyMock.recompute).toHaveBeenCalledWith(tx, 'order-1', null);
    });

    // TASK-2050: a LIVE order whose hold was released (TASK-627) never had a refusal.
    it('leaves the refusal columns alone when the revived order was not CANCELLED', async () => {
      const tx = makeTx();
      tx.order.findUniqueOrThrow.mockResolvedValue({
        id: 'order-1',
        status: OrderStatus.PENDING,
        items: [],
      });
      tx.order.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));

      await repository.reviveAndReserve('order-1', OrderStatus.CONFIRMED, PaymentStatus.PAID, null);

      expect(tx.order.update).toHaveBeenCalledWith({
        where: { id: 'order-1' },
        data: {
          status: OrderStatus.CONFIRMED,
          paymentStatus: PaymentStatus.PAID,
          restockedAt: null,
        },
      });
    });

    // ── TASK-251: history row uses the pre-revive status (CANCELLED) as fromStatus ──
    it('writes a STATUS history row (order.status → revived status) in the same transaction', async () => {
      const tx = seedTx();
      takeStockMock.mockResolvedValue(1);

      await repository.reviveAndReserve(
        'order-1',
        OrderStatus.PENDING,
        PaymentStatus.PAID,
        'admin-uuid-1',
      );

      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-1',
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus: OrderStatus.CANCELLED,
          toStatus: OrderStatus.PENDING,
          changedBy: 'admin-uuid-1',
        },
      });
    });

    it('throws ConflictException and does not update the order when a position lacks stock', async () => {
      const tx = seedTx();
      // First line reserves fine, second line's stock is gone → whole tx throws.
      takeStockMock.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

      await expect(
        repository.reviveAndReserve('order-1', OrderStatus.PENDING, PaymentStatus.PAID, null),
      ).rejects.toThrow(ConflictException);
      expect(tx.order.update).not.toHaveBeenCalled();
      // Nothing committed → nothing to evict.
      expect(cacheMock.delByPrefix).not.toHaveBeenCalled();
    });

    it('evicts list pages and per-product detail caches after commit', async () => {
      seedTx();
      takeStockMock.mockResolvedValue(1);

      await repository.reviveAndReserve('order-1', OrderStatus.PENDING, PaymentStatus.PAID, null);

      expect(cacheMock.delByPrefix).toHaveBeenCalledWith(PRODUCT_LIST_PREFIX);
      expect(cacheMock.del).toHaveBeenCalledWith(productDetailSlugKey('iphone-15-pro-case'));
      expect(cacheMock.del).toHaveBeenCalledWith(productDetailIdKey('product-uuid-1'));
    });

    // The search index is the third read model derived from `stock`. Since
    // TASK-417 `inStock` is a Meilisearch facet, so a stock movement that skips
    // the reindex leaves `/search?inStock=true` disagreeing with the PDP about
    // the same product.
    it('refreshes the search document of every product whose stock moved', async () => {
      seedTx();
      takeStockMock.mockResolvedValue(1);

      await repository.reviveAndReserve('order-1', OrderStatus.PENDING, PaymentStatus.PAID, null);

      expect(productIndexerMock.index).toHaveBeenCalledWith('product-uuid-1');
    });

    it('does not fail the write when the search engine is unreachable', async () => {
      seedTx();
      takeStockMock.mockResolvedValue(1);
      productIndexerMock.index.mockRejectedValueOnce(new Error('ECONNREFUSED'));

      await expect(
        repository.reviveAndReserve('order-1', OrderStatus.PENDING, PaymentStatus.PAID, null),
      ).resolves.toBeDefined();
    });

    // ── TASK-771: the revive re-claims the promo slot its cancel released ──
    describe('promo redemption re-claim (TASK-771)', () => {
      const seedPromoTx = () => {
        const tx = seedTx();
        // Every read answers with the promo order (mockReset drops seedTx's queue).
        tx.order.findUniqueOrThrow.mockReset().mockResolvedValue({
          id: 'order-1',
          userId: 'user-uuid-1',
          discountCode: 'SPRING10',
          status: OrderStatus.CANCELLED,
          items: [
            { productId: 'product-uuid-1', quantity: 2, product: { name: 'iPhone 15 Pro Case' } },
          ],
        });
        takeStockMock.mockResolvedValue(1);
        tx.discountRedemption.findUnique.mockResolvedValue(null);
        tx.discount.findUnique.mockResolvedValue({ id: 'discount-1', perUserLimit: 1 });
        tx.$executeRaw.mockResolvedValue(1);
        tx.discountRedemption.count.mockResolvedValue(0);
        return tx;
      };

      const revive = () =>
        repository.reviveAndReserve('order-1', OrderStatus.PENDING, PaymentStatus.PAID, null);

      it('claims one slot under the global cap and re-creates the redemption', async () => {
        const tx = seedPromoTx();

        await revive();

        expect(tx.discount.findUnique).toHaveBeenCalledWith({
          where: { code: 'SPRING10' },
          select: { id: true, perUserLimit: true },
        });
        // Same conditional claim as DiscountRepository.tryIncrementRedeemed (TASK-2656).
        expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
        const [sql, ...params] = tx.$executeRaw.mock.calls[0] as [
          TemplateStringsArray,
          ...unknown[],
        ];
        expect(sql.join('?')).toMatch(/"redeemed_count" < "max_redemptions"/);
        expect(params).toEqual(['discount-1']);
        expect(tx.discountRedemption.count).toHaveBeenCalledWith({
          where: { discountId: 'discount-1', userId: 'user-uuid-1' },
        });
        expect(tx.discountRedemption.create).toHaveBeenCalledWith({
          data: { discountId: 'discount-1', userId: 'user-uuid-1', orderId: 'order-1' },
        });
        expect(tx.order.update).toHaveBeenCalled();
      });

      it('fails with MAX_REDEMPTIONS_REACHED when the global cap was used up meanwhile', async () => {
        const tx = seedPromoTx();
        tx.$executeRaw.mockResolvedValue(0);

        const err = await revive().catch((e: unknown) => e);

        expect(err).toBeInstanceOf(ConflictException);
        expect((err as ConflictException).getResponse()).toMatchObject({
          error: 'DISCOUNT_MAX_REDEMPTIONS_REACHED',
        });
        expect(tx.discountRedemption.create).not.toHaveBeenCalled();
        expect(tx.order.update).not.toHaveBeenCalled();
      });

      it('fails with USER_LIMIT_REACHED when the customer used the code again meanwhile', async () => {
        const tx = seedPromoTx();
        tx.discountRedemption.count.mockResolvedValue(1);

        const err = await revive().catch((e: unknown) => e);

        expect(err).toBeInstanceOf(ConflictException);
        expect((err as ConflictException).getResponse()).toMatchObject({
          error: 'DISCOUNT_USER_LIMIT_REACHED',
        });
        expect(tx.discountRedemption.create).not.toHaveBeenCalled();
        expect(tx.order.update).not.toHaveBeenCalled();
      });

      it('skips the per-user count when the code has no perUserLimit', async () => {
        const tx = seedPromoTx();
        tx.discount.findUnique.mockResolvedValue({ id: 'discount-1', perUserLimit: null });

        await revive();

        expect(tx.discountRedemption.count).not.toHaveBeenCalled();
        expect(tx.discountRedemption.create).toHaveBeenCalled();
      });

      it('fails with DISCOUNT_NOT_FOUND when the code no longer resolves to a discount', async () => {
        const tx = seedPromoTx();
        tx.discount.findUnique.mockResolvedValue(null);

        const err = await revive().catch((e: unknown) => e);

        expect(err).toBeInstanceOf(ConflictException);
        expect((err as ConflictException).getResponse()).toMatchObject({
          error: 'DISCOUNT_NOT_FOUND',
        });
        expect(tx.order.update).not.toHaveBeenCalled();
      });

      // An order cancelled before TASK-771 still holds its redemption — claiming
      // again would double-count and trip the unique orderId.
      it('claims nothing when the order still holds its redemption', async () => {
        const tx = seedPromoTx();
        tx.discountRedemption.findUnique.mockResolvedValue({ id: 'redemption-1' });

        await revive();

        expect(tx.discountRedemption.findUnique).toHaveBeenCalledWith({
          where: { orderId: 'order-1' },
          select: { id: true },
        });
        expect(tx.$executeRaw).not.toHaveBeenCalled();
        expect(tx.discountRedemption.create).not.toHaveBeenCalled();
        expect(tx.order.update).toHaveBeenCalled();
      });

      it('touches no discount when the order carries no promo code', async () => {
        const tx = seedTx();
        takeStockMock.mockResolvedValue(1);

        await revive();

        expect(tx.discount.findUnique).not.toHaveBeenCalled();
        expect(tx.discountRedemption.create).not.toHaveBeenCalled();
      });
    });
  });

  // ─── updateStatus — conditional product-cache eviction (TASK-254) ───────────

  describe('updateStatus', () => {
    const updatedOrder = {
      id: 'order-1',
      status: OrderStatus.SHIPPED,
      items: [{ productId: 'product-uuid-1', product: { slug: 'iphone-15-pro-case' } }],
    };

    // TASK-251: updateStatus is now a $transaction that persists the status AND
    // writes a history row atomically. TASK-332 split the write from the read —
    // the write may be conditional on the caller's version — so the committed
    // order comes from a findUniqueOrThrow at the end of the transaction.
    const seedTx = () => {
      const tx = makeTx();
      tx.order.update.mockResolvedValue(updatedOrder);
      tx.order.updateMany.mockResolvedValue({ count: 1 });
      tx.order.findUniqueOrThrow.mockResolvedValue(updatedOrder);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      return tx;
    };

    it('persists status/paymentStatus inside the transaction and does NOT evict when the flag is unset', async () => {
      const tx = seedTx();

      await repository.updateStatus(
        'order-1',
        OrderStatus.PROCESSING,
        OrderStatus.SHIPPED,
        PaymentStatus.PAID,
        'admin-uuid-1',
      );

      expect(tx.order.update).toHaveBeenCalledWith({
        where: { id: 'order-1' },
        data: { status: OrderStatus.SHIPPED, paymentStatus: PaymentStatus.PAID },
      });
      // No version supplied → the plain unconditional write, not the guarded one.
      expect(tx.order.updateMany).not.toHaveBeenCalled();
      // Default (no options) leaves derived-stock caches untouched.
      expect(cacheMock.delByPrefix).not.toHaveBeenCalled();
      expect(cacheMock.del).not.toHaveBeenCalled();
    });

    it('writes the history row with the note the service decided on (TASK-788)', async () => {
      const tx = seedTx();

      await repository.updateStatus(
        'order-1',
        OrderStatus.PROCESSING,
        OrderStatus.SHIPPED,
        PaymentStatus.PENDING,
        'admin-uuid-1',
        { note: OrderHistoryNote.SHIPPED_UNPAID },
      );

      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          toStatus: OrderStatus.SHIPPED,
          note: OrderHistoryNote.SHIPPED_UNPAID,
        }),
      });
    });

    it('writes no note on an ordinary move', async () => {
      const tx = seedTx();

      await repository.updateStatus(
        'order-1',
        OrderStatus.PROCESSING,
        OrderStatus.SHIPPED,
        PaymentStatus.PAID,
        'admin-uuid-1',
      );

      expect(tx.orderStatusHistory.create.mock.calls[0][0].data).not.toHaveProperty('note');
    });

    // ── TASK-2050: «Відмова / не забрав» rides the same status write ────────────

    it('writes the refusal into the same guarded status write', async () => {
      const tx = seedTx();
      const expectedUpdatedAt = new Date('2026-07-28T10:15:30.000Z');

      await repository.updateStatus(
        'order-1',
        OrderStatus.SHIPPED,
        OrderStatus.CANCELLED,
        PaymentStatus.PAID,
        'admin-uuid-1',
        {
          expectedUpdatedAt,
          note: OrderHistoryNote.PARCEL_REFUSED,
          refusal: { reason: OrderRefusalReason.NOT_PICKED_UP, note: 'Storage period ran out' },
        },
      );

      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', updatedAt: expectedUpdatedAt },
        data: {
          status: OrderStatus.CANCELLED,
          paymentStatus: PaymentStatus.PAID,
          refusalReason: OrderRefusalReason.NOT_PICKED_UP,
          refusalNote: 'Storage period ran out',
        },
      });
      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          fromStatus: OrderStatus.SHIPPED,
          toStatus: OrderStatus.CANCELLED,
          note: OrderHistoryNote.PARCEL_REFUSED,
        }),
      });
    });

    it('writes the refusal on the unguarded write too', async () => {
      const tx = seedTx();

      await repository.updateStatus(
        'order-1',
        OrderStatus.SHIPPED,
        OrderStatus.CANCELLED,
        PaymentStatus.PENDING,
        'admin-uuid-1',
        { refusal: { reason: OrderRefusalReason.REFUSED_AT_PICKUP, note: null } },
      );

      expect(tx.order.update).toHaveBeenCalledWith({
        where: { id: 'order-1' },
        data: {
          status: OrderStatus.CANCELLED,
          paymentStatus: PaymentStatus.PENDING,
          refusalReason: OrderRefusalReason.REFUSED_AT_PICKUP,
          refusalNote: null,
        },
      });
    });

    it('clears the refusal when the order leaves CANCELLED', async () => {
      const tx = seedTx();
      const expectedUpdatedAt = new Date('2026-07-28T10:15:30.000Z');

      await repository.updateStatus(
        'order-1',
        OrderStatus.CANCELLED,
        OrderStatus.PROCESSING,
        PaymentStatus.PAID,
        'admin-uuid-1',
        { expectedUpdatedAt },
      );

      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', updatedAt: expectedUpdatedAt },
        data: {
          status: OrderStatus.PROCESSING,
          paymentStatus: PaymentStatus.PAID,
          refusalReason: null,
          refusalNote: null,
        },
      });
    });

    // ── TASK-332: optimistic locking on updatedAt (edge case E-11) ──────────────
    // The service already compared versions before calling, but that read sits
    // outside this transaction — two admins clicking at the same moment both pass
    // it. Putting the version into the WHERE makes the row lock the arbiter.

    it('guards the write with the caller version when expectedUpdatedAt is supplied', async () => {
      const tx = seedTx();
      const expectedUpdatedAt = new Date('2026-07-28T10:15:30.000Z');

      await repository.updateStatus(
        'order-1',
        OrderStatus.PROCESSING,
        OrderStatus.SHIPPED,
        PaymentStatus.PAID,
        'admin-uuid-1',
        { expectedUpdatedAt },
      );

      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', updatedAt: expectedUpdatedAt },
        data: { status: OrderStatus.SHIPPED, paymentStatus: PaymentStatus.PAID },
      });
      expect(tx.order.update).not.toHaveBeenCalled();
    });

    it('throws ORDER_STALE and writes no history when the guarded write matches no row', async () => {
      const tx = seedTx();
      tx.order.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        repository.updateStatus(
          'order-1',
          OrderStatus.PROCESSING,
          OrderStatus.SHIPPED,
          PaymentStatus.PAID,
          'admin-uuid-1',
          { expectedUpdatedAt: new Date('2026-07-28T10:15:30.000Z') },
        ),
      ).rejects.toThrow(ConflictException);

      // The losing admin's click must leave no trace — a history row is evidence
      // that a change happened, and this one did not.
      expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
    });

    // ── TASK-251: the status transition and the history row commit together ──
    it('writes a STATUS history row (fromStatus → toStatus) in the same transaction', async () => {
      const tx = seedTx();

      await repository.updateStatus(
        'order-1',
        OrderStatus.PROCESSING,
        OrderStatus.SHIPPED,
        PaymentStatus.PAID,
        'admin-uuid-1',
      );

      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-1',
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus: OrderStatus.PROCESSING,
          toStatus: OrderStatus.SHIPPED,
          changedBy: 'admin-uuid-1',
        },
      });
    });

    it('does not return the updated order (transaction rolls back) when the history insert rejects', async () => {
      const tx = makeTx();
      tx.order.update.mockResolvedValue(updatedOrder);
      tx.orderStatusHistory.create.mockRejectedValue(new Error('history insert failed'));
      // Real interactive $transaction: the callback rejection propagates and no
      // value is committed/returned.
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));

      await expect(
        repository.updateStatus(
          'order-1',
          OrderStatus.PROCESSING,
          OrderStatus.SHIPPED,
          PaymentStatus.PAID,
          'admin-uuid-1',
        ),
      ).rejects.toThrow('history insert failed');
      // Rolled back → no post-commit cache eviction.
      expect(cacheMock.delByPrefix).not.toHaveBeenCalled();
    });

    it('evicts list pages and each line-item product detail cache when the flag is set', async () => {
      seedTx();

      await repository.updateStatus(
        'order-1',
        OrderStatus.PROCESSING,
        OrderStatus.SHIPPED,
        PaymentStatus.PAID,
        'admin-uuid-1',
        { evictProductStockCaches: true },
      );

      expect(cacheMock.delByPrefix).toHaveBeenCalledWith(PRODUCT_LIST_PREFIX);
      expect(cacheMock.del).toHaveBeenCalledWith(productDetailSlugKey('iphone-15-pro-case'));
      expect(cacheMock.del).toHaveBeenCalledWith(productDetailIdKey('product-uuid-1'));
    });
  });

  // ─── requestProviderRefund — the operator's LiqPay payout (R2 A3) ──────────
  // The order module's payout rules run under the order lock BEFORE the
  // provider ceiling is read; the entry carries the return and the reason, and
  // the return's status is re-derived from the REQUESTED payout (it counts).

  describe('requestProviderRefund — guarded operator payout (R2 A3)', () => {
    const locked = { id: 'order-1', totalKop: 100_000 };
    const tx = { marker: 'tx' };

    beforeEach(() => {
      Object.assign(moneyMock, {
        transaction: jest.fn((_id: string, body: (t: unknown, o: unknown) => unknown) =>
          body(tx, locked),
        ),
        totalsFromLedger: jest.fn().mockResolvedValue({ paidKop: 100_000, refundedKop: 0 }),
        syncReturnStatus: jest.fn(),
        voidEntry: jest.fn(),
      });
      moneyMock.paymentProviderTotals.mockResolvedValue({ inKop: 100_000, refundedKop: 0 });
      moneyMock.insertEntry.mockResolvedValue({ id: 'entry-1' });
    });

    it('runs the guard first, writes the return and the reason, and re-derives the return', async () => {
      const guard = jest.fn().mockResolvedValue(undefined);

      const result = await repository.requestProviderRefund({
        orderId: 'order-1',
        paymentId: 'pay-1',
        amountKop: 40_000,
        actorId: 'admin-1',
        returnId: 'ret-1',
        reason: 'повернення',
        guard,
      });

      expect(result).toEqual({ status: 'requested', entryId: 'entry-1', amountKop: 40_000 });
      expect(guard).toHaveBeenCalledWith(tx, locked);
      expect(guard.mock.invocationCallOrder[0]).toBeLessThan(
        moneyMock.paymentProviderTotals.mock.invocationCallOrder[0],
      );
      expect(moneyMock.insertEntry).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ returnId: 'ret-1', reason: 'повернення', amountKop: 40_000 }),
      );
      expect(
        (moneyMock as unknown as { syncReturnStatus: jest.Mock }).syncReturnStatus,
      ).toHaveBeenCalledWith(tx, 'ret-1');
    });

    it('writes nothing when the guard refuses', async () => {
      const refusal = new Error('refused');
      await expect(
        repository.requestProviderRefund({
          orderId: 'order-1',
          paymentId: 'pay-1',
          amountKop: 1,
          actorId: 'admin-1',
          guard: jest.fn().mockRejectedValue(refusal),
        }),
      ).rejects.toBe(refusal);
      expect(moneyMock.insertEntry).not.toHaveBeenCalled();
    });

    it('re-derives the return when a refused refund is voided', async () => {
      const money = moneyMock as unknown as {
        voidEntry: jest.Mock;
        syncReturnStatus: jest.Mock;
        findEntry: jest.Mock;
      };
      money.voidEntry.mockResolvedValue(true);
      money.findEntry = jest.fn().mockResolvedValue({ id: 'entry-1', returnId: 'ret-1' });

      await repository.voidProviderRefund('order-1', 'entry-1', 'LiqPay said no', 'admin-1');

      expect(moneyMock.recompute).toHaveBeenCalledWith(tx, 'order-1', 'admin-1', {
        payoutUndone: true,
      });

      expect(money.syncReturnStatus).toHaveBeenCalledWith(tx, 'ret-1');
    });
  });

  // ─── applyPaymentOutcome — one transaction, no acting user (TASK-330) ───────
  // The service decides; this method only writes. What matters here is that
  // everything lands together and that the audit trail says "system", because a
  // callback has no acting user and inventing one puts a lie in the record.

  describe('applyPaymentOutcome', () => {
    const seedTx = () => {
      const tx = makeTx();
      tx.order.findUniqueOrThrow.mockResolvedValue({ id: 'order-1', items: [] });
      tx.order.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      moneyMock.lockOrder.mockResolvedValue({
        id: 'order-1',
        status: OrderStatus.PENDING,
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.ONLINE,
      });
      moneyMock.findProviderEntry.mockResolvedValue(null);
      moneyMock.insertEntry.mockResolvedValue({ id: 'entry-1' });
      moneyMock.recompute.mockResolvedValue({ paymentStatus: PaymentStatus.PAID });
      return tx;
    };

    const successPlan = {
      paymentId: 'payment-1',
      orderId: 'order-1',
      expected: { status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING },
      attemptStatus: PaymentAttemptStatus.SUCCEEDED,
      providerPaymentId: 'liqpay-9001',
      settledAt: new Date('2026-07-28T10:30:00.000Z'),
      receipt: { amountKop: 124_900, occurredAt: new Date('2026-07-28T10:30:00.000Z') },
      paidAt: new Date('2026-07-28T10:30:00.000Z'),
      clearReservation: true,
      statusChange: { from: OrderStatus.PENDING, to: OrderStatus.CONFIRMED },
    };

    // ── TASK-1500 / TASK-2047 (R2 A2): the money goes through the ledger ──────
    it('locks the order row before it touches the payment row (orders → payments)', async () => {
      const tx = seedTx();

      await repository.applyPaymentOutcome(successPlan);

      expect(moneyMock.lockOrder).toHaveBeenCalledWith(tx, 'order-1');
      expect(moneyMock.lockOrder.mock.invocationCallOrder[0]).toBeLessThan(
        tx.payment.update.mock.invocationCallOrder[0],
      );
    });

    it('writes the receipt as a LIQPAY_PAYMENT entry and derives the status by recompute', async () => {
      const tx = seedTx();

      await repository.applyPaymentOutcome(successPlan);

      expect(moneyMock.insertEntry).toHaveBeenCalledWith(tx, {
        orderId: 'order-1',
        kind: MoneyEntryKind.LIQPAY_PAYMENT,
        amountKop: 124_900,
        paymentId: 'payment-1',
        providerRef: 'success',
        actorId: null,
        occurredAt: successPlan.receipt.occurredAt,
      });
      expect(moneyMock.recompute).toHaveBeenCalledWith(tx, 'order-1', null, {});
      expect(moneyMock.insertEntry.mock.invocationCallOrder[0]).toBeLessThan(
        moneyMock.recompute.mock.invocationCallOrder[0],
      );
    });

    it('does nothing at all when the attempt already has its receipt (a repeat)', async () => {
      const tx = seedTx();
      moneyMock.findProviderEntry.mockResolvedValue({ id: 'entry-1' });
      const onPaid = jest.fn();

      await repository.applyPaymentOutcome(successPlan, onPaid);

      expect(moneyMock.findProviderEntry).toHaveBeenCalledWith(tx, 'payment-1', 'success');
      expect(tx.payment.update).not.toHaveBeenCalled();
      expect(tx.order.updateMany).not.toHaveBeenCalled();
      expect(moneyMock.insertEntry).not.toHaveBeenCalled();
      expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
      expect(onPaid).not.toHaveBeenCalled();
    });

    it('settles the attempt with the provider id it learned', async () => {
      const tx = seedTx();

      await repository.applyPaymentOutcome(successPlan);

      expect(tx.payment.update).toHaveBeenCalledWith({
        where: { id: 'payment-1' },
        data: expect.objectContaining({
          status: PaymentAttemptStatus.SUCCEEDED,
          providerPaymentId: 'liqpay-9001',
          settledAt: successPlan.settledAt,
        }),
      });
    });

    it('moves order status, paidAt and the reservation in ONE conditional order update', async () => {
      const tx = seedTx();

      await repository.applyPaymentOutcome(successPlan);

      // The payment status is not in the plan any more — recompute derives it —
      // and so not in the condition either: a manual receipt that committed
      // first (under the same order lock) must not make the webhook retry.
      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', status: OrderStatus.PENDING },
        data: {
          status: OrderStatus.CONFIRMED,
          paidAt: successPlan.paidAt,
          // A paid order's reservation is no longer provisional — leaving this set
          // would let the auto-cancel worker cancel an order that is already paid.
          reservationExpiresAt: null,
        },
      });
    });

    it('writes the STATUS row with changedBy null (a callback has no acting user)', async () => {
      const tx = seedTx();

      await repository.applyPaymentOutcome(successPlan);

      expect(tx.orderStatusHistory.create).toHaveBeenCalledTimes(1);
      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-1',
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus: OrderStatus.PENDING,
          toStatus: OrderStatus.CONFIRMED,
          changedBy: null,
        },
      });
    });

    // TASK-619: a late success on a CANCELLED order. The money is written and the
    // history row carries the note the operator's «Потребує дії» list queries —
    // and nothing about stock or the cancellation itself is touched.
    it('writes the «paid after cancel» note and leaves status and restock alone', async () => {
      const tx = seedTx();

      await repository.applyPaymentOutcome({
        paymentId: 'payment-1',
        orderId: 'order-1',
        expected: { status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.PENDING },
        attemptStatus: PaymentAttemptStatus.SUCCEEDED,
        settledAt: successPlan.settledAt,
        receipt: { ...successPlan.receipt, note: OrderHistoryNote.PAID_AFTER_CANCEL },
        paidAt: successPlan.paidAt,
        clearReservation: true,
      });

      // The money is written; the PAYMENT_STATUS row recompute adds carries the note.
      expect(moneyMock.insertEntry).toHaveBeenCalled();
      expect(moneyMock.recompute).toHaveBeenCalledWith(tx, 'order-1', null, {
        note: OrderHistoryNote.PAID_AFTER_CANCEL,
      });
      expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
      const orderData = (tx.order.updateMany.mock.calls[0][0] as { data: Record<string, unknown> })
        .data;
      expect(orderData).not.toHaveProperty('status');
      expect(orderData).not.toHaveProperty('restockedAt');
      expect(takeStockMock).not.toHaveBeenCalled();
    });

    // TASK-621: a refused provider event. The row stays `current → current` (the
    // chain of rows must stay a chain) but now says it IS a refusal and what the
    // event asked for — before, it was indistinguishable from «Оплачено → Оплачено».
    it('marks a refused payment event with its note and the requested status', async () => {
      const tx = seedTx();

      await repository.applyPaymentOutcome({
        paymentId: 'payment-1',
        orderId: 'order-1',
        expected: { status: OrderStatus.CONFIRMED, paymentStatus: PaymentStatus.PAID },
        attemptStatus: PaymentAttemptStatus.FAILED,
        refusedPaymentStatusChange: {
          current: PaymentStatus.PAID,
          rejected: PaymentStatus.FAILED,
          reason: 'table',
        },
      });

      expect(tx.orderStatusHistory.create).toHaveBeenCalledTimes(1);
      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: {
          orderId: 'order-1',
          changeType: OrderHistoryChangeType.PAYMENT_STATUS,
          fromPaymentStatus: PaymentStatus.PAID,
          toPaymentStatus: PaymentStatus.PAID,
          note: OrderHistoryNote.PAYMENT_EVENT_REFUSED,
          rejectedPaymentStatus: PaymentStatus.FAILED,
          changedBy: null,
        },
      });
      // Nothing on the order itself moved.
      expect(tx.order.updateMany).not.toHaveBeenCalled();
    });

    it('writes no STATUS row when the plan carries no status move', async () => {
      const tx = seedTx();
      const planWithoutStatusMove = { ...successPlan, statusChange: undefined };

      await repository.applyPaymentOutcome(planWithoutStatusMove);

      expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
      expect(moneyMock.recompute).toHaveBeenCalled();
    });

    it('touches the order at all only when the plan changes something on it', async () => {
      const tx = seedTx();

      // A failed attempt on an already-paid order: the attempt is recorded, the
      // order is not touched.
      await repository.applyPaymentOutcome({
        paymentId: 'payment-1',
        orderId: 'order-1',
        expected: { status: OrderStatus.CONFIRMED, paymentStatus: PaymentStatus.PAID },
        attemptStatus: PaymentAttemptStatus.FAILED,
        failureCode: '4159',
        failureMessage: 'Card declined',
      });

      expect(tx.payment.update).toHaveBeenCalled();
      expect(tx.order.updateMany).not.toHaveBeenCalled();
      expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
    });

    // The plan was decided on an unlocked read. A TTL cancel that committed in
    // between must win: zero rows matched → throw, so the transaction (attempt
    // row and history included) rolls back and the provider's retry re-plans.
    it('refuses to write when the order moved since the plan was decided', async () => {
      const tx = seedTx();
      tx.order.updateMany.mockResolvedValue({ count: 0 });

      await expect(repository.applyPaymentOutcome(successPlan)).rejects.toThrow(ConflictException);
      expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
      expect(moneyMock.insertEntry).not.toHaveBeenCalled();
    });

    it('rolls back everything when a write inside the transaction rejects', async () => {
      const tx = seedTx();
      tx.orderStatusHistory.create.mockRejectedValue(new Error('history insert failed'));

      await expect(repository.applyPaymentOutcome(successPlan)).rejects.toThrow(
        'history insert failed',
      );
    });

    // ── R2 review: a failed attempt re-derives the payment status ────────────
    describe('rederivePaymentStatus (a FAILED attempt)', () => {
      it('writes the attempt first, then recomputes — no hand-written payment status', async () => {
        const tx = seedTx();

        await repository.applyPaymentOutcome({
          paymentId: 'payment-1',
          orderId: 'order-1',
          expected: { status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING },
          attemptStatus: PaymentAttemptStatus.FAILED,
          rederivePaymentStatus: true,
        });

        expect(tx.payment.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: { status: PaymentAttemptStatus.FAILED } }),
        );
        expect(moneyMock.recompute).toHaveBeenCalledWith(tx, 'order-1', null);
        expect(tx.payment.update.mock.invocationCallOrder[0]).toBeLessThan(
          moneyMock.recompute.mock.invocationCallOrder[0],
        );
        expect(tx.order.updateMany).not.toHaveBeenCalled();
        expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
      });
    });

    // ── TASK-1500 (R2 A2): a `reversed` callback confirms what WE requested ──
    describe('providerRefund', () => {
      const refundPlan = {
        paymentId: 'payment-1',
        orderId: 'order-1',
        expected: {
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.PARTIALLY_REFUNDED,
        },
        attemptStatus: PaymentAttemptStatus.SUCCEEDED,
        providerRefund: { providerAmountKop: 40_000 },
      };

      const seedRefundTx = () => {
        const tx = seedTx();
        moneyMock.lockOrder.mockResolvedValue({
          id: 'order-1',
          status: OrderStatus.DELIVERED,
          paymentStatus: PaymentStatus.PARTIALLY_REFUNDED,
        });
        moneyMock.findOldestRequestedRefund.mockResolvedValue({
          id: 'refund-1',
          amountKop: 40_000,
        });
        moneyMock.confirmOldestRequestedRefund.mockResolvedValue({ id: 'refund-1' });
        moneyMock.recompute.mockResolvedValue({ paymentStatus: PaymentStatus.PARTIALLY_REFUNDED });
        moneyMock.syncAttemptStatus.mockResolvedValue(PaymentAttemptStatus.SUCCEEDED);
        return tx;
      };

      it('confirms the oldest requested refund and recomputes; the order is not moved', async () => {
        const tx = seedRefundTx();

        await repository.applyPaymentOutcome(refundPlan);

        expect(moneyMock.confirmOldestRequestedRefund).toHaveBeenCalledWith(tx, 'payment-1');
        expect(moneyMock.recompute).toHaveBeenCalledWith(tx, 'order-1', null, {});
        expect(tx.order.updateMany).not.toHaveBeenCalled();
        expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
        expect(moneyMock.insertEntry).not.toHaveBeenCalled();
      });

      it('re-derives the attempt status from its CONFIRMED refunds, after the recompute', async () => {
        const tx = seedRefundTx();

        await repository.applyPaymentOutcome(refundPlan);

        // The REFUNDED-or-SUCCEEDED rule lives in `attemptStatusAfterRefunds`;
        // the attempt is never marked REFUNDED here by hand.
        expect(moneyMock.syncAttemptStatus).toHaveBeenCalledWith(tx, 'payment-1');
        expect(moneyMock.recompute.mock.invocationCallOrder[0]).toBeLessThan(
          moneyMock.syncAttemptStatus.mock.invocationCallOrder[0],
        );
        expect(tx.payment.update).not.toHaveBeenCalledWith(
          expect.objectContaining({ data: { status: PaymentAttemptStatus.REFUNDED } }),
        );
        // TASK-1969 (R2 A4): the order's REFUNDED is derived inside recompute
        // (returns + payouts), never moved here by the callback.
        expect(tx.order.updateMany).not.toHaveBeenCalled();
      });

      // R2 pre-merge review: the plan's attemptStatus was read before the lock; a
      // `reversed` committed meanwhile may have made the attempt REFUNDED.
      it('never writes the pre-lock attempt status back', async () => {
        const tx = seedRefundTx();

        await repository.applyPaymentOutcome(refundPlan);
        await repository.applyPaymentOutcome({
          ...refundPlan,
          providerRefund: { providerAmountKop: 30_000 },
        });

        for (const [call] of (tx.payment.update as jest.Mock).mock.calls as Array<
          [{ data: Record<string, unknown> }]
        >) {
          expect(call.data).not.toHaveProperty('status');
        }
      });

      it('a provider amount other than the request is not confirmed — one UNMATCHED row (TASK-2336)', async () => {
        const tx = seedRefundTx();

        await repository.applyPaymentOutcome({
          ...refundPlan,
          providerRefund: { providerAmountKop: 30_000 },
        });

        expect(moneyMock.confirmOldestRequestedRefund).not.toHaveBeenCalled();
        expect(moneyMock.recompute).not.toHaveBeenCalled();
        expect(moneyMock.syncAttemptStatus).not.toHaveBeenCalled();
        expect(tx.orderStatusHistory.create).toHaveBeenCalledTimes(1);
        expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ note: OrderHistoryNote.PROVIDER_REFUND_UNMATCHED }),
        });
      });

      it('a refund nobody requested writes no money — one PROVIDER_REFUND_UNMATCHED row', async () => {
        const tx = seedRefundTx();
        moneyMock.findOldestRequestedRefund.mockResolvedValue(null);

        await repository.applyPaymentOutcome(refundPlan);

        expect(moneyMock.confirmOldestRequestedRefund).not.toHaveBeenCalled();
        expect(moneyMock.recompute).not.toHaveBeenCalled();
        expect(moneyMock.insertEntry).not.toHaveBeenCalled();
        expect(tx.order.updateMany).not.toHaveBeenCalled();
        expect(tx.orderStatusHistory.create).toHaveBeenCalledTimes(1);
        expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
          data: {
            orderId: 'order-1',
            changeType: OrderHistoryChangeType.PAYMENT_STATUS,
            fromPaymentStatus: PaymentStatus.PARTIALLY_REFUNDED,
            toPaymentStatus: PaymentStatus.PARTIALLY_REFUNDED,
            note: OrderHistoryNote.PROVIDER_REFUND_UNMATCHED,
            changedBy: null,
          },
        });
      });
    });

    // ── TASK-678: the in-transaction hook that announces a paid online order ──
    describe('onPaid (TASK-678)', () => {
      const cancelledSuccessPlan = {
        paymentId: 'payment-1',
        orderId: 'order-1',
        expected: { status: OrderStatus.CANCELLED, paymentStatus: PaymentStatus.PENDING },
        attemptStatus: PaymentAttemptStatus.SUCCEEDED,
        receipt: { ...successPlan.receipt, note: OrderHistoryNote.PAID_AFTER_CANCEL },
        paidAt: successPlan.paidAt,
        clearReservation: true,
      };

      it('runs inside the transaction, with its tx and the re-read order, after the writes', async () => {
        const tx = seedTx();
        const reread = { id: 'order-1', items: [], paymentStatus: PaymentStatus.PAID };
        tx.order.findUniqueOrThrow.mockResolvedValue(reread);
        const onPaid = jest.fn().mockResolvedValue(undefined);

        const result = await repository.applyPaymentOutcome(successPlan, onPaid);

        expect(onPaid).toHaveBeenCalledTimes(1);
        expect(onPaid).toHaveBeenCalledWith(tx, reread);
        // After the conditional write and the history rows, i.e. once the
        // payment is known to have landed.
        const hookOrder = onPaid.mock.invocationCallOrder[0];
        expect(tx.order.updateMany.mock.invocationCallOrder[0]).toBeLessThan(hookOrder);
        expect(tx.order.findUniqueOrThrow.mock.invocationCallOrder[0]).toBeLessThan(hookOrder);
        for (const call of tx.orderStatusHistory.create.mock.invocationCallOrder) {
          expect(call).toBeLessThan(hookOrder);
        }
        expect(result).toBe(reread);
      });

      it('is not called for a success on a CANCELLED order (PAID_AFTER_CANCEL)', async () => {
        seedTx();
        const onPaid = jest.fn();

        await repository.applyPaymentOutcome(cancelledSuccessPlan, onPaid);

        expect(onPaid).not.toHaveBeenCalled();
      });

      it.each([
        [
          'a FAILED attempt',
          {
            expected: { status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING },
            attemptStatus: PaymentAttemptStatus.FAILED,
            rederivePaymentStatus: true as const,
          },
        ],
        [
          'a provider refund',
          {
            expected: { status: OrderStatus.DELIVERED, paymentStatus: PaymentStatus.PAID },
            attemptStatus: PaymentAttemptStatus.SUCCEEDED,
            providerRefund: { providerAmountKop: null },
          },
        ],
        [
          'a second receipt on an order already paid',
          {
            expected: { status: OrderStatus.CONFIRMED, paymentStatus: PaymentStatus.PAID },
            attemptStatus: PaymentAttemptStatus.SUCCEEDED,
            receipt: successPlan.receipt,
          },
        ],
        [
          'an expired attempt that moves nothing on the order',
          {
            expected: { status: OrderStatus.PENDING, paymentStatus: PaymentStatus.PENDING },
            attemptStatus: PaymentAttemptStatus.EXPIRED,
          },
        ],
      ])('is not called for %s', async (_label, partial) => {
        seedTx();
        const onPaid = jest.fn();

        await repository.applyPaymentOutcome(
          { paymentId: 'payment-1', orderId: 'order-1', ...partial },
          onPaid,
        );

        expect(onPaid).not.toHaveBeenCalled();
      });

      it('is not called when the locked row is cash on delivery — the switch announced it (TASK-2083)', async () => {
        seedTx();
        moneyMock.lockOrder.mockResolvedValue({
          id: 'order-1',
          status: OrderStatus.PENDING,
          paymentStatus: PaymentStatus.PENDING,
          paymentMethod: PaymentMethod.ON_DELIVERY,
        });
        const onPaid = jest.fn();

        await repository.applyPaymentOutcome(successPlan, onPaid);

        expect(onPaid).not.toHaveBeenCalled();
      });

      it('is not called when the order moved underneath the plan (the write throws first)', async () => {
        const tx = seedTx();
        tx.order.updateMany.mockResolvedValue({ count: 0 });
        const onPaid = jest.fn();

        await expect(repository.applyPaymentOutcome(successPlan, onPaid)).rejects.toThrow(
          ConflictException,
        );
        expect(onPaid).not.toHaveBeenCalled();
      });

      it('rejects the whole application when the hook throws — the payment is not applied', async () => {
        seedTx();
        const onPaid = jest.fn().mockRejectedValue(new Error('outbox insert failed'));

        await expect(repository.applyPaymentOutcome(successPlan, onPaid)).rejects.toThrow(
          'outbox insert failed',
        );
      });

      it('changes nothing for a caller that passes no hook', async () => {
        seedTx();

        await expect(repository.applyPaymentOutcome(successPlan)).resolves.toBeDefined();
      });
    });

    // ── TASK-627: the stock hold joins the arbiter, and a released one is re-taken ──
    describe('stockHold (TASK-627)', () => {
      const LINES = [
        { productId: 'product-uuid-1', quantity: 2 },
        { productId: 'product-uuid-2', quantity: 1 },
      ];

      it('held: pays only an order whose hold is still in place', async () => {
        const tx = seedTx();

        await repository.applyPaymentOutcome({ ...successPlan, stockHold: 'held' });

        expect(tx.order.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              id: 'order-1',
              status: OrderStatus.PENDING,
              restockedAt: null,
            },
          }),
        );
        expect(takeStockMock).not.toHaveBeenCalled();
      });

      // The race the int-spec plays for real: a release that committed after the
      // plan was read. Zero rows → the whole payment rolls back and is re-planned
      // against the released row, where it becomes a re-reserve.
      it('held: refuses when a release committed in between', async () => {
        const tx = seedTx();
        tx.order.updateMany.mockResolvedValue({ count: 0 });

        await expect(
          repository.applyPaymentOutcome({ ...successPlan, stockHold: 'held' }),
        ).rejects.toThrow(ConflictException);
        expect(takeStockMock).not.toHaveBeenCalled();
      });

      it('released: re-reserves every line with the oversell guard and clears restockedAt', async () => {
        const tx = seedTx();
        tx.orderItem.findMany.mockResolvedValue(LINES);
        takeStockMock.mockResolvedValue(1);

        await repository.applyPaymentOutcome({ ...successPlan, stockHold: 'released' });

        expect(tx.order.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ restockedAt: { not: null } }),
          }),
        );
        expect(takeStockMock).toHaveBeenCalledWith(tx, 'product-uuid-1', 2);
        expect(takeStockMock).toHaveBeenCalledWith(tx, 'product-uuid-2', 1);
        expect(tx.order.update).toHaveBeenCalledWith({
          where: { id: 'order-1' },
          data: { restockedAt: null },
        });
      });

      // The money is a fact and is kept. The stock is not there, so nothing is
      // half-taken: the lines already decremented are put back, `restockedAt`
      // stays, and the order shows in «Позиція недоступна» for the operator.
      it('released + stock gone: records the payment, takes nothing, keeps restockedAt', async () => {
        const tx = seedTx();
        tx.orderItem.findMany.mockResolvedValue(LINES);
        takeStockMock.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

        await expect(
          repository.applyPaymentOutcome({ ...successPlan, stockHold: 'released' }),
        ).resolves.toBeDefined();

        // The first line's decrement is compensated in the same transaction.
        expect(returnStockMock).toHaveBeenCalledWith(tx, 'product-uuid-1', 2);
        expect(returnStockMock).toHaveBeenCalledTimes(1);
        expect(tx.order.update).not.toHaveBeenCalled();
        // The payment still landed.
        expect(tx.payment.update).toHaveBeenCalled();
        expect(moneyMock.insertEntry).toHaveBeenCalled();
        expect(moneyMock.recompute).toHaveBeenCalled();
      });

      it('released: evicts product caches only when stock actually moved', async () => {
        const tx = seedTx();
        tx.orderItem.findMany.mockResolvedValue(LINES);
        takeStockMock.mockResolvedValue(1);
        tx.order.findUniqueOrThrow.mockResolvedValue({
          id: 'order-1',
          items: [{ productId: 'product-uuid-1', product: { slug: 'iphone-15-pro-case' } }],
        });

        await repository.applyPaymentOutcome({ ...successPlan, stockHold: 'released' });

        expect(cacheMock.delByPrefix).toHaveBeenCalledWith(PRODUCT_LIST_PREFIX);
      });

      it('without a stockHold the write is exactly what it was (no restockedAt clause)', async () => {
        const tx = seedTx();

        await repository.applyPaymentOutcome(successPlan);

        const where = (tx.order.updateMany.mock.calls[0][0] as { where: Record<string, unknown> })
          .where;
        expect(where).not.toHaveProperty('restockedAt');
        expect(cacheMock.delByPrefix).not.toHaveBeenCalled();
      });
    });
  });

  // ─── releaseReservation — ORDER_RESERVATION_EXPIRY=release (TASK-627) ───────

  describe('releaseReservation', () => {
    const NOW = new Date('2026-09-24T12:00:00.000Z');

    const seedReleaseTx = ({ won = true }: { won?: boolean } = {}) => {
      const tx = makeTx();
      tx.order.updateMany.mockResolvedValue({ count: won ? 1 : 0 });
      tx.orderItem.findMany.mockResolvedValue([
        { productId: 'product-uuid-1', quantity: 2 },
        { productId: 'product-uuid-2', quantity: 1 },
      ]);
      tx.order.findUniqueOrThrow.mockResolvedValue({
        id: 'order-1',
        items: [{ productId: 'product-uuid-1', product: { slug: 'iphone-15-pro-case' } }],
      });
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      return tx;
    };

    // The arbiter is the same one cancelAndRestock uses — `restockedAt IS NULL` —
    // joined by the worker's own selection, so an order paid (or already
    // released) since the worker read it matches nothing.
    it('stamps restockedAt and lifts the deadline behind the restockedAt IS NULL arbiter', async () => {
      const tx = seedReleaseTx();

      await expect(repository.releaseReservation('order-1', NOW)).resolves.toBe(true);

      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'order-1',
          restockedAt: null,
          reservationExpiresAt: { not: null, lte: NOW },
          // TASK-2081: a refused card (FAILED) is as unpaid as PENDING.
          paymentStatus: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
          status: { in: [OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING] },
          deletedAt: null,
        },
        data: { restockedAt: NOW, reservationExpiresAt: null },
      });
    });

    it('credits every line back to stock', async () => {
      const tx = seedReleaseTx();

      await repository.releaseReservation('order-1', NOW);

      expect(returnStockMock).toHaveBeenCalledTimes(2);
      expect(returnStockMock).toHaveBeenCalledWith(tx, 'product-uuid-1', 2);
    });

    it('leaves the order status, the payment attempts and the promo slot alone', async () => {
      const tx = seedReleaseTx();

      await repository.releaseReservation('order-1', NOW);

      const data = (tx.order.updateMany.mock.calls[0][0] as { data: Record<string, unknown> }).data;
      expect(data).not.toHaveProperty('status');
      expect(data).not.toHaveProperty('paymentStatus');
      expect(tx.payment.update).not.toHaveBeenCalled();
      expect(tx.discountRedemption.deleteMany).not.toHaveBeenCalled();
      expect(tx.orderStatusHistory.create).not.toHaveBeenCalled();
    });

    it('a losing release (paid or released meanwhile) credits nothing and reports false', async () => {
      seedReleaseTx({ won: false });

      await expect(repository.releaseReservation('order-1', NOW)).resolves.toBe(false);

      expect(returnStockMock).not.toHaveBeenCalled();
      expect(cacheMock.delByPrefix).not.toHaveBeenCalled();
    });

    it('evicts product caches after a release', async () => {
      seedReleaseTx();

      await repository.releaseReservation('order-1', NOW);

      expect(cacheMock.delByPrefix).toHaveBeenCalledWith(PRODUCT_LIST_PREFIX);
      expect(cacheMock.del).toHaveBeenCalledWith(productDetailIdKey('product-uuid-1'));
    });
  });

  // ─── findHistoryByOrderId — chronological timeline read (TASK-251) ───────────

  describe('findHistoryByOrderId', () => {
    it('queries history rows for the order oldest-first', async () => {
      prismaMock.orderStatusHistory.findMany.mockResolvedValue([]);

      await repository.findHistoryByOrderId('order-1');

      expect(prismaMock.orderStatusHistory.findMany).toHaveBeenCalledWith({
        where: { orderId: 'order-1' },
        orderBy: { changedAt: 'asc' },
      });
    });

    // TASK-1975: who changed it, without an N+1.
    const historyRow = (id: string, changedBy: string | null) => ({
      id,
      orderId: 'order-1',
      changeType: OrderHistoryChangeType.STATUS,
      fromStatus: null,
      toStatus: OrderStatus.PENDING,
      fromPaymentStatus: null,
      toPaymentStatus: null,
      changedBy,
      note: null,
      rejectedPaymentStatus: null,
      changedAt: new Date('2026-11-02T10:00:00.000Z'),
    });

    it('names the authors with ONE account query for the distinct ids, soft-deleted included', async () => {
      prismaMock.orderStatusHistory.findMany.mockResolvedValue([
        historyRow('h1', null),
        historyRow('h2', 'admin-1'),
        historyRow('h3', 'admin-1'),
        historyRow('h4', 'gone-1'),
      ]);
      const admin = {
        id: 'admin-1',
        email: 'olena@example.com',
        originalEmail: null,
        firstName: 'Олена',
        lastName: 'Коваль',
      };
      prismaMock.user.findMany.mockResolvedValue([admin]);

      const rows = await repository.findHistoryByOrderId('order-1');

      expect(prismaMock.user.findMany).toHaveBeenCalledTimes(1);
      expect(prismaMock.user.findMany).toHaveBeenCalledWith({
        // No deletedAt filter: a soft-deleted operator still confirmed the order.
        where: { id: { in: ['admin-1', 'gone-1'] } },
        select: { id: true, email: true, originalEmail: true, firstName: true, lastName: true },
      });
      expect(rows.map((row) => row.actor)).toEqual([null, admin, admin, null]);
    });

    it('skips the account query when every row is a system row', async () => {
      prismaMock.orderStatusHistory.findMany.mockResolvedValue([historyRow('h1', null)]);

      const rows = await repository.findHistoryByOrderId('order-1');

      expect(prismaMock.user.findMany).not.toHaveBeenCalled();
      expect(rows[0].actor).toBeNull();
    });
  });

  // ─── soft-delete read filters & tombstone (TASK-104) ───────────────────────

  describe('soft-delete behaviour', () => {
    it('findById excludes tombstoned orders via deletedAt: null', async () => {
      prismaMock.order.findFirst.mockResolvedValue(null);

      await repository.findById('order-1');

      expect(prismaMock.order.findFirst).toHaveBeenCalledWith({
        where: { id: 'order-1', deletedAt: null },
        include: expect.any(Object),
      });
    });

    it('findByUserId constrains the where clause with deletedAt: null', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findByUserId('user-1', {});

      // count + findMany are built synchronously and wrapped in $transaction.
      expect(prismaMock.order.count).toHaveBeenCalledWith({
        where: expect.objectContaining({ userId: 'user-1', deletedAt: null }),
      });
      expect(prismaMock.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ userId: 'user-1', deletedAt: null }),
        }),
      );
    });

    it('findAll (admin) constrains the where clause with deletedAt: null', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({});

      expect(prismaMock.order.count).toHaveBeenCalledWith({
        where: expect.objectContaining({ deletedAt: null }),
      });
    });
  });

  // ─── cache invalidation on stock mutations (TASK-044-H) ────────────────────

  describe('cache invalidation', () => {
    it('createFromCart evicts list pages and per-product detail caches after commit', async () => {
      const tx = makeTx();
      tx.order.create.mockResolvedValue({
        id: 'order-1',
        items: [
          { productId: 'product-uuid-1', product: { slug: 'iphone-15-pro-case' } },
          { productId: 'product-uuid-2', product: { slug: 'screen-protector' } },
        ],
      });
      takeStockMock.mockResolvedValue(1);
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));

      await repository.createFromCart(baseParams);

      expect(cacheMock.delByPrefix).toHaveBeenCalledWith(PRODUCT_LIST_PREFIX);
      expect(cacheMock.del).toHaveBeenCalledWith(productDetailSlugKey('iphone-15-pro-case'));
      expect(cacheMock.del).toHaveBeenCalledWith(productDetailIdKey('product-uuid-1'));
      expect(cacheMock.del).toHaveBeenCalledWith(productDetailSlugKey('screen-protector'));
      expect(cacheMock.del).toHaveBeenCalledWith(productDetailIdKey('product-uuid-2'));
      // The sale case: without this the last unit of a product stays listed
      // under «В наявності» on `/search` while the PDP calls it sold out.
      expect(productIndexerMock.index).toHaveBeenCalledWith('product-uuid-1');
      expect(productIndexerMock.index).toHaveBeenCalledWith('product-uuid-2');
    });

    it('cancelAndRestock evicts list pages and per-product detail caches after commit', async () => {
      const tx = makeTx();
      tx.order.findUniqueOrThrow
        .mockResolvedValueOnce({
          id: 'order-1',
          status: OrderStatus.PROCESSING,
          items: [{ productId: 'product-uuid-1', quantity: 2 }],
        })
        // Re-read after the conditional flip (TASK-315).
        .mockResolvedValue({
          id: 'order-1',
          status: OrderStatus.CANCELLED,
          items: [{ productId: 'product-uuid-1', product: { slug: 'iphone-15-pro-case' } }],
        });
      tx.order.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));

      await repository.cancelAndRestock('order-1', null);

      expect(cacheMock.delByPrefix).toHaveBeenCalledWith(PRODUCT_LIST_PREFIX);
      expect(cacheMock.del).toHaveBeenCalledWith(productDetailSlugKey('iphone-15-pro-case'));
      expect(cacheMock.del).toHaveBeenCalledWith(productDetailIdKey('product-uuid-1'));
      // The mirror case: a cancel puts stock back, so the product has to return
      // to «В наявності» on `/search` without waiting for an admin edit.
      expect(productIndexerMock.index).toHaveBeenCalledWith('product-uuid-1');
    });
  });

  // ─── admin reads join the owning user (TASK-125) ──────────────────────────────

  describe('admin customer join', () => {
    it('findByIdForAdmin selects the owning user (id, email, names)', async () => {
      prismaMock.order.findFirst.mockResolvedValue({ id: 'order-1' });

      await repository.findByIdForAdmin('order-1');

      const arg = prismaMock.order.findFirst.mock.calls[0][0];
      expect(arg.where).toEqual({ id: 'order-1', deletedAt: null });
      expect(arg.include.user.select).toEqual({
        id: true,
        email: true,
        firstName: true,
        lastName: true,
      });
    });

    it('findAll includes the user select on the page query', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({});

      // findAll runs count + findMany inside a $transaction; the array passed in
      // holds the two query builders. Assert the findMany call carried the join.
      const queries = prismaMock.$transaction.mock.calls[0][0];
      expect(prismaMock.order.findMany).toHaveBeenCalled();
      const findManyArg = prismaMock.order.findMany.mock.calls[0][0];
      expect(findManyArg.include.user.select).toMatchObject({ email: true });
      expect(queries).toHaveLength(2);
    });
  });

  describe('findAll — unpaidInTransit filter (TASK-248)', () => {
    // R2 A4: "money we still expect" is the ledger balance — balanceKop > 0 —
    // on an order that has not ended. A partly paid (PARTIALLY_PAID) order is
    // owed its remainder; a partly refunded one usually nothing.
    const UNPAID_IN_TRANSIT = {
      balanceKop: { gt: 0 },
      status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
    };

    it('adds the active-but-unpaid compound condition when unpaidInTransit is true', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({ unpaidInTransit: true });

      const where = prismaMock.order.count.mock.calls[0][0].where;
      // TASK-579: the preset is one more AND arm, never an owner of
      // `where.status` / `where.paymentStatus`.
      expect(where.AND).toContainEqual(UNPAID_IN_TRANSIT);
      expect(where.status).toBeUndefined();
      expect(where.paymentStatus).toBeUndefined();
      // Still excludes soft-deleted orders.
      expect(where.deletedAt).toBeNull();
    });

    it('reads the ledger balance, never a payment-status list (R2 A4)', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({ unpaidInTransit: true });

      const where = prismaMock.order.count.mock.calls[0][0].where;
      expect(where.AND[0].balanceKop).toEqual({ gt: 0 });
      expect(where.AND[0].paymentStatus).toBeUndefined();
    });

    it('composes the unpaidInTransit filter with the created-at date range', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({ unpaidInTransit: true, dateFrom: '2026-01-01' });

      const where = prismaMock.order.count.mock.calls[0][0].where;
      expect(where.AND).toContainEqual(UNPAID_IN_TRANSIT);
      // From the START of the Kyiv day (EET, UTC+2), not UTC midnight (TASK-787).
      expect(where.createdAt).toEqual({ gte: new Date('2025-12-31T22:00:00.000Z') });
    });

    it('intersects with ?status= instead of overwriting it (TASK-579)', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({ unpaidInTransit: true, status: [OrderStatus.PENDING] });

      const where = prismaMock.order.count.mock.calls[0][0].where;
      // Both conditions reach the query: PENDING AND not cancelled/refunded AND unpaid.
      expect(where.status).toEqual({ in: [OrderStatus.PENDING] });
      expect(where.AND).toContainEqual(UNPAID_IN_TRANSIT);
    });

    it('intersects with ?paymentStatus= too', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({ unpaidInTransit: true, paymentStatus: PaymentStatus.PENDING });

      const where = prismaMock.order.count.mock.calls[0][0].where;
      expect(where.AND).toEqual(
        expect.arrayContaining([UNPAID_IN_TRANSIT, { paymentStatus: PaymentStatus.PENDING }]),
      );
    });

    it('does not add the payment/status compound condition when the flag is absent', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({});

      const where = prismaMock.order.count.mock.calls[0][0].where;
      expect(where.paymentStatus).toBeUndefined();
      expect(where.status).toBeUndefined();
      expect(where.AND).toBeUndefined();
    });

    // ── TASK-336: free-text search across account AND guest orders ────────────
    // An operator on the phone has an order number, an email or a phone. Since
    // guest checkout the customer's details may live on the ORDER rather than on
    // a user row, so both places must be searched or half the orders vanish.

    describe('search', () => {
      const whereFor = async (query: Parameters<typeof repository.findAll>[0]) => {
        prismaMock.$transaction.mockResolvedValue([0, []]);
        await repository.findAll(query);
        return prismaMock.order.count.mock.calls[0][0].where;
      };

      it('matches the order number as a lower-cased id prefix', async () => {
        // Every email and screen shows the order number as the first 8 chars of
        // the uuid, UPPERCASED. The operator reads back "ABC12345"; the column
        // holds "abc12345…".
        const where = await whereFor({ search: 'ABC12345' });

        expect(where.OR).toContainEqual({ id: { startsWith: 'abc12345' } });
      });

      // TASK-2051: the human number — equality on the column, digits only.
      it('matches the human number when the term is 5–9 digits', async () => {
        const where = await whereFor({ search: '10045' });

        expect(where.OR).toContainEqual({ number: 10045 });
        // The legacy prefix arm stays: 8 digits can also be an old number.
        expect(where.OR).toContainEqual({ id: { startsWith: '10045' } });
      });

      it.each([['ABC12345'], ['1234'], ['1234567890'], ['olena@example.com'], ['10045a']])(
        'adds no number arm for %s',
        async (search) => {
          const where = await whereFor({ search });

          expect(JSON.stringify(where.OR)).not.toContain('"number"');
        },
      );

      it('searches the guest email and the account email, case-insensitively', async () => {
        const where = await whereFor({ search: 'Olena@Example.com' });

        expect(where.OR).toContainEqual({
          guestEmail: { contains: 'Olena@Example.com', mode: 'insensitive' },
        });
        expect(where.OR).toContainEqual({
          user: { email: { contains: 'Olena@Example.com', mode: 'insensitive' } },
        });
      });

      // ── TASK-466: the phone arms match the NORMALISED term ──────────────────
      // The columns hold only `380XXXXXXXXX` now, so `contains` on the raw term
      // found nothing whenever the operator typed the number the way a customer
      // dictates it.

      it('searches the guest phone and the account phone, normalising the term', async () => {
        const where = await whereFor({ search: '0671112233' });

        expect(where.OR).toContainEqual({ guestPhone: { contains: '380671112233' } });
        expect(where.OR).toContainEqual({ user: { phone: { contains: '380671112233' } } });
      });

      it.each([
        ['050 111 2233', '380501112233', 'dictated with spaces, domestic form'],
        ['+380 50 111 2233', '380501112233', 'the mask the storefront renders'],
        ['0501112233', '380501112233', 'domestic, no separators'],
        ['0501', '380501', 'a leading fragment — still a prefix of the stored value'],
        ['1112233', '1112233', 'a trailing fragment — matches mid-string, unprefixed'],
      ])('%s searches for %s (%s)', async (search, expected) => {
        const where = await whereFor({ search });

        expect(where.OR).toContainEqual({ guestPhone: { contains: expected } });
        expect(where.OR).toContainEqual({ user: { phone: { contains: expected } } });
      });

      /**
       * The trap this guard exists for: `normalizeUaPhone('ivan')` is `''`, and
       * `{ contains: '' }` matches every row — a search for a customer's name
       * would have quietly returned the entire order table.
       */
      it.each([['ivan'], ['Олена'], ['olena@example.com'], ['ORD'], ['']])(
        'adds no phone arm for %s, which carries no number',
        async (search) => {
          const where = await whereFor({ search });

          const arms = JSON.stringify(where.OR ?? []);
          expect(arms).not.toContain('guestPhone');
          expect(arms).not.toContain('"phone"');
        },
      );

      it('adds no OR clause at all when nothing was searched for', async () => {
        const where = await whereFor({});

        expect(where.OR).toBeUndefined();
      });

      it('still excludes soft-deleted orders while searching', async () => {
        const where = await whereFor({ search: 'anything' });

        expect(where.deletedAt).toBeNull();
      });
    });
  });

  describe('findByUserId — multi-status filter (TASK-217)', () => {
    it('maps several statuses to status: { in: [...] } on count and page query', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findByUserId('user-1', {
        status: [OrderStatus.CANCELLED, OrderStatus.REFUNDED],
      });

      const expected = expect.objectContaining({
        userId: 'user-1',
        status: { in: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
      });
      expect(prismaMock.order.count).toHaveBeenCalledWith({ where: expected });
      expect(prismaMock.order.findMany.mock.calls[0][0].where).toEqual(expected);
    });

    it('maps a single-status array to status: { in: [...] }', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findByUserId('user-1', { status: [OrderStatus.PENDING] });

      expect(prismaMock.order.findMany.mock.calls[0][0].where).toEqual(
        expect.objectContaining({ status: { in: [OrderStatus.PENDING] } }),
      );
    });

    it('omits the status key entirely when status is absent', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findByUserId('user-1', {});

      expect(prismaMock.order.findMany.mock.calls[0][0].where).not.toHaveProperty('status');
    });

    it('omits the status key entirely when status is an empty array', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findByUserId('user-1', { status: [] });

      expect(prismaMock.order.findMany.mock.calls[0][0].where).not.toHaveProperty('status');
    });
  });

  describe('findAll — multi-status filter (TASK-250)', () => {
    it('maps a single-status array to status: { in: [...] }', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({ status: [OrderStatus.PENDING] });

      expect(prismaMock.order.count).toHaveBeenCalledWith({
        where: expect.objectContaining({ status: { in: [OrderStatus.PENDING] } }),
      });
      expect(prismaMock.order.findMany.mock.calls[0][0].where).toEqual(
        expect.objectContaining({ status: { in: [OrderStatus.PENDING] } }),
      );
    });

    it('maps a two-status array to status: { in: [...] }', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({ status: [OrderStatus.CONFIRMED, OrderStatus.PROCESSING] });

      expect(prismaMock.order.findMany.mock.calls[0][0].where).toEqual(
        expect.objectContaining({
          status: { in: [OrderStatus.CONFIRMED, OrderStatus.PROCESSING] },
        }),
      );
    });

    it('omits the status key entirely when status is absent', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({});

      expect(prismaMock.order.findMany.mock.calls[0][0].where).not.toHaveProperty('status');
    });

    it('omits the status key entirely when status is an empty array', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({ status: [] });

      expect(prismaMock.order.findMany.mock.calls[0][0].where).not.toHaveProperty('status');
    });
  });

  describe('findAll / findAllForExport — created-at range is whole Kyiv days (TASK-787)', () => {
    const kyivToday = (): string =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());

    it('dateFrom = dateTo = today covers an order placed right now', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);
      const today = kyivToday();

      await repository.findAll({ dateFrom: today, dateTo: today });

      const { createdAt } = prismaMock.order.count.mock.calls[0][0].where;
      const now = new Date();
      // Was { gte: T00:00Z, lte: T00:00Z } — an empty window, total: 0.
      expect(createdAt.gte.getTime()).toBeLessThanOrEqual(now.getTime());
      expect(createdAt.lt.getTime()).toBeGreaterThan(now.getTime());
      expect(createdAt).not.toHaveProperty('lte');
    });

    it('bounds a range by the start of the first and the end of the last Kyiv day', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({ dateFrom: '2026-09-01', dateTo: '2026-09-24' });

      expect(prismaMock.order.count.mock.calls[0][0].where.createdAt).toEqual({
        gte: new Date('2026-08-31T21:00:00.000Z'),
        lt: new Date('2026-09-24T21:00:00.000Z'),
      });
    });

    it('feeds the CSV export the same range', async () => {
      prismaMock.order.findMany.mockResolvedValue([]);

      await repository.findAllForExport({ dateFrom: '2026-09-24', dateTo: '2026-09-24' }, 100);

      expect(prismaMock.order.findMany.mock.calls[0][0].where.createdAt).toEqual({
        gte: new Date('2026-09-23T21:00:00.000Z'),
        lt: new Date('2026-09-24T21:00:00.000Z'),
      });
    });
  });

  // ── TASK-425: the queue filters ──────────────────────────────────────────
  // Payment status, payment method, and "waiting too long". The first two are
  // ordinary equality filters; the third shares the DASHBOARD's threshold, which
  // is the whole point — a chip that disagreed with the tile would be worse than
  // no chip.

  describe('findAll — payment + overdue filters (TASK-425)', () => {
    const whereFor = async (query: Parameters<typeof repository.findAll>[0]) => {
      prismaMock.$transaction.mockResolvedValue([0, []]);
      await repository.findAll(query);
      return prismaMock.order.count.mock.calls[0][0].where;
    };

    it('filters by payment status', async () => {
      const where = await whereFor({ paymentStatus: PaymentStatus.FAILED });

      expect(where.AND).toContainEqual({ paymentStatus: PaymentStatus.FAILED });
    });

    it('filters by payment method', async () => {
      const where = await whereFor({ paymentMethod: PaymentMethod.ONLINE });

      expect(where.AND).toContainEqual({ paymentMethod: PaymentMethod.ONLINE });
    });

    it('keeps an explicit payment status alongside the unpaidInTransit preset', async () => {
      // Both live in AND (TASK-579). Assigning both to the same key would have
      // made one silently vanish.
      const where = await whereFor({
        unpaidInTransit: true,
        paymentStatus: PaymentStatus.PENDING,
      });

      expect(where.AND).toContainEqual({
        balanceKop: { gt: 0 },
        status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
      });
      expect(where.AND).toContainEqual({ paymentStatus: PaymentStatus.PENDING });
    });

    it('filters overdue PENDING orders using the dashboard threshold', async () => {
      const before = Date.now();
      const where = await whereFor({ pendingOverdue: true });
      const after = Date.now();

      const clause = (where.AND as Array<{ status: string; createdAt: { lt: Date } }>)[0];
      expect(clause.status).toBe(OrderStatus.PENDING);
      // The cut-off is PENDING_STALE_HOURS ago — asserted as a window rather than
      // an exact instant, since the repository reads the clock itself.
      const staleMs = PENDING_STALE_HOURS * 60 * 60 * 1000;
      expect(clause.createdAt.lt.getTime()).toBeGreaterThanOrEqual(before - staleMs);
      expect(clause.createdAt.lt.getTime()).toBeLessThanOrEqual(after - staleMs);
    });

    it('adds no AND clause when none of the three filters is set', async () => {
      const where = await whereFor({});

      expect(where.AND).toBeUndefined();
    });

    it('composes every queue filter at once', async () => {
      const where = await whereFor({
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.ON_DELIVERY,
        pendingOverdue: true,
      });

      expect(where.AND).toHaveLength(3);
    });
  });

  describe('findAllForExport (TASK-425)', () => {
    it('applies the SAME where clause as the list, capped and newest-first', async () => {
      prismaMock.order.findMany.mockResolvedValue([]);

      await repository.findAllForExport(
        { search: 'ABC12345', paymentStatus: PaymentStatus.PAID },
        5000,
      );

      const call = prismaMock.order.findMany.mock.calls[0][0];
      expect(call.where.deletedAt).toBeNull();
      expect(call.where.OR).toContainEqual({ id: { startsWith: 'abc12345' } });
      expect(call.where.AND).toContainEqual({ paymentStatus: PaymentStatus.PAID });
      expect(call.orderBy).toEqual({ createdAt: 'desc' });
      expect(call.take).toBe(5000);
    });

    it('reads one row per ORDER — never the admin include', async () => {
      prismaMock.order.findMany.mockResolvedValue([]);

      await repository.findAllForExport({}, 10);

      const call = prismaMock.order.findMany.mock.calls[0][0];
      // A `select`, not an `include`: the export reads thousands of orders, and
      // the admin include would drag every line, add-on, product and image along.
      expect(call.include).toBeUndefined();
      expect(call.select.items).toBeUndefined();
      expect(call.select._count).toEqual({ select: { items: true } });
    });
  });

  describe('delivery filters and facets (TASK-648)', () => {
    const POINT_ID = '6f1c1f4e-6d8c-4c86-9d57-2a3f5f0c9a11';
    const whereFor = async (query: Parameters<typeof repository.findAll>[0]) => {
      prismaMock.$transaction.mockResolvedValue([0, []]);
      await repository.findAll(query);
      return prismaMock.order.count.mock.calls[0][0].where;
    };

    it('filters the list by one or more delivery methods', async () => {
      const where = await whereFor({ deliveryMethod: ['PICKUP', 'COURIER'] });

      expect(where.AND).toContainEqual({ deliveryMethod: { in: ['PICKUP', 'COURIER'] } });
    });

    it('filters the list by pickup point', async () => {
      const where = await whereFor({ pickupPointId: POINT_ID });

      expect(where.AND).toContainEqual({ pickupPointId: POINT_ID });
    });

    it('treats an empty method list as no filter', async () => {
      const where = await whereFor({ deliveryMethod: [] });

      expect(where.AND).toBeUndefined();
    });

    it('applies the same delivery filters to the CSV export', async () => {
      prismaMock.order.findMany.mockResolvedValue([]);

      await repository.findAllForExport({ deliveryMethod: ['OTHER'], pickupPointId: POINT_ID }, 10);

      const call = prismaMock.order.findMany.mock.calls[0][0];
      expect(call.where.AND).toContainEqual({ deliveryMethod: { in: ['OTHER'] } });
      expect(call.where.AND).toContainEqual({ pickupPointId: POINT_ID });
      // The column the CSV prints.
      expect(call.select.deliveryMethod).toBe(true);
    });

    describe('countByDeliveryMethod', () => {
      it('groups by method under every OTHER filter, never its own, and fills all four keys', async () => {
        prismaMock.order.groupBy.mockResolvedValue([
          { deliveryMethod: 'PICKUP', _count: { _all: 3 } },
          { deliveryMethod: 'NOVA_POSHTA', _count: { _all: 7 } },
        ]);

        const counts = await repository.countByDeliveryMethod({
          deliveryMethod: ['PICKUP'],
          paymentMethod: PaymentMethod.ON_DELIVERY,
          search: 'ABC12345',
        });

        expect(counts).toEqual({ NOVA_POSHTA: 7, PICKUP: 3, COURIER: 0, OTHER: 0 });

        const call = prismaMock.order.groupBy.mock.calls[0][0];
        expect(call.by).toEqual(['deliveryMethod']);
        expect(call._count).toEqual({ _all: true });
        // Standard facet semantics: the other filters narrow the counts…
        expect(call.where.deletedAt).toBeNull();
        expect(call.where.OR).toContainEqual({ id: { startsWith: 'abc12345' } });
        expect(call.where.AND).toContainEqual({ paymentMethod: PaymentMethod.ON_DELIVERY });
        // …while the method filter itself does not, or every other chip would read 0.
        expect(JSON.stringify(call.where)).not.toContain('deliveryMethod');
      });

      it('keeps the pickup-point filter (it is not the facet being counted)', async () => {
        prismaMock.order.groupBy.mockResolvedValue([]);

        const counts = await repository.countByDeliveryMethod({ pickupPointId: POINT_ID });

        expect(counts).toEqual({ NOVA_POSHTA: 0, PICKUP: 0, COURIER: 0, OTHER: 0 });
        expect(prismaMock.order.groupBy.mock.calls[0][0].where.AND).toContainEqual({
          pickupPointId: POINT_ID,
        });
      });
    });
  });

  describe('findAll — sorting (TASK-147)', () => {
    it('defaults to createdAt desc when no sort is provided', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({});

      expect(prismaMock.order.findMany.mock.calls[0][0].orderBy).toEqual({
        createdAt: 'desc',
      });
    });

    it('sorts by an allow-listed field + order', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({ sortBy: 'total', sortOrder: 'asc' });

      expect(prismaMock.order.findMany.mock.calls[0][0].orderBy).toEqual({
        total: 'asc',
      });
    });

    it('falls back to createdAt for an unknown sort field', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({ sortBy: 'bogus', sortOrder: 'asc' });

      expect(prismaMock.order.findMany.mock.calls[0][0].orderBy).toEqual({
        createdAt: 'asc',
      });
    });
  });

  /**
   * The derived-mark filters (TASK-470 / 471).
   *
   * Two properties are worth a test each, and they are different properties.
   *
   * The first is that every one of them goes through the `AND` array. TASK-579
   * is an open defect exactly here: `unpaidInTransit` assigns `where.status` and
   * `where.paymentStatus` directly, over the top of whatever the literal above
   * already put there. A mark filter written the same way would be swallowed
   * whole by a preset the operator had also switched on — and a filter that is
   * visibly lit on screen while being absent from the query is worse than one
   * that never worked at all.
   *
   * The second is that the conditions ARE the catalogue's. These are the same
   * four sentences the admin panel re-states to decide which chip to draw on a
   * row; if the two ever disagree, the list shows rows without the chip that put
   * them there.
   */
  describe('findAll — the derived-mark filters (TASK-470/471)', () => {
    const NOW = new Date('2026-09-14T12:00:00.000Z');

    const whereFor = async (query: Parameters<typeof repository.findAll>[0]) => {
      prismaMock.$transaction.mockResolvedValue([0, []]);
      await repository.findAll(query);
      return prismaMock.order.count.mock.calls[0][0].where;
    };

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(NOW);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('«Борг» is a DELIVERED order with a positive ledger balance (R2 A4)', async () => {
      const where = await whereFor({ hasDebt: true });

      expect(where.AND).toContainEqual({
        balanceKop: { gt: 0 },
        status: OrderStatus.DELIVERED,
      });
    });

    it('«Переплата» is any order the shop owes money back — a negative balance (TASK-2395)', async () => {
      const where = await whereFor({ owedToCustomer: true });

      expect(where.AND).toContainEqual({ balanceKop: { lt: 0 } });
    });

    // TASK-2395: the money flow report's balances count live orders only, and its
    // links land here — a soft-deleted order must be out of both chips too.
    it.each([[{ hasDebt: true }], [{ owedToCustomer: true }]])(
      'keeps soft-deleted orders out of %j',
      async (query) => {
        const where = await whereFor(query);

        expect(where.deletedAt).toBeNull();
      },
    );

    it('«Очікує оплати» is a timed-reservation PENDING order whose deadline is still ahead', async () => {
      const where = await whereFor({ awaitingPayment: true });

      expect(where.AND).toContainEqual({
        paymentMethod: { in: [PaymentMethod.ONLINE, PaymentMethod.INSTALLMENTS] },
        paymentStatus: PaymentStatus.PENDING,
        reservationExpiresAt: { gt: NOW },
      });
    });

    it('«Резерв сплив» is the same triple with the deadline behind us', async () => {
      const where = await whereFor({ reservationExpired: true });

      expect(where.AND).toContainEqual({
        paymentMethod: { in: [PaymentMethod.ONLINE, PaymentMethod.INSTALLMENTS] },
        paymentStatus: PaymentStatus.PENDING,
        reservationExpiresAt: { lte: NOW },
      });
    });

    it('includes BNPL — the worker cancels those too, so they must be visible', async () => {
      // `resolveReservationDeadline` gives INSTALLMENTS a deadline and
      // `findExpiredReservations` cancels on IN (ONLINE, INSTALLMENTS). Filtering
      // on `= ONLINE` hid exactly the orders about to be auto-cancelled (review
      // of plan 180).
      const where = await whereFor({ awaitingPayment: true });

      const methods = (where.AND as Array<Record<string, { in?: unknown[] }>>)
        .map((clause) => clause.paymentMethod)
        .filter(Boolean);
      expect(methods[0]?.in).toContain(PaymentMethod.INSTALLMENTS);
    });

    it('splits the reservation window at ONE instant, not two', async () => {
      // `gt` and `lte` against the same `now`, so an order cannot fall into both
      // halves or into neither because the clock moved between two `new Date()`s.
      const where = await whereFor({ awaitingPayment: true, reservationExpired: true });

      const deadlines = (where.AND as Array<Record<string, unknown>>)
        .map((clause) => clause.reservationExpiresAt)
        .filter(Boolean);
      expect(deadlines).toEqual([{ gt: NOW }, { lte: NOW }]);
    });

    it('«Позиція недоступна» asks about the product, and skips ended orders', async () => {
      const where = await whereFor({ hasUnavailableItems: true });

      expect(where.AND).toContainEqual({
        status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
        OR: [
          {
            items: {
              some: {
                product: {
                  OR: [{ deletedAt: { not: null } }, { isActive: false }, { stock: { lt: 0 } }],
                },
              },
            },
          },
          { restockedAt: { not: null } },
        ],
      });
    });

    it('survives the unpaidInTransit preset instead of being overwritten by it', async () => {
      // TASK-579's failure mode, asserted rather than assumed: preset and mark
      // are both AND arms, so neither can overwrite the other.
      const where = await whereFor({ unpaidInTransit: true, hasDebt: true });

      expect(where.AND).toContainEqual({
        balanceKop: { gt: 0 },
        status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
      });
      expect(where.AND).toContainEqual({
        balanceKop: { gt: 0 },
        status: OrderStatus.DELIVERED,
      });
    });

    it('adds no AND clause at all when no mark is filtered on', async () => {
      const where = await whereFor({});

      expect(where.AND).toBeUndefined();
    });

    // TASK-352 (c): the deep-link target of the «Оплачено після скасування»
    // tile — the same predicate the dashboard counts.
    it('filters to late-paid orders still cancelled with the money still PAID', async () => {
      const where = await whereFor({ paidAfterCancel: true });

      expect(where.AND).toContainEqual({
        status: OrderStatus.CANCELLED,
        paymentStatus: PaymentStatus.PAID,
        statusHistory: { some: { note: OrderHistoryNote.PAID_AFTER_CANCEL } },
      });
    });
  });

  /**
   * TASK-470: the admin read has to JOIN what the mark is derived from.
   *
   * Without these three columns `OrderEntity` reports `unavailableItemIds` as
   * absent — which is the correct answer to a question that was never asked, and
   * means the chip silently never renders. The failure is invisible from the UI
   * side: the field is optional, so nothing throws and nothing logs.
   */
  describe('findAll — the availability join (TASK-470)', () => {
    it('joins deletedAt / isActive / stock on each line product', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({});

      const include = prismaMock.order.findMany.mock.calls[0][0].include;
      expect(include.items.select.product.select).toMatchObject({
        deletedAt: true,
        isActive: true,
        stock: true,
      });
    });

    it('keeps the fields the order card already renders', async () => {
      prismaMock.$transaction.mockResolvedValue([0, []]);

      await repository.findAll({});

      const include = prismaMock.order.findMany.mock.calls[0][0].include;
      expect(include.items.select.product.select).toMatchObject({
        name: true,
        slug: true,
      });
      expect(include.items.select.addons).toBeDefined();
    });
  });

  // ─── claimGuestOrders (TASK-338, wired by TASK-485) ─────────────────────────

  describe('claimGuestOrders', () => {
    beforeEach(() => {
      prismaMock.order.updateMany.mockResolvedValue({ count: 2 });
    });

    it('writes ONLY the owner — the guest contact columns are left alone', async () => {
      await repository.claimGuestOrders('user-uuid-1', 'guest@example.com');

      // B-5 §5: the guest block is the snapshot of what was actually typed at
      // checkout, and it is what the emailed status link and the public
      // number+phone form (TASK-483) still answer to. Clearing it on claim would
      // silently rewrite history and break both of those routes into the order.
      const { data } = prismaMock.order.updateMany.mock.calls[0][0];
      expect(data).toEqual({ userId: 'user-uuid-1' });
    });

    it('claims only unowned, live orders placed with that exact address', async () => {
      await repository.claimGuestOrders('user-uuid-1', 'guest@example.com');

      const { where } = prismaMock.order.updateMany.mock.calls[0][0];
      // `userId: null` is what makes the call idempotent AND is the security
      // boundary: without it, verifying an address would reassign orders that
      // already belong to somebody else.
      expect(where).toEqual({
        userId: null,
        guestEmail: 'guest@example.com',
        deletedAt: null,
      });
    });

    it('reports how many moved, so the caller can say so', async () => {
      await expect(repository.claimGuestOrders('user-uuid-1', 'guest@example.com')).resolves.toBe(
        2,
      );
    });
  });

  // ─── TASK-786: the admin details edit is ONE conditional write ──────────────

  describe('updateDetails', () => {
    const address = { firstName: 'Олена', lastName: 'Коваль', city: 'Львів' } as never;
    const version = new Date('2026-07-28T10:15:30.000Z');

    beforeEach(() => {
      prismaMock.order.findUniqueOrThrow.mockResolvedValue({ id: 'order-1' });
    });

    it('writes the address, waybill and notes in one statement guarded by version and pre-shipment status', async () => {
      prismaMock.order.updateMany.mockResolvedValue({ count: 1 });

      await repository.updateDetails(
        'order-1',
        { shippingAddress: address, trackingNumber: '20450000000001', internalNotes: 'x' },
        { expectedUpdatedAt: version },
      );

      expect(prismaMock.order.updateMany).toHaveBeenCalledTimes(1);
      expect(prismaMock.order.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'order-1',
          updatedAt: version,
          // The service checked this on its read; the WHERE re-checks it at
          // write time, so a shipment committed in between cannot be edited.
          status: { in: [OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING] },
        },
        data: {
          shippingAddress: address,
          trackingNumber: '20450000000001',
          internalNotes: 'x',
        },
      });
      expect(prismaMock.order.update).not.toHaveBeenCalled();
    });

    it('throws ORDER_STALE and writes nothing when the guarded row moved on', async () => {
      prismaMock.order.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        repository.updateDetails(
          'order-1',
          { shippingAddress: address, trackingNumber: '20450000000001' },
          { expectedUpdatedAt: version },
        ),
      ).rejects.toMatchObject({ response: { error: 'ORDER_STALE' } });
      expect(prismaMock.order.findUniqueOrThrow).not.toHaveBeenCalled();
    });

    it('guards an address edit by status even without a version token', async () => {
      prismaMock.order.updateMany.mockResolvedValue({ count: 1 });

      await repository.updateDetails('order-1', { shippingAddress: address });

      expect(prismaMock.order.updateMany.mock.calls[0][0].where).toEqual({
        id: 'order-1',
        status: { in: [OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING] },
      });
    });

    it('does not restrict a waybill-only edit by status', async () => {
      prismaMock.order.updateMany.mockResolvedValue({ count: 1 });

      await repository.updateDetails(
        'order-1',
        { trackingNumber: '20450000000001' },
        { expectedUpdatedAt: version },
      );

      expect(prismaMock.order.updateMany.mock.calls[0][0].where).toEqual({
        id: 'order-1',
        updatedAt: version,
      });
    });

    it('writes a method change and a cleared pickup point in the same guarded statement', async () => {
      prismaMock.order.updateMany.mockResolvedValue({ count: 1 });

      await repository.updateDetails('order-1', {
        shippingAddress: address,
        deliveryMethod: 'NOVA_POSHTA',
        pickupPointId: null,
      });

      expect(prismaMock.order.updateMany.mock.calls[0][0].data).toEqual({
        shippingAddress: address,
        deliveryMethod: 'NOVA_POSHTA',
        pickupPointId: null,
      });
    });

    // AD-ORD-86 / TASK-1019: a shipping cost moves the money — total and
    // balance in the same transaction, under the order lock, like every
    // ledger write (R2 A2).
    describe('with a shipping cost', () => {
      const PRE_SHIPMENT = {
        in: [OrderStatus.PENDING, OrderStatus.CONFIRMED, OrderStatus.PROCESSING],
      };
      let tx: ReturnType<typeof makeTx>;

      beforeEach(() => {
        tx = makeTx();
        tx.order.findUniqueOrThrow
          .mockResolvedValueOnce({
            total: new Prisma.Decimal('530.00'),
            shippingCost: new Prisma.Decimal('30.00'),
          })
          .mockResolvedValueOnce({ id: 'order-1', total: new Prisma.Decimal('680.00') });
        prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
        moneyMock.lockOrder.mockResolvedValue({ id: 'order-1' });
        moneyMock.recompute.mockResolvedValue({});
      });

      it('replaces the old cost in the total, then recomputes the balance — locked first', async () => {
        tx.order.updateMany.mockResolvedValue({ count: 1 });

        const result = await repository.updateDetails(
          'order-1',
          { shippingAddress: address, shippingCost: 180 },
          { expectedUpdatedAt: version, changedBy: 'admin-1' },
        );

        expect(moneyMock.lockOrder).toHaveBeenCalledWith(tx, 'order-1');
        expect(moneyMock.lockOrder.mock.invocationCallOrder[0]).toBeLessThan(
          tx.order.updateMany.mock.invocationCallOrder[0],
        );
        const call = tx.order.updateMany.mock.calls[0][0];
        expect(call.where).toEqual({ id: 'order-1', updatedAt: version, status: PRE_SHIPMENT });
        expect(call.data.shippingAddress).toBe(address);
        expect(call.data.shippingCost.toString()).toBe('180');
        // 530 − 30 + 180: the goods, discount and add-ons are untouched.
        expect(call.data.total.toString()).toBe('680');
        expect(moneyMock.recompute).toHaveBeenCalledWith(tx, 'order-1', 'admin-1');
        expect(moneyMock.recompute.mock.invocationCallOrder[0]).toBeGreaterThan(
          tx.order.updateMany.mock.invocationCallOrder[0],
        );
        expect(result).toEqual({ id: 'order-1', total: new Prisma.Decimal('680.00') });
        // Nothing outside the transaction.
        expect(prismaMock.order.updateMany).not.toHaveBeenCalled();
      });

      it('throws ORDER_STALE and recomputes nothing when the guarded row moved on', async () => {
        tx.order.updateMany.mockResolvedValue({ count: 0 });

        await expect(
          repository.updateDetails(
            'order-1',
            { shippingAddress: address, shippingCost: 180 },
            { expectedUpdatedAt: version },
          ),
        ).rejects.toMatchObject({ response: { error: 'ORDER_STALE' } });
        expect(moneyMock.recompute).not.toHaveBeenCalled();
      });

      it('refuses to re-price while the buyer holds a live LiqPay link (review R3)', async () => {
        tx.payment.count.mockResolvedValue(1);

        await expect(
          repository.updateDetails(
            'order-1',
            { shippingAddress: address, shippingCost: 180 },
            { expectedUpdatedAt: version },
          ),
        ).rejects.toMatchObject({ response: { error: 'ORDER_PAYMENT_IN_PROGRESS' } });
        expect(tx.payment.count).toHaveBeenCalledWith({
          where: { orderId: 'order-1', status: 'PENDING' },
        });
        expect(tx.order.updateMany).not.toHaveBeenCalled();
        expect(moneyMock.recompute).not.toHaveBeenCalled();
      });

      it('lets a same-price delivery edit through a live LiqPay link', async () => {
        tx.payment.count.mockResolvedValue(1);
        tx.order.updateMany.mockResolvedValue({ count: 1 });

        await repository.updateDetails(
          'order-1',
          { shippingAddress: address, shippingCost: 30 },
          { expectedUpdatedAt: version },
        );

        expect(tx.payment.count).not.toHaveBeenCalled();
        expect(tx.order.updateMany).toHaveBeenCalled();
      });

      // TASK-2375: re-pricing an order the shop already took money for moves the
      // balance — only with `payments:correct`, and only once the operator saw
      // the numbers. Both decided under the lock, from the row it read.
      describe('on an order with money received (TASK-2375)', () => {
        const paid = (overrides: Record<string, unknown> = {}) => ({
          total: new Prisma.Decimal('530.00'),
          shippingCost: new Prisma.Decimal('30.00'),
          paidKop: 53_000,
          refundedKop: 0,
          returnCreditKop: 0,
          balanceKop: 0,
          status: OrderStatus.CONFIRMED,
          ...overrides,
        });

        beforeEach(() => {
          tx.order.findUniqueOrThrow
            .mockReset()
            .mockResolvedValueOnce(paid())
            .mockResolvedValueOnce({ id: 'order-1', total: new Prisma.Decimal('680.00') });
          tx.order.updateMany.mockResolvedValue({ count: 1 });
        });

        it('reads the money columns under the lock', async () => {
          await repository.updateDetails(
            'order-1',
            { shippingCost: 180 },
            { mayCorrectPayments: true, confirmBalanceChange: true },
          );

          expect(tx.order.findUniqueOrThrow.mock.calls[0][0].select).toMatchObject({
            paidKop: true,
            refundedKop: true,
            returnCreditKop: true,
            balanceKop: true,
            status: true,
          });
        });

        it('refuses without payments:correct (403) and writes nothing', async () => {
          await expect(
            repository.updateDetails(
              'order-1',
              { shippingCost: 180 },
              { mayCorrectPayments: false, confirmBalanceChange: true },
            ),
          ).rejects.toMatchObject({
            status: 403,
            response: { error: 'ORDER_PRICE_CHANGE_FORBIDDEN' },
          });
          expect(tx.order.updateMany).not.toHaveBeenCalled();
          expect(moneyMock.recompute).not.toHaveBeenCalled();
        });

        it('asks for confirmation (409) with the totals and balances, and writes nothing', async () => {
          await expect(
            repository.updateDetails(
              'order-1',
              { shippingCost: 180 },
              { mayCorrectPayments: true },
            ),
          ).rejects.toMatchObject({
            status: 409,
            response: { error: 'ORDER_BALANCE_CHANGE_UNCONFIRMED' },
            // 530 → 680; paid 530, so the buyer now owes the 150 of delivery.
            balanceChange: {
              totalBeforeKop: 53_000,
              totalAfterKop: 68_000,
              balanceBeforeKop: 0,
              balanceAfterKop: 15_000,
            },
          });
          expect(tx.order.updateMany).not.toHaveBeenCalled();
          expect(moneyMock.recompute).not.toHaveBeenCalled();
        });

        it('names a balance the shop owes back when the price drops', async () => {
          await expect(
            repository.updateDetails('order-1', { shippingCost: 0 }, { mayCorrectPayments: true }),
          ).rejects.toMatchObject({
            balanceChange: {
              totalBeforeKop: 53_000,
              totalAfterKop: 50_000,
              balanceBeforeKop: 0,
              balanceAfterKop: -3_000,
            },
          });
        });

        it('derives the balance after the way recompute does — net of refunds and credits', async () => {
          tx.order.findUniqueOrThrow.mockReset().mockResolvedValueOnce(
            paid({
              paidKop: 40_000,
              refundedKop: 5_000,
              returnCreditKop: 2_000,
              balanceKop: 16_000,
            }),
          );

          await expect(
            repository.updateDetails(
              'order-1',
              { shippingCost: 180 },
              { mayCorrectPayments: true },
            ),
          ).rejects.toMatchObject({
            // due 68 000 − 2 000 credit, − 40 000 paid + 5 000 refunded.
            balanceChange: { balanceBeforeKop: 16_000, balanceAfterKop: 31_000 },
          });
        });

        it('writes and recomputes once confirmed by an operator holding payments:correct', async () => {
          await repository.updateDetails(
            'order-1',
            { shippingCost: 180 },
            { changedBy: 'admin-1', mayCorrectPayments: true, confirmBalanceChange: true },
          );

          expect(tx.order.updateMany.mock.calls[0][0].data.total.toString()).toBe('680');
          expect(moneyMock.recompute).toHaveBeenCalledWith(tx, 'order-1', 'admin-1');
        });

        it('lets a same-price edit through without permission or confirmation', async () => {
          await repository.updateDetails('order-1', { shippingCost: 30 }, {});

          expect(tx.order.updateMany).toHaveBeenCalled();
        });

        it('still answers a live LiqPay link first — the money is not settled yet', async () => {
          tx.payment.count.mockResolvedValue(1);

          await expect(
            repository.updateDetails('order-1', { shippingCost: 180 }, {}),
          ).rejects.toMatchObject({ response: { error: 'ORDER_PAYMENT_IN_PROGRESS' } });
        });
      });

      it('re-prices an unpaid order without permission or confirmation (TASK-2375)', async () => {
        tx.order.findUniqueOrThrow
          .mockReset()
          .mockResolvedValueOnce({
            total: new Prisma.Decimal('530.00'),
            shippingCost: new Prisma.Decimal('30.00'),
            paidKop: 0,
            refundedKop: 0,
            returnCreditKop: 0,
            balanceKop: 53_000,
            status: OrderStatus.PENDING,
          })
          .mockResolvedValueOnce({ id: 'order-1' });
        tx.order.updateMany.mockResolvedValue({ count: 1 });

        await repository.updateDetails('order-1', { shippingCost: 180 }, {});

        expect(tx.order.updateMany).toHaveBeenCalled();
      });
    });
  });

  // ─── TASK-2048: «Створити копію» — cancel, copy and offset in ONE transaction ─

  describe('createManualCopy', () => {
    const copyParams = {
      userId: 'user-uuid-1',
      items: [{ productId: 'product-uuid-1', quantity: 1, price: '500.00', name: 'Case' }],
      shippingAddress: baseParams.shippingAddress as never,
      deliveryMethod: 'OTHER' as const,
    };

    /** A source order in `status` holding one unit of product-uuid-1, and its copy. */
    const seedCopyTx = ({
      status = OrderStatus.PROCESSING,
      paidKop = 0,
      refundedKop = 0,
      copyTotal = '500.00',
    }: {
      status?: OrderStatus;
      paidKop?: number;
      refundedKop?: number;
      copyTotal?: string;
    } = {}) => {
      const tx = {
        ...makeTx(),
        // The live-row check after the lock (verifier, TASK-2048).
        order: { ...makeTx().order, findFirst: jest.fn().mockResolvedValue({ id: 'source-1' }) },
      };
      const calls: string[] = [];
      moneyMock.lockOrder.mockImplementation(async (_tx: unknown, id: string) => {
        calls.push(`lock:${id}`);
        return { id, status, totalKop: 50_000, updatedAt: new Date() };
      });
      tx.order.findUniqueOrThrow.mockImplementation(async ({ where }: { where: { id: string } }) =>
        where.id === 'source-1'
          ? {
              id: 'source-1',
              status,
              items: [{ productId: 'product-uuid-1', quantity: 1, product: { slug: 'case' } }],
            }
          : { id: 'copy-1', total: copyTotal, items: [] },
      );
      tx.order.updateMany.mockResolvedValue({ count: 1 });
      tx.order.create.mockImplementation(async () => {
        calls.push('create:copy');
        return { id: 'copy-1', total: { toString: () => copyTotal }, items: [] };
      });
      returnStockMock.mockImplementation(async () => {
        calls.push('stock:release');
      });
      takeStockMock.mockImplementation(async () => {
        calls.push('stock:reserve');
        return 1;
      });
      tx.discountRedemption.findUnique.mockResolvedValue(null);
      moneyMock.totalsFromLedger.mockResolvedValue({ paidKop, refundedKop });
      moneyMock.insertEntry.mockImplementation(
        async (_tx: unknown, input: { orderId: string; kind: string }) => {
          calls.push(`money:${input.kind}:${input.orderId}`);
        },
      );
      moneyMock.recompute.mockImplementation(async (_tx: unknown, id: string) => {
        calls.push(`recompute:${id}`);
      });
      prismaMock.$transaction.mockImplementation(async (cb: (t: typeof tx) => unknown) => cb(tx));
      return { tx, calls };
    };

    it('locks the original, releases its stock, THEN reserves for the copy', async () => {
      const { calls } = seedCopyTx();

      await repository.createManualCopy(
        copyParams,
        { sourceOrderId: 'source-1', cancelOriginal: true },
        'admin-uuid-1',
      );

      expect(calls[0]).toBe('lock:source-1');
      // The last unit on the shelf can move: the release comes first.
      expect(calls.indexOf('stock:release')).toBeLessThan(calls.indexOf('stock:reserve'));
      expect(calls.indexOf('stock:release')).toBeLessThan(calls.indexOf('create:copy'));
    });

    it('cancels the original and links the copy to it, a history note on each', async () => {
      const { tx } = seedCopyTx();

      await repository.createManualCopy(
        copyParams,
        { sourceOrderId: 'source-1', cancelOriginal: true },
        'admin-uuid-1',
      );

      expect(tx.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'source-1', restockedAt: null },
        data: { status: OrderStatus.CANCELLED, restockedAt: expect.any(Date) },
      });
      expect(tx.order.create.mock.calls[0][0].data.copiedFromId).toBe('source-1');
      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderId: 'source-1',
          fromStatus: OrderStatus.PROCESSING,
          toStatus: OrderStatus.CANCELLED,
          note: OrderHistoryNote.COPIED_TO_ORDER,
        }),
      });
      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderId: 'copy-1',
          fromStatus: null,
          toStatus: OrderStatus.PENDING,
          note: OrderHistoryNote.COPY_OF_ORDER,
        }),
      });
    });

    it('refuses with 409 when the original is no longer pre-shipment — nothing is written', async () => {
      const { tx } = seedCopyTx({ status: OrderStatus.SHIPPED });

      await expect(
        repository.createManualCopy(
          copyParams,
          { sourceOrderId: 'source-1', cancelOriginal: true },
          'admin-uuid-1',
        ),
      ).rejects.toMatchObject({
        response: { error: 'ORDER_COPY_ORIGINAL_NOT_CANCELLABLE' },
      });

      expect(tx.order.create).not.toHaveBeenCalled();
      expect(returnStockMock).not.toHaveBeenCalled();
      expect(takeStockMock).not.toHaveBeenCalled();
    });

    it('moves the paid money as an offset pair, capped by the copy total, and recomputes both', async () => {
      const { calls } = seedCopyTx({ paidKop: 80_000, copyTotal: '500.00' });

      const result = await repository.createManualCopy(
        copyParams,
        { sourceOrderId: 'source-1', cancelOriginal: true },
        'admin-uuid-1',
      );

      expect(moneyMock.insertEntry).toHaveBeenCalledWith(expect.anything(), {
        orderId: 'source-1',
        kind: MoneyEntryKind.OFFSET_TO_ORDER,
        amountKop: 50_000,
        counterpartOrderId: 'copy-1',
        actorId: 'admin-uuid-1',
      });
      expect(moneyMock.insertEntry).toHaveBeenCalledWith(expect.anything(), {
        orderId: 'copy-1',
        kind: MoneyEntryKind.OFFSET_FROM_ORDER,
        amountKop: 50_000,
        counterpartOrderId: 'source-1',
        actorId: 'admin-uuid-1',
      });
      // Both orders are recomputed after the pair is written.
      const lastOffset = calls.lastIndexOf('money:OFFSET_FROM_ORDER:copy-1');
      expect(calls.lastIndexOf('recompute:source-1')).toBeGreaterThan(lastOffset);
      expect(calls.lastIndexOf('recompute:copy-1')).toBeGreaterThan(lastOffset);
      expect(result.offsetKop).toBe(50_000);
    });

    it('writes no offset when nothing was paid', async () => {
      seedCopyTx({ paidKop: 0 });

      const result = await repository.createManualCopy(
        copyParams,
        { sourceOrderId: 'source-1', cancelOriginal: true },
        'admin-uuid-1',
      );

      expect(moneyMock.insertEntry).not.toHaveBeenCalled();
      expect(result.offsetKop).toBe(0);
    });

    // Verifier findings on TASK-2048.
    it('reports «replaced» only for the cancel made by THIS copy', async () => {
      seedCopyTx({ status: OrderStatus.CANCELLED });
      const already = await repository.createManualCopy(
        copyParams,
        { sourceOrderId: 'source-1', cancelOriginal: false },
        'admin-uuid-1',
      );
      expect(already.replaced).toBe(false);

      seedCopyTx();
      const now = await repository.createManualCopy(
        copyParams,
        { sourceOrderId: 'source-1', cancelOriginal: true },
        'admin-uuid-1',
      );
      expect(now.replaced).toBe(true);
    });

    it('runs the caller’s hook inside the copy transaction, with the copy and the verdict', async () => {
      const { tx, calls } = seedCopyTx();
      const hook = jest.fn(async () => {
        calls.push('hook');
      });

      await repository.createManualCopy(
        copyParams,
        { sourceOrderId: 'source-1', cancelOriginal: true },
        'admin-uuid-1',
        hook,
      );

      expect(hook).toHaveBeenCalledWith(tx, expect.objectContaining({ id: 'copy-1' }), {
        replaced: true,
      });
      // After both orders are settled, still inside the transaction.
      expect(calls.indexOf('hook')).toBeGreaterThan(calls.lastIndexOf('recompute:copy-1'));
    });

    it('is a 404 when the original was deleted before the lock — nothing written', async () => {
      const { tx } = seedCopyTx();
      tx.order.findFirst.mockResolvedValue(null);

      await expect(
        repository.createManualCopy(
          copyParams,
          { sourceOrderId: 'source-1', cancelOriginal: true },
          'admin-uuid-1',
        ),
      ).rejects.toThrow(NotFoundException);
      expect(tx.order.findFirst).toHaveBeenCalledWith({
        where: { id: 'source-1', deletedAt: null },
        select: { id: true },
      });
      expect(tx.order.updateMany).not.toHaveBeenCalled();
      expect(tx.order.create).not.toHaveBeenCalled();
      expect(returnStockMock).not.toHaveBeenCalled();
    });

    it('offsets from an order that was ALREADY cancelled, without cancelling it again', async () => {
      const { tx } = seedCopyTx({ status: OrderStatus.CANCELLED, paidKop: 20_000 });

      await repository.createManualCopy(
        copyParams,
        { sourceOrderId: 'source-1', cancelOriginal: false },
        'admin-uuid-1',
      );

      expect(returnStockMock).not.toHaveBeenCalled();
      // The note still lands on the original: current → current.
      expect(tx.orderStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderId: 'source-1',
          fromStatus: OrderStatus.CANCELLED,
          toStatus: OrderStatus.CANCELLED,
          note: OrderHistoryNote.COPIED_TO_ORDER,
        }),
      });
      expect(moneyMock.insertEntry).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ kind: MoneyEntryKind.OFFSET_TO_ORDER, amountKop: 20_000 }),
      );
    });

    it('moves no money off a live original that stays live (no cancel)', async () => {
      seedCopyTx({ status: OrderStatus.PENDING, paidKop: 20_000 });

      await repository.createManualCopy(
        copyParams,
        { sourceOrderId: 'source-1', cancelOriginal: false },
        'admin-uuid-1',
      );

      expect(returnStockMock).not.toHaveBeenCalled();
      expect(moneyMock.insertEntry).not.toHaveBeenCalled();
    });

    it('rolls the cancel back with the copy when the copy cannot reserve its stock', async () => {
      seedCopyTx();
      takeStockMock.mockResolvedValue(0);

      await expect(
        repository.createManualCopy(
          copyParams,
          { sourceOrderId: 'source-1', cancelOriginal: true },
          'admin-uuid-1',
        ),
      ).rejects.toThrow(OrderLinesRefusedException);
      // One transaction for both: the throw is what makes Postgres undo the cancel.
      expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
      expect(moneyMock.insertEntry).not.toHaveBeenCalled();
    });
  });
});
