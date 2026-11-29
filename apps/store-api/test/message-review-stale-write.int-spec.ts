import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { ContactMessageStatus, Prisma, UserRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PinoLogger } from 'nestjs-pino';
import { ContactRepository } from '../src/contact/contact.repository';
import { ContactService } from '../src/contact/contact.service';
import { PrismaService } from '../src/prisma';
import { ReviewRepository } from '../src/review/review.repository';
import { ReviewService } from '../src/review/review.service';

/**
 * Two operator writes on customer-facing threads (TASK-2537) — the REAL services and
 * repositories against a REAL Postgres:
 *  - the admin note (and status) of a contact message, `PATCH /contact/admin/:id`,
 *    guarded by the message's `updatedAt`;
 *  - the shop's public reply to a review, `POST /admin/reviews/:id/reply`. It is an
 *    upsert, so the race exists in BOTH states: "no reply yet" (two operators answering
 *    at once — the second used to replace the first) and "a reply exists" (two
 *    operators correcting it). The token is the reply's `replyVersion` — a fingerprint
 *    of the reply as the operator saw it, with its own value for "there is no reply".
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('message note and review reply — a stale save never overwrites a newer one (integration)', () => {
  let prisma: PrismaService;
  let contact: ContactService;
  let reviews: ReviewService;

  const tag = randomUUID().slice(0, 8);
  let messageId: string;
  let reviewId: string;
  let customerId: string;
  let operatorA: string;
  let operatorB: string;
  let productId: string;
  let categoryId: string;

  const logger = {
    setContext: () => undefined,
    info: () => undefined,
    warn: () => undefined,
  } as unknown as PinoLogger;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [PrismaService, ContactRepository, ReviewRepository],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    contact = new ContactService(moduleRef.get(ContactRepository), logger, {} as never);
    reviews = new ReviewService(moduleRef.get(ReviewRepository), logger);

    const user = async (label: string, role: UserRole = UserRole.CUSTOMER) =>
      (
        await prisma.user.create({
          data: { email: `${label}-${tag}@test.local`, passwordHash: 'x', role },
        })
      ).id;
    customerId = await user('customer');
    operatorA = await user('operator-a', UserRole.ADMIN);
    operatorB = await user('operator-b', UserRole.ADMIN);
    categoryId = (
      await prisma.category.create({ data: { name: `Reply ${tag}`, slug: `reply-${tag}` } })
    ).id;
    productId = (
      await prisma.product.create({
        data: {
          name: `Case ${tag}`,
          slug: `case-${tag}`,
          price: new Prisma.Decimal(100),
          categoryId,
        },
      })
    ).id;
  });

  beforeEach(async () => {
    await prisma.contactMessage.deleteMany({ where: { email: { endsWith: `${tag}@test.local` } } });
    await prisma.review.deleteMany({ where: { productId } });
    messageId = (
      await prisma.contactMessage.create({
        data: {
          name: 'Олена',
          phone: '+380501234567',
          email: `sender-${tag}@test.local`,
          message: 'Де моє замовлення?',
        },
      })
    ).id;
    reviewId = (
      await prisma.review.create({
        data: { userId: customerId, productId, rating: 2, comment: 'Тріснув за тиждень' },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.contactMessage.deleteMany({ where: { email: { endsWith: `${tag}@test.local` } } });
    await prisma.review.deleteMany({ where: { productId } });
    await prisma.product.deleteMany({ where: { id: productId } });
    await prisma.category.deleteMany({ where: { id: categoryId } });
    await prisma.user.deleteMany({ where: { email: { endsWith: `${tag}@test.local` } } });
    await prisma.$disconnect();
  });

  const iso = (value: Date | string): string => new Date(value).toISOString();

  function expectStale(caught: unknown): void {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  // ─── PATCH /contact/admin/:id ─────────────────────────────────────────────────

  describe('contact message note', () => {
    const load = async () => iso((await contact.findByIdAdmin(messageId)).updatedAt);

    it('refuses B’s note over A’s — 409 STALE_WRITE, A’s note stays', async () => {
      const version = await load();

      await contact.update(messageId, { adminNote: 'Передзвонила, вирішено' }, version);
      const caught = await contact
        .update(messageId, { adminNote: 'Чекаємо на відповідь' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.contactMessage.findUniqueOrThrow({ where: { id: messageId } });
      expect(row.adminNote).toBe('Передзвонила, вирішено');
    });

    it('a colleague’s status change in between refuses the stale note too', async () => {
      const version = await load();

      await contact.update(messageId, { status: ContactMessageStatus.ARCHIVED }, version);
      const caught = await contact
        .update(messageId, { adminNote: 'Late' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const row = await prisma.contactMessage.findUniqueOrThrow({ where: { id: messageId } });
      expect(row.adminNote).toBeNull();
      expect(row.status).toBe(ContactMessageStatus.ARCHIVED);
    });

    it('lets a save from the current version through; the echo carries the version it produced', async () => {
      const version = await load();

      const saved = await contact.update(messageId, { adminNote: 'OK' }, version);

      expect(iso(saved.updatedAt)).not.toBe(version);
      const row = await prisma.contactMessage.findUniqueOrThrow({ where: { id: messageId } });
      expect(iso(saved.updatedAt)).toBe(iso(row.updatedAt));
    });
  });

  // ─── POST /admin/reviews/:id/reply ────────────────────────────────────────────

  describe('review reply', () => {
    const load = async () => {
      const page = await reviews.getReviewsForModeration({ productId } as never);
      const row = page.items.find((review) => review.id === reviewId);
      if (!row) throw new Error('review not in the moderation list');
      return row.replyVersion;
    };

    it('the moderation row carries the reply version — for "no reply yet" too', async () => {
      const version = await load();
      expect(version).toMatch(/^[a-f0-9]{64}$/);
    });

    it('no reply yet: two operators answer at once — the second is refused, the first stays', async () => {
      const version = await load();

      await reviews.replyToReview(reviewId, operatorA, { body: 'Дякуємо, замінимо' }, version);
      const caught = await reviews
        .replyToReview(reviewId, operatorB, { body: 'Вибачте за незручності' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const reply = await prisma.reviewReply.findUniqueOrThrow({ where: { reviewId } });
      expect(reply.body).toBe('Дякуємо, замінимо');
      expect(reply.authorUserId).toBe(operatorA);
    });

    it('a reply exists: two operators correct it — the second is refused, the first stays', async () => {
      await reviews.replyToReview(reviewId, operatorA, { body: 'v1' }, await load());
      const version = await load();

      await reviews.replyToReview(reviewId, operatorA, { body: 'v2 від A' }, version);
      const caught = await reviews
        .replyToReview(reviewId, operatorB, { body: 'v2 від B' }, version)
        .catch((e: unknown) => e);

      expectStale(caught);
      const reply = await prisma.reviewReply.findUniqueOrThrow({ where: { reviewId } });
      expect(reply.body).toBe('v2 від A');
    });

    it('answers the version the save produced — the panel can correct its own reply at once', async () => {
      const saved = await reviews.replyToReview(reviewId, operatorA, { body: 'v1' }, await load());

      expect(saved.version).toMatch(/^[a-f0-9]{64}$/);
      expect(saved.version).toBe(await load());
      await expect(
        reviews.replyToReview(reviewId, operatorA, { body: 'v1.1' }, saved.version),
      ).resolves.toBeTruthy();
    });

    it('moderating the review text does not move the reply version', async () => {
      const version = await load();
      const row = await prisma.review.findUniqueOrThrow({ where: { id: reviewId } });
      await reviews.approveReview(reviewId, row.updatedAt.toISOString());

      await expect(
        reviews.replyToReview(reviewId, operatorA, { body: 'Дякуємо' }, version),
      ).resolves.toBeTruthy();
    });
  });
});
