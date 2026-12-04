import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerModule, ThrottlerStorage } from '@nestjs/throttler';
import {
  DeliveryMethod,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  type Payment,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { AuthRepository } from '../src/auth/auth.repository';
import { PermissionRepository } from '../src/auth/permissions';
import { HttpExceptionFilter } from '../src/common/filters';
import { createGlobalValidationPipe } from '../src/common/pipes';
import { OrderRepository } from '../src/order/order.repository';
import type { OrderWithItems } from '../src/order/order.types';
import { PaymentRepository } from '../src/payment/payment.repository';
import { PrismaService } from '../src/prisma';
import { createPermissionRepositoryMock } from './permission-repository.mock';

/**
 * E2E: opening an online payment attempt (TASK-2033).
 *
 * The account door `POST /api/payments/orders/:orderId/checkout` needs a session;
 * a guest who opened their order from the e-mail link has none, so
 * `POST /api/payments/guest/:token/checkout` proves the order by its access
 * token instead — the same resolution as `GET /api/orders/guest/:token` — and
 * then runs the very same `PaymentService.createCheckout`.
 *
 * The real LiqPay adapter signs the handoff (test keys below); only the two
 * repositories at the clean-architecture boundary are mocked.
 */

const RAW_TOKEN = 'd'.repeat(64);
const ORDER_ID = '550e8400-e29b-41d4-a716-446655442033';
const PAYMENT_ID = '550e8400-e29b-41d4-a716-4466554420aa';

/** The LiqPay `data` field is base64 JSON — read back what the provider would get. */
const decodeHandoff = (data: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(data, 'base64').toString('utf8')) as Record<string, unknown>;

describe('Payment checkout (e2e, TASK-2033)', () => {
  let app: INestApplication;
  let jwtService: JwtService;

  const orderRepositoryMock = {
    findByAccessTokenHash: jest.fn(),
    findById: jest.fn(),
  };
  const paymentRepositoryMock = { create: jest.fn() };

  const prismaServiceMock = {
    $connect: jest.fn(),
    $disconnect: jest.fn(),
    $on: jest.fn(),
  };

  /** An unpaid card order placed by a guest, still inside its reservation. */
  const guestCardOrder = (overrides: Partial<OrderWithItems> = {}): OrderWithItems =>
    ({
      id: ORDER_ID,
      userId: null,
      status: OrderStatus.PENDING,
      paymentStatus: PaymentStatus.FAILED,
      paymentMethod: PaymentMethod.ONLINE,
      deliveryMethod: DeliveryMethod.NOVA_POSHTA,
      paidKop: 0,
      reservationExpiresAt: new Date(Date.now() + 10 * 60_000),
      subtotal: new Prisma.Decimal('1249.00'),
      discount: new Prisma.Decimal('0'),
      discountCode: null,
      shippingCost: new Prisma.Decimal('0'),
      tax: new Prisma.Decimal('0'),
      addonsTotal: new Prisma.Decimal('0'),
      total: new Prisma.Decimal('1249.00'),
      shippingAddress: null,
      billingAddress: null,
      notes: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      restockedAt: null,
      items: [],
      ...overrides,
    }) as unknown as OrderWithItems;

  const paymentRow = (): Payment =>
    ({
      id: PAYMENT_ID,
      orderId: ORDER_ID,
      provider: 'liqpay',
      providerPaymentId: null,
      amount: new Prisma.Decimal('1249.00'),
      refundedAmount: new Prisma.Decimal(0),
      currency: 'UAH',
      status: PaymentAttemptStatus.PENDING,
      failureCode: null,
      failureMessage: null,
      settledAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }) as Payment;

  beforeAll(async () => {
    // Test keys, so the real adapter is configured and signs the handoff.
    process.env.LIQPAY_PUBLIC_KEY = process.env.LIQPAY_PUBLIC_KEY || 'sandbox_i000000e2e';
    process.env.LIQPAY_PRIVATE_KEY =
      process.env.LIQPAY_PRIVATE_KEY || 'sandbox_e2e_private_key_for_task_2033';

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
      .useValue(createPermissionRepositoryMock())
      .overrideProvider(AuthRepository)
      .useValue({})
      .overrideProvider(OrderRepository)
      .useValue(orderRepositoryMock)
      .overrideProvider(PaymentRepository)
      .useValue(paymentRepositoryMock)
      // Rate limiting off by replacing the COUNTER — see order.e2e-spec.ts for
      // why overriding the guard silently does nothing.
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
    jwtService = moduleFixture.get(JwtService);
    app.useGlobalPipes(createGlobalValidationPipe());
    // The production error envelope, so the stable `error` code is asserted as
    // the storefront receives it.
    app.useGlobalFilters(moduleFixture.get(HttpExceptionFilter));
    app.setGlobalPrefix('api', { exclude: ['health'] });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    paymentRepositoryMock.create.mockResolvedValue(paymentRow());
  });

  describe('POST /api/payments/guest/:token/checkout', () => {
    const url = `/api/payments/guest/${RAW_TOKEN}/checkout`;

    it('returns the signed handoff for an unpaid card order, with no session at all', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(guestCardOrder());

      const response = await request(app.getHttpServer()).post(url).expect(200);

      expect(response.body.data).toEqual(
        expect.objectContaining({
          paymentId: PAYMENT_ID,
          url: expect.any(String),
          method: 'POST',
          fields: expect.objectContaining({
            data: expect.any(String),
            signature: expect.any(String),
          }),
        }),
      );
      // The token is hashed before the lookup, never queried raw.
      expect(orderRepositoryMock.findByAccessTokenHash).not.toHaveBeenCalledWith(RAW_TOKEN);
      expect(paymentRepositoryMock.create).toHaveBeenCalledWith(
        expect.objectContaining({ orderId: ORDER_ID, provider: 'liqpay' }),
      );
    });

    // The confirmation page sends a visitor with no session to /login, so a guest
    // who paid from the e-mail link must come back to that link instead.
    it('sends LiqPay back to the guest order page, not to the confirmation page', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(guestCardOrder());

      const response = await request(app.getHttpServer()).post(url).expect(200);

      const resultUrl = decodeHandoff(response.body.data.fields.data).result_url;
      expect(resultUrl).toMatch(new RegExp(`/orders/guest/${RAW_TOKEN}$`));
    });

    it('returns 404 for an unknown token, and opens no attempt', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(null);

      await request(app.getHttpServer()).post(url).expect(404);

      expect(paymentRepositoryMock.create).not.toHaveBeenCalled();
    });

    it('returns 409 PAYMENT_CHECKOUT_RESERVATION_EXPIRED past the deadline, and opens no attempt', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        guestCardOrder({ reservationExpiresAt: new Date(Date.now() - 60_000) }),
      );

      const response = await request(app.getHttpServer()).post(url).expect(409);

      expect(response.body.error).toBe('PAYMENT_CHECKOUT_RESERVATION_EXPIRED');
      expect(paymentRepositoryMock.create).not.toHaveBeenCalled();
    });

    it('returns 409 for an order that is already paid, and opens no attempt', async () => {
      orderRepositoryMock.findByAccessTokenHash.mockResolvedValue(
        guestCardOrder({ paymentStatus: PaymentStatus.PAID }),
      );

      await request(app.getHttpServer()).post(url).expect(409);

      expect(paymentRepositoryMock.create).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/payments/orders/:orderId/checkout', () => {
    it('returns 401 without a session, and opens no attempt', async () => {
      await request(app.getHttpServer())
        .post(`/api/payments/orders/${ORDER_ID}/checkout`)
        .expect(401);

      expect(orderRepositoryMock.findById).not.toHaveBeenCalled();
      expect(paymentRepositoryMock.create).not.toHaveBeenCalled();
    });

    it('still sends LiqPay back to the confirmation page for the signed-in owner', async () => {
      const ownerId = 'user-e2e-2033';
      orderRepositoryMock.findById.mockResolvedValue(guestCardOrder({ userId: ownerId }));
      const bearer = jwtService.sign(
        { sub: ownerId, role: 'CUSTOMER' },
        { secret: process.env.JWT_SECRET, expiresIn: '15m' },
      );

      const response = await request(app.getHttpServer())
        .post(`/api/payments/orders/${ORDER_ID}/checkout`)
        .set('Authorization', `Bearer ${bearer}`)
        .expect(201);

      const resultUrl = decodeHandoff(response.body.data.fields.data).result_url;
      expect(resultUrl).toMatch(new RegExp(`/orders/${ORDER_ID}/confirmation$`));
    });
  });
});
