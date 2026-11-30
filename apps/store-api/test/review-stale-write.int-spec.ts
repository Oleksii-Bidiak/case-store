import { HttpException, INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { ReviewHiddenReason, ReviewTextStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PinoLogger } from 'nestjs-pino';
import { PrismaService } from '../src/prisma';
import { ReviewRepository } from '../src/review/review.repository';
import { reviewReplyVersionOf } from '../src/review/review-reply-version';
import { ReviewService } from '../src/review/review.service';

/**
 * `PATCH /admin/reviews/:id/approve | /reject` from two moderator tabs (TASK-2673) — the
 * REAL service and repository against a REAL Postgres.
 *
 * Both moderators load the same queue row; A gives a verdict, then B gives the opposite
 * one from the row as it was loaded. B's write must be refused with 409 STALE_WRITE
 * instead of silently reversing A. The proof needs the real UPDATE: the version lives in
 * its WHERE.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('review moderation — a stale verdict never overwrites a newer one (integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let service: ReviewService;

  const suffix = randomUUID().slice(0, 8);
  let categoryId: string;
  let productId: string;
  let userId: string;
  let adminId: string;
  let reviewId: string;

  const loggerMock = { setContext: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [
        PrismaService,
        ReviewRepository,
        ReviewService,
        { provide: PinoLogger, useValue: loggerMock },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    prisma = moduleRef.get(PrismaService);
    service = moduleRef.get(ReviewService);

    categoryId = (
      await prisma.category.create({
        data: { name: 'Review stale', slug: `review-stale-${suffix}` },
      })
    ).id;
    productId = (
      await prisma.product.create({
        data: {
          name: 'Review stale',
          slug: `review-stale-${suffix}`,
          price: '10.00',
          categoryId,
        },
      })
    ).id;
    userId = (
      await prisma.user.create({
        data: { email: `review-stale-${suffix}@test.local`, passwordHash: 'x' },
      })
    ).id;
    adminId = (
      await prisma.user.create({
        data: { email: `review-stale-admin-${suffix}@test.local`, passwordHash: 'x' },
      })
    ).id;
  });

  beforeEach(async () => {
    await prisma.review.deleteMany({ where: { userId } });
    reviewId = (
      await prisma.review.create({
        data: { userId, productId, rating: 4, comment: `Text ${suffix}`, ratingVisible: true },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.review.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, adminId] } } });
    await prisma.product.deleteMany({ where: { id: productId } });
    await prisma.category.deleteMany({ where: { id: categoryId } });
    await app.close();
  });

  const stored = () => prisma.review.findUniqueOrThrow({ where: { id: reviewId } });
  /** What both moderators' queue rows were loaded with. */
  const loadedVersion = async () => (await stored()).updatedAt.toISOString();

  function expectStale(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  it('refuses B’s reject over A’s approve — 409 STALE_WRITE, the text stays approved', async () => {
    const version = await loadedVersion();

    await service.approveReview(reviewId, version);
    const caught = await service.rejectReview(reviewId, version).catch((e: unknown) => e);

    expectStale(caught);
    expect((await stored()).textStatus).toBe(ReviewTextStatus.APPROVED);
  });

  it('refuses B’s approve over A’s reject — 409 STALE_WRITE, the text stays rejected', async () => {
    const version = await loadedVersion();

    await service.rejectReview(reviewId, version);
    const caught = await service.approveReview(reviewId, version).catch((e: unknown) => e);

    expectStale(caught);
    expect((await stored()).textStatus).toBe(ReviewTextStatus.REJECTED);
  });

  it('lets a verdict from the current version through and moves the version on', async () => {
    const version = await loadedVersion();

    await service.approveReview(reviewId, version);
    const after = await loadedVersion();
    expect(after).not.toBe(version);

    await service.rejectReview(reviewId, after);
    expect((await stored()).textStatus).toBe(ReviewTextStatus.REJECTED);
  });

  it('answers 404 (not 409) for a review that is gone', async () => {
    const version = await loadedVersion();
    await prisma.review.delete({ where: { id: reviewId } });

    const approve = await service.approveReview(reviewId, version).catch((e: unknown) => e);
    const reject = await service.rejectReview(reviewId, version).catch((e: unknown) => e);

    expect((approve as HttpException).getStatus()).toBe(404);
    expect((reject as HttpException).getStatus()).toBe(404);
  });

  it('the shop’s reply does not make the verdict stale (the reply is its own row)', async () => {
    const version = await loadedVersion();

    await service.replyToReview(
      reviewId,
      adminId,
      { body: `Thanks ${suffix}` },
      reviewReplyVersionOf(null),
    );

    expect(await loadedVersion()).toBe(version);
    await expect(service.approveReview(reviewId, version)).resolves.toBeTruthy();
  });

  it('hiding the author meanwhile does make it stale — the row really changed', async () => {
    const version = await loadedVersion();

    await service.hideAuthor(userId, ReviewHiddenReason.MODERATOR);

    expectStale(await service.approveReview(reviewId, version).catch((e: unknown) => e));
    expect((await stored()).textStatus).toBe(ReviewTextStatus.PENDING);
  });
});
