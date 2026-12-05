import { ConflictException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import {
  DeliveryMethod,
  MoneyDirection,
  MoneyEntryKind,
  OrderHistoryNote,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  ReturnDecision,
  ReturnStatus,
  UserRole,
} from '@prisma/client';
import { PinoLogger } from 'nestjs-pino';
import { randomUUID } from 'crypto';
import { PermissionService, type PermissionActor } from '../src/auth/permissions';
import { CacheService } from '../src/cache';
import { ShopNotifier } from '../src/notification/shop-notifier.service';
import { OrderMoneyRepository } from '../src/order/order-money.repository';
import { OrderMoneyService } from '../src/order/order-money.service';
import { OrderLinesRefusedException } from '../src/order/order.errors';
import { OrderRepository } from '../src/order/order.repository';
import { ReturnRepository } from '../src/order/returns/return.repository';
import { ReturnService } from '../src/order/returns/return.service';
import { PrismaService } from '../src/prisma';
import { ProductIndexer } from '../src/search/product-indexer';

/**
 * «Заміна із заліком» (TASK-2049, parts а + б) against a REAL Postgres: the
 * replacement order, the «Залік» pair and the link on the return are ONE
 * transaction under the original order's lock.
 *
 * O — the original (1 000 ₴ + 500 ₴, delivered, cash on delivery), R — the
 * return of its 500 ₴ line decided REPLACEMENT, N — the replacement order.
 *
 * - Same price: R's credit pays N in full; nothing is owed anywhere.
 * - Dearer: N is part-paid by the credit, the rest is an ordinary debt.
 * - Cheaper: refused for now (the surplus would have no way out — TASK-2748).
 * - A double click creates one order; a short line rolls everything back.
 *
 * Requires an isolated `*_test` database (setup-int.ts forces DATABASE_URL).
 */
describe('OrderRepository.createManualReplacement (integration, TASK-2049)', () => {
  let prisma: PrismaService;
  let orders: OrderRepository;
  let moneyRepo: OrderMoneyRepository;
  let money: OrderMoneyService;
  let returns: ReturnService;

  let categoryId = '';
  let customerId = '';
  let operatorId = '';
  let operator: PermissionActor;
  let originalId = '';
  let returnedLineId = '';
  /** same 500 ₴ · dearer 800 ₴ · cheaper 300 ₴ · none on the shelf 500 ₴ · the kept 1 000 ₴ line. */
  let product = { same: '', dearer: '', cheaper: '', soldOut: '', kept: '' };

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }
    const logger = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [
        PrismaService,
        OrderMoneyRepository,
        OrderMoneyService,
        OrderRepository,
        ReturnRepository,
        ReturnService,
        // An ADMIN actor passes every key; the repository behind it is unused.
        { provide: PermissionService, useValue: new PermissionService({} as never) },
        { provide: ShopNotifier, useValue: { enqueueReturnRequested: jest.fn() } },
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
    orders = moduleRef.get(OrderRepository);
    moneyRepo = moduleRef.get(OrderMoneyRepository);
    money = moduleRef.get(OrderMoneyService);
    returns = moduleRef.get(ReturnService);
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  beforeEach(async () => {
    const suffix = randomUUID().slice(0, 8);
    categoryId = (
      await prisma.category.create({
        data: { name: `repl-cat-${suffix}`, slug: `repl-cat-${suffix}` },
      })
    ).id;
    const make = async (key: string, price: number, stock: number) =>
      (
        await prisma.product.create({
          data: {
            name: `repl-${key}-${suffix}`,
            slug: `repl-${key}-${suffix}`,
            price,
            stock,
            categoryId,
          },
        })
      ).id;
    product = {
      kept: await make('kept', 1000, 5),
      same: await make('same', 500, 5),
      dearer: await make('dearer', 800, 5),
      cheaper: await make('cheaper', 300, 5),
      soldOut: await make('sold-out', 500, 0),
    };
    customerId = (
      await prisma.user.create({ data: { email: `repl-${suffix}@test.local`, passwordHash: 'x' } })
    ).id;
    const staff = await prisma.user.create({
      data: { email: `repl-op-${suffix}@test.local`, passwordHash: 'x', role: UserRole.ADMIN },
    });
    operatorId = staff.id;
    operator = {
      id: operatorId,
      email: staff.email,
      role: UserRole.ADMIN,
      isOwner: false,
      permissions: new Set(),
    };

    const original = await prisma.order.create({
      data: {
        userId: customerId,
        status: OrderStatus.DELIVERED,
        paymentStatus: PaymentStatus.PENDING,
        paymentMethod: PaymentMethod.ON_DELIVERY,
        deliveryMethod: DeliveryMethod.NOVA_POSHTA,
        subtotal: 1500,
        total: 1500,
        balanceKop: 150_000,
        shippingAddress: { firstName: 'Олена', lastName: 'Коваль', city: 'Київ', warehouse: '1' },
      },
    });
    originalId = original.id;
    await prisma.orderItem.create({
      data: { orderId: originalId, productId: product.kept, quantity: 1, price: 1000 },
    });
    returnedLineId = (
      await prisma.orderItem.create({
        data: { orderId: originalId, productId: product.same, quantity: 1, price: 500 },
      })
    ).id;
  });

  afterEach(async () => {
    if (!prisma || !customerId) return;
    const mine = { order: { userId: customerId } };
    await prisma.orderMoneyEntry.deleteMany({ where: mine });
    // Returns first: `replacementOrderId` is Restrict.
    await prisma.return.deleteMany({ where: mine });
    await prisma.orderStatusHistory.deleteMany({ where: mine });
    await prisma.orderItem.deleteMany({ where: mine });
    await prisma.order.deleteMany({ where: { userId: customerId } });
    await prisma.product.deleteMany({ where: { categoryId } });
    await prisma.category.deleteMany({ where: { id: categoryId } });
    await prisma.user.deleteMany({ where: { id: { in: [customerId, operatorId] } } });
    customerId = operatorId = categoryId = originalId = '';
  });

  const orderRow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
  const returnRow = (id: string) => prisma.return.findUniqueOrThrow({ where: { id } });
  const stockOf = async (id: string) =>
    (await prisma.product.findUniqueOrThrow({ where: { id } })).stock;

  /** The customer paid the original in full on delivery. */
  const payOriginal = async () =>
    money.recordReceipt(originalId, operator, {
      kind: MoneyEntryKind.COD_NOVA_POSHTA,
      amountKop: 150_000,
      expectedUpdatedAt: (await orderRow(originalId)).updatedAt,
    });

  /** The 500 ₴ line comes back, decided REPLACEMENT; RECEIVED unless told otherwise. */
  const openReplacementReturn = async (options: { received?: boolean } = {}) => {
    const opened = await returns.adminCreateReturn(operatorId, originalId, {
      items: [{ orderItemId: returnedLineId, quantity: 1 }],
    });
    await returns.decideReturn(opened.id, operatorId, { decision: ReturnDecision.REPLACEMENT });
    if (options.received !== false) {
      await returns.resolveReturn(opened.id, {
        status: ReturnStatus.RECEIVED,
        expectedUpdatedAt: (await returnRow(opened.id)).updatedAt.toISOString(),
      });
    }
    return opened.id;
  };

  const replacementParams = (productId: string, price: string) => ({
    userId: customerId,
    items: [{ productId, price, quantity: 1, name: 'replacement line' }],
    shippingAddress: {
      firstName: 'Олена',
      lastName: 'Коваль',
      phone: '+380501234567',
      city: 'Київ',
      address1: '1',
    } as never,
    paymentMethod: PaymentMethod.ON_DELIVERY,
    deliveryMethod: DeliveryMethod.NOVA_POSHTA,
  });

  const replace = (returnId: string, productId: string, price: string) =>
    orders.createManualReplacement(
      replacementParams(productId, price),
      { returnId, orderId: originalId },
      operatorId,
    );

  const offsetRows = () =>
    prisma.orderMoneyEntry.findMany({
      where: {
        order: { userId: customerId },
        kind: { in: [MoneyEntryKind.OFFSET_TO_ORDER, MoneyEntryKind.OFFSET_FROM_ORDER] },
      },
      select: {
        orderId: true,
        direction: true,
        amountKop: true,
        returnId: true,
        counterpartOrderId: true,
      },
      orderBy: { direction: 'asc' },
    });

  const replacementOrders = () =>
    prisma.order.findMany({ where: { userId: customerId, id: { not: originalId } } });

  const refusalCode = (caught: unknown) =>
    ((caught as ConflictException).getResponse() as { error: string }).error;

  it('(а) the same price: the credit pays the replacement in full and nothing is owed anywhere', async () => {
    await payOriginal();
    const returnId = await openReplacementReturn();
    expect((await returnRow(returnId)).creditKop).toBe(50_000);
    expect((await orderRow(originalId)).balanceKop).toBe(-50_000);

    const { order: replacement, offsetKop } = await replace(returnId, product.same, '500.00');

    expect(offsetKop).toBe(50_000);
    expect(await offsetRows()).toEqual([
      {
        orderId: replacement.id,
        direction: MoneyDirection.IN,
        amountKop: 50_000,
        returnId: null,
        counterpartOrderId: originalId,
      },
      {
        orderId: originalId,
        direction: MoneyDirection.OUT,
        amountKop: 50_000,
        returnId,
        counterpartOrderId: replacement.id,
      },
    ]);

    expect(await orderRow(replacement.id)).toMatchObject({
      status: OrderStatus.PENDING,
      paymentStatus: PaymentStatus.PAID,
      paidKop: 50_000,
      balanceKop: 0,
      // A replacement is not a copy: «Копія #O» on it would be untrue.
      copiedFromId: null,
    });
    // The original owes nothing either way, and stays a DELIVERED order: the
    // money went on to the replacement, not back to the customer.
    expect(await orderRow(originalId)).toMatchObject({
      status: OrderStatus.DELIVERED,
      paidKop: 150_000,
      refundedKop: 50_000,
      offsetOutKop: 50_000,
      returnCreditKop: 50_000,
      balanceKop: 0,
    });

    // The return: linked, nothing left owed on it, still a RECEIVED replacement.
    const ret = await returnRow(returnId);
    expect(ret).toMatchObject({
      replacementOrderId: replacement.id,
      status: ReturnStatus.RECEIVED,
      decision: ReturnDecision.REPLACEMENT,
      creditKop: 50_000,
    });
    const paidOutKop = await moneyRepo.transaction(originalId, (tx) =>
      moneyRepo.returnPaidOutKop(tx, returnId),
    );
    expect(ret.creditKop! - paidOutKop).toBe(0);

    const notes = await prisma.orderStatusHistory.findMany({
      where: { orderId: { in: [originalId, replacement.id] }, note: { not: null } },
      select: { orderId: true, note: true, changedBy: true },
    });
    expect(notes).toEqual(
      expect.arrayContaining([
        {
          orderId: originalId,
          note: OrderHistoryNote.REPLACEMENT_ORDER_CREATED,
          changedBy: operatorId,
        },
        {
          orderId: replacement.id,
          note: OrderHistoryNote.REPLACEMENT_FOR_RETURN,
          changedBy: operatorId,
        },
      ]),
    );
    expect(await stockOf(product.same)).toBe(4);

    // TASK-2051: the return card names both orders by their human number.
    const card = await returns.adminGetReturn(returnId);
    expect(card.orderNumber).toBe((await orderRow(originalId)).number);
    expect(card.replacementOrderNumber).toBe(String((await orderRow(replacement.id)).number));
  });

  it('(б) a dearer replacement: part-paid by the credit, the difference is an ordinary debt paid by an ordinary receipt', async () => {
    await payOriginal();
    // «З рук у руки» on the point: the replacement is made before «отримано».
    const returnId = await openReplacementReturn({ received: false });
    expect((await returnRow(returnId)).status).toBe(ReturnStatus.APPROVED);

    const { order: replacement, offsetKop } = await replace(returnId, product.dearer, '800.00');

    expect(offsetKop).toBe(50_000);
    expect(await orderRow(replacement.id)).toMatchObject({
      paymentStatus: PaymentStatus.PARTIALLY_PAID,
      paidKop: 50_000,
      balanceKop: 30_000,
    });
    expect((await orderRow(originalId)).balanceKop).toBe(0);

    await money.recordReceipt(replacement.id, operator, {
      kind: MoneyEntryKind.COD_NOVA_POSHTA,
      amountKop: 30_000,
      expectedUpdatedAt: (await orderRow(replacement.id)).updatedAt,
    });

    expect(await orderRow(replacement.id)).toMatchObject({
      paymentStatus: PaymentStatus.PAID,
      paidKop: 80_000,
      balanceKop: 0,
    });
  });

  it('a cheaper replacement is refused for now — 409 and nothing written', async () => {
    await payOriginal();
    const returnId = await openReplacementReturn();
    const historyBefore = await prisma.orderStatusHistory.count({ where: { orderId: originalId } });

    const caught = await replace(returnId, product.cheaper, '300.00').catch((e: unknown) => e);

    expect(caught).toBeInstanceOf(ConflictException);
    expect(refusalCode(caught)).toBe('REPLACEMENT_CHEAPER_UNSUPPORTED');
    expect(await replacementOrders()).toHaveLength(0);
    expect(await offsetRows()).toHaveLength(0);
    expect(await prisma.orderMoneyEntry.count({ where: { orderId: originalId } })).toBe(1);
    expect(await stockOf(product.cheaper)).toBe(5);
    expect((await returnRow(returnId)).replacementOrderId).toBeNull();
    expect(await prisma.orderStatusHistory.count({ where: { orderId: originalId } })).toBe(
      historyBefore,
    );
    expect((await orderRow(originalId)).balanceKop).toBe(-50_000);
  });

  it('two concurrent calls create exactly one replacement — the other is a 409', async () => {
    await payOriginal();
    const returnId = await openReplacementReturn();

    const results = await Promise.allSettled([
      replace(returnId, product.same, '500.00'),
      replace(returnId, product.same, '500.00'),
    ]);

    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    expect(refusalCode(rejected[0].reason)).toBe('RETURN_REPLACEMENT_EXISTS');
    expect(await replacementOrders()).toHaveLength(1);
    expect(await offsetRows()).toHaveLength(2);
    expect(await stockOf(product.same)).toBe(4);
    expect((await orderRow(originalId)).refundedKop).toBe(50_000);
  });

  it('a second replacement for the same return is refused later too', async () => {
    await payOriginal();
    const returnId = await openReplacementReturn();
    await replace(returnId, product.same, '500.00');

    const caught = await replace(returnId, product.same, '500.00').catch((e: unknown) => e);

    expect(refusalCode(caught)).toBe('RETURN_REPLACEMENT_EXISTS');
    expect(await replacementOrders()).toHaveLength(1);
  });

  it('freezes the decision once the replacement exists — 409, the credit and the link stay', async () => {
    await payOriginal();
    const returnId = await openReplacementReturn();
    const { order: replacement } = await replace(returnId, product.same, '500.00');

    for (const decision of [ReturnDecision.REFUND, ReturnDecision.REPAIR]) {
      const caught = await returns
        .decideReturn(returnId, operatorId, { decision, reason: 'Передумали' })
        .catch((e: unknown) => e);
      expect(caught).toBeInstanceOf(ConflictException);
      expect(refusalCode(caught)).toBe('RETURN_REPLACEMENT_EXISTS');
    }

    expect(await returnRow(returnId)).toMatchObject({
      decision: ReturnDecision.REPLACEMENT,
      creditKop: 50_000,
      replacementOrderId: replacement.id,
    });
    expect((await orderRow(originalId)).balanceKop).toBe(0);
  });

  it('reads the draft source: the returned line priced today, the credit and what was paid out', async () => {
    await payOriginal();
    const returnId = await openReplacementReturn();

    const source = await orders.findReplacementSource(returnId);

    expect(source).toMatchObject({
      returnId,
      status: ReturnStatus.RECEIVED,
      decision: ReturnDecision.REPLACEMENT,
      replacementOrderId: null,
      creditKop: 50_000,
      paidOutKop: 0,
      order: { id: originalId, userId: customerId, paidKop: 150_000, refundedKop: 0 },
    });
    expect(source!.lines).toEqual([
      expect.objectContaining({
        productId: product.same,
        quantity: 1,
        product: expect.objectContaining({ id: product.same, stock: 5 }),
      }),
    ]);
    expect(await orders.findReplacementSource(randomUUID())).toBeNull();
  });

  it('rolls everything back when the replacement line is not on the shelf', async () => {
    await payOriginal();
    const returnId = await openReplacementReturn();
    const historyBefore = await prisma.orderStatusHistory.count({ where: { orderId: originalId } });

    await expect(replace(returnId, product.soldOut, '500.00')).rejects.toThrow(
      OrderLinesRefusedException,
    );

    expect(await replacementOrders()).toHaveLength(0);
    expect(await offsetRows()).toHaveLength(0);
    expect((await returnRow(returnId)).replacementOrderId).toBeNull();
    expect(await prisma.orderStatusHistory.count({ where: { orderId: originalId } })).toBe(
      historyBefore,
    );
    expect(await orderRow(originalId)).toMatchObject({ refundedKop: 0, balanceKop: -50_000 });
  });

  it('an unpaid original has nothing to offset: no entries, the replacement is owed in full', async () => {
    const returnId = await openReplacementReturn();
    // The debt of the original shrank by the returned line.
    expect((await orderRow(originalId)).balanceKop).toBe(100_000);

    const { order: replacement, offsetKop } = await replace(returnId, product.same, '500.00');

    expect(offsetKop).toBe(0);
    expect(await offsetRows()).toHaveLength(0);
    expect(await orderRow(replacement.id)).toMatchObject({
      paymentStatus: PaymentStatus.PENDING,
      paidKop: 0,
      balanceKop: 50_000,
    });
    expect((await orderRow(originalId)).balanceKop).toBe(100_000);
    expect((await returnRow(returnId)).replacementOrderId).toBe(replacement.id);
  });

  it('a return decided REPLACEMENT before the credit existed gets it computed in the same transaction', async () => {
    await payOriginal();
    const returnId = await openReplacementReturn();
    // As such rows stand in production: REPLACEMENT with no credit at all.
    await prisma.return.update({ where: { id: returnId }, data: { creditKop: null } });
    await moneyRepo.transaction(originalId, (tx) => moneyRepo.recompute(tx, originalId, null));
    expect((await orderRow(originalId)).balanceKop).toBe(0);

    const { order: replacement, offsetKop } = await replace(returnId, product.same, '500.00');

    expect(offsetKop).toBe(50_000);
    expect((await returnRow(returnId)).creditKop).toBe(50_000);
    expect(await orderRow(replacement.id)).toMatchObject({
      paymentStatus: PaymentStatus.PAID,
      balanceKop: 0,
    });
    expect(await orderRow(originalId)).toMatchObject({ returnCreditKop: 50_000, balanceKop: 0 });
  });

  it.each([ReturnDecision.REFUND, ReturnDecision.REPAIR])(
    'refuses a return decided %s — 409 RETURN_NOT_REPLACEABLE, nothing written',
    async (decision) => {
      await payOriginal();
      const returnId = await openReplacementReturn();
      await returns.decideReturn(returnId, operatorId, { decision, reason: 'Передумали' });

      const caught = await replace(returnId, product.same, '500.00').catch((e: unknown) => e);

      expect(caught).toBeInstanceOf(ConflictException);
      expect(refusalCode(caught)).toBe('RETURN_NOT_REPLACEABLE');
      expect(await replacementOrders()).toHaveLength(0);
      expect(await stockOf(product.same)).toBe(5);
    },
  );
});
