import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DeliveryMethod, OrderStatus, PaymentMethod, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { CacheService } from '../src/cache';
import { OrderMoneyRepository } from '../src/order/order-money.repository';
import { OrderRepository } from '../src/order/order.repository';
import type { AddressDto } from '../src/order/dto';
import { PrismaService } from '../src/prisma';
import { ProductIndexer } from '../src/search/product-indexer';

/**
 * Two admin tabs on the same order (TASK-2537) — the REAL repository against a REAL
 * Postgres. Both operators loaded the order at version T1; whichever writes second must
 * be refused with 409 ORDER_STALE instead of silently replacing the first one's change.
 *
 * The service's own `assertFresh` read sits outside the transaction, so two clicks in the
 * same moment both pass it; the proof is the conditional UPDATE under the order lock. The
 * status case therefore races the two writes for real (`Promise.all`), not one after the
 * other.
 *
 * Requires an isolated `*_test` database (setup-int.ts forces DATABASE_URL).
 */
describe('Order writes from two admin tabs (integration, TASK-2537)', () => {
  let prisma: PrismaService;
  let orders: OrderRepository;

  const tag = randomUUID().slice(0, 8);
  let categoryId = '';
  let productId = '';
  const orderIds: string[] = [];

  const UNIT_PRICE = '149.50';

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [
        PrismaService,
        OrderMoneyRepository,
        OrderRepository,
        { provide: CacheService, useValue: { del: jest.fn(), delByPrefix: jest.fn() } },
        {
          provide: ProductIndexer,
          useValue: {
            index: jest.fn().mockResolvedValue(undefined),
            remove: jest.fn().mockResolvedValue(undefined),
          } satisfies ProductIndexer,
        },
      ],
    }).compile();
    prisma = moduleRef.get(PrismaService);
    orders = moduleRef.get(OrderRepository);
    await prisma.$connect();

    const category = await prisma.category.create({
      data: { name: `stale-order-cat-${tag}`, slug: `stale-order-cat-${tag}` },
    });
    categoryId = category.id;
    const product = await prisma.product.create({
      data: {
        name: `stale-order-prod-${tag}`,
        slug: `stale-order-prod-${tag}`,
        price: new Prisma.Decimal(UNIT_PRICE),
        stock: 100,
        categoryId,
      },
    });
    productId = product.id;
  });

  afterAll(async () => {
    if (!prisma) return;
    if (orderIds.length > 0) {
      await prisma.orderMoneyEntry.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.orderItem.deleteMany({ where: { orderId: { in: orderIds } } });
      await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    }
    if (productId) await prisma.product.deleteMany({ where: { id: productId } });
    if (categoryId) await prisma.category.deleteMany({ where: { id: categoryId } });
    await prisma.$disconnect();
  });

  const address = {
    firstName: 'Леся',
    lastName: 'Українка',
    address1: 'вул. Лесі Українки, 1',
    city: 'Луцьк',
    phone: '+380501234567',
    deliveryMethod: DeliveryMethod.OTHER,
    carrier: null,
  } as unknown as AddressDto;

  async function newOrder(): Promise<string> {
    const created = await orders.createManual(
      {
        guest: {
          email: `stale-order-guest-${randomUUID()}@test.local`,
          phone: '+380501234567',
          name: 'Гість',
        },
        items: [{ productId, quantity: 1, price: UNIT_PRICE, name: 'stale-order' }],
        shippingAddress: address,
        shippingCost: 0,
        paymentMethod: PaymentMethod.ON_DELIVERY,
        deliveryMethod: DeliveryMethod.OTHER,
      },
      null,
    );
    orderIds.push(created.id);
    return created.id;
  }

  const read = (orderId: string) => prisma.order.findUniqueOrThrow({ where: { id: orderId } });

  it('status: of two simultaneous changes from version T1 exactly one lands, the other is 409 ORDER_STALE', async () => {
    const orderId = await newOrder();
    const loaded = await read(orderId);

    const change = (to: OrderStatus) =>
      orders
        .updateStatus(orderId, loaded.status, to, loaded.paymentStatus, null, {
          expectedUpdatedAt: loaded.updatedAt,
        })
        .then(
          () => ({ ok: true as const, to }),
          (error: unknown) => ({ ok: false as const, to, error }),
        );
    const results = await Promise.all([
      change(OrderStatus.PROCESSING),
      change(OrderStatus.CANCELLED),
    ]);

    const won = results.filter((r) => r.ok);
    const lost = results.filter((r) => !r.ok);
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toMatchObject({ error: { response: { error: 'ORDER_STALE' } } });

    const order = await read(orderId);
    expect(order.status).toBe(won[0].to);
    // The loser appends no history: the row is the evidence a change happened.
    const history = await prisma.orderStatusHistory.findMany({
      where: { orderId, toStatus: { in: [OrderStatus.PROCESSING, OrderStatus.CANCELLED] } },
    });
    expect(history).toHaveLength(1);
  });

  it('details: B’s save from T1 after A’s is 409 ORDER_STALE, A’s values stay', async () => {
    const orderId = await newOrder();
    const { updatedAt } = await read(orderId);

    await orders.updateDetails(orderId, { shippingCost: 150 }, { expectedUpdatedAt: updatedAt });
    await expect(
      orders.updateDetails(orderId, { shippingCost: 90 }, { expectedUpdatedAt: updatedAt }),
    ).rejects.toMatchObject({ response: { error: 'ORDER_STALE' } });

    expect((await read(orderId)).shippingCost.toString()).toBe('150');
  });
});
