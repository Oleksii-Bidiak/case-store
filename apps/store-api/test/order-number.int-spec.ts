import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DeliveryMethod, PaymentMethod } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../src/prisma';

/**
 * The human order number (TASK-2051) against a REAL Postgres: the database
 * hands it out from a sequence that starts at 10001, and a unique index keeps
 * two orders from ever sharing one.
 *
 * Requires an isolated `*_test` database (setup-int.ts forces DATABASE_URL).
 */
describe('Order.number (integration, TASK-2051)', () => {
  let prisma: PrismaService;
  let userId = '';

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [PrismaService],
    }).compile();
    prisma = moduleRef.get(PrismaService);
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  beforeEach(async () => {
    const suffix = randomUUID().slice(0, 8);
    userId = (
      await prisma.user.create({
        data: { email: `order-number-${suffix}@test.local`, passwordHash: 'x' },
      })
    ).id;
  });

  afterEach(async () => {
    if (!prisma || !userId) return;
    await prisma.order.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    userId = '';
  });

  const placeOrder = (number?: number) =>
    prisma.order.create({
      data: {
        userId,
        ...(number === undefined ? {} : { number }),
        paymentMethod: PaymentMethod.ON_DELIVERY,
        deliveryMethod: DeliveryMethod.OTHER,
        subtotal: 100,
        total: 100,
        shippingAddress: { firstName: 'Олена', lastName: 'Коваль', city: 'Київ', address1: '1' },
      },
    });

  it('numbers new orders from the sequence: distinct, increasing, never below 10001', async () => {
    const first = await placeOrder();
    const second = await placeOrder();

    expect(Number.isInteger(first.number)).toBe(true);
    expect(first.number).toBeGreaterThanOrEqual(10001);
    expect(second.number).toBeGreaterThan(first.number);
  });

  it('refuses a second order with a number that is already taken', async () => {
    const first = await placeOrder();

    await expect(placeOrder(first.number)).rejects.toMatchObject({ code: 'P2002' });
  });
});
