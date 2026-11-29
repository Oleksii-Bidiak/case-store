import { Test, TestingModule } from '@nestjs/testing';
import { ReviewHiddenReason } from '@prisma/client';
import { ReviewRepository, strongerReason } from './review.repository';
import { PrismaService } from '../prisma';
import { reviewReplyVersionOf } from './review-reply-version';

/**
 * Unit tests for the BATCHED verified-purchase lookup (TASK-298) — the replacement for the
 * per-review `isVerifiedPurchase` fan-out in `ReviewService.getApprovedReviews`. Prisma is
 * mocked, so what is under test is the query shape (one call, distinct authors) and the
 * empty-input short-circuit.
 */
describe('ReviewRepository — findVerifiedPurchaserIds', () => {
  let repo: ReviewRepository;

  const orderFindMany = jest.fn();
  const orderItemFindFirst = jest.fn();

  const prismaMock = {
    order: { findMany: orderFindMany },
    orderItem: { findFirst: orderItemFindFirst },
    review: {},
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [ReviewRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();
    repo = module.get(ReviewRepository);
  });

  it('resolves the whole page of authors in ONE query and returns only the buyers', async () => {
    orderFindMany.mockResolvedValue([{ userId: 'buyer' }]);

    const verified = await repo.findVerifiedPurchaserIds('product-1', ['buyer', 'non-buyer']);

    expect(orderFindMany).toHaveBeenCalledTimes(1);
    expect(orderFindMany).toHaveBeenCalledWith({
      where: {
        userId: { in: ['buyer', 'non-buyer'] },
        items: { some: { productId: 'product-1' } },
      },
      select: { userId: true },
      distinct: ['userId'],
    });
    expect(verified.has('buyer')).toBe(true);
    expect(verified.has('non-buyer')).toBe(false);
    expect(verified.size).toBe(1);
  });

  it('short-circuits an empty author list without touching the database', async () => {
    const verified = await repo.findVerifiedPurchaserIds('product-1', []);

    expect(verified.size).toBe(0);
    expect(orderFindMany).not.toHaveBeenCalled();
  });
});

/**
 * The moderation queue's free-text search (TASK-423).
 *
 * Prisma is mocked, so what is under test is the WHERE SHAPE — which is the whole
 * risk here. The two failures this catches are both invisible on screen: an arm
 * that forgets `mode: 'insensitive'` quietly stops matching «Чохол» for `чохол`
 * (Postgres `contains` is case-SENSITIVE by default), and an unguarded empty term
 * becomes `contains: ''`, which matches every row — i.e. the search silently
 * turns into "show me everything" instead of "show me nothing".
 */
describe('ReviewRepository — findForModeration search', () => {
  let repo: ReviewRepository;

  const reviewFindMany = jest.fn();
  const reviewCount = jest.fn();

  const prismaMock = {
    order: { findMany: jest.fn() },
    orderItem: { findFirst: jest.fn() },
    review: { findMany: reviewFindMany, count: reviewCount },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    reviewFindMany.mockResolvedValue([]);
    reviewCount.mockResolvedValue(0);
    const module: TestingModule = await Test.createTestingModule({
      providers: [ReviewRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();
    repo = module.get(ReviewRepository);
  });

  /** The `where` the page query was actually issued with. */
  function issuedWhere() {
    return reviewFindMany.mock.calls[0][0].where;
  }

  it('joins the product SKU as well as its name (TASK-430)', async () => {
    // The SKU column on the moderation queue is only as real as this select: the
    // entity would happily map `row.product.sku` to `undefined` and the panel
    // would render an empty cell for every row, with nothing failing.
    await repo.findForModeration('pending', 1, 20);

    expect(reviewFindMany.mock.calls[0][0].include).toEqual({
      user: { select: { email: true } },
      product: { select: { name: true, sku: true } },
      // TASK-587: and whatever the shop has already answered. Without it the
      // panel offers "reply" on every row, including the ones that carry one, and
      // an operator working a backlog overwrites a colleague's answer having
      // never seen it.
      reply: true,
    });
  });

  /**
   * What every queue read carries besides the status (TASK-598).
   *
   * A star-only row is written `PENDING` like any other, and the queue used to
   * show it: an entry with an empty comment, which approving publishes nowhere
   * and only rejecting removes — a verdict on a review nobody wrote. `hiddenAt`
   * joins it because a withdrawn account's sentences are not awaiting a verdict.
   */
  const QUEUE_ARMS = { hiddenAt: null, comment: { not: null }, NOT: { comment: '' } };

  it('filters on the TEXT status and on there being a text to judge', async () => {
    await repo.findForModeration('pending', 1, 20);

    expect(issuedWhere()).toEqual({ textStatus: 'PENDING', ...QUEUE_ARMS });
    // The COUNT must carry the same `where`, or the pager claims pages the list
    // cannot show.
    expect(reviewCount).toHaveBeenCalledWith({
      where: { textStatus: 'PENDING', ...QUEUE_ARMS },
    });
  });

  // TASK-585: the queue's third tab. Rejecting no longer deletes, so there is now
  // a population of REJECTED rows that exists and was previously unreachable —
  // without this arm a moderator cannot see, or undo, anything they turned down.
  it('reaches the rejected pile, which is a population now that reject does not delete', async () => {
    await repo.findForModeration('rejected', 1, 20);

    expect(issuedWhere()).toEqual({ textStatus: 'REJECTED', ...QUEUE_ARMS });
    expect(reviewCount).toHaveBeenCalledWith({
      where: { textStatus: 'REJECTED', ...QUEUE_ARMS },
    });
  });

  it('ORs the term across review text, author email and product name', async () => {
    await repo.findForModeration('approved', 1, 20, 'чохол');

    expect(issuedWhere()).toEqual({
      textStatus: 'APPROVED',
      ...QUEUE_ARMS,
      OR: [
        { comment: { contains: 'чохол', mode: 'insensitive' } },
        { user: { email: { contains: 'чохол', mode: 'insensitive' } } },
        { product: { name: { contains: 'чохол', mode: 'insensitive' } } },
      ],
    });
  });

  it('searches case-insensitively on every arm', async () => {
    await repo.findForModeration('pending', 1, 20, 'Чохол');

    for (const arm of issuedWhere().OR) {
      expect(JSON.stringify(arm)).toContain('insensitive');
    }
  });

  it('narrows the count query the same way as the page query', async () => {
    await repo.findForModeration('pending', 1, 20, 'чохол');

    expect(reviewCount).toHaveBeenCalledWith({ where: issuedWhere() });
  });

  it('adds no OR at all for an absent term', async () => {
    await repo.findForModeration('pending', 2, 50, undefined);

    expect(issuedWhere().OR).toBeUndefined();
    expect(reviewFindMany.mock.calls[0][0]).toMatchObject({ skip: 50, take: 50 });
  });

  // TASK-596: the withdrawn pile, which no filter could reach before.
  it('lists only withdrawn authors for visibility=hidden, with the count in step', async () => {
    await repo.findForModeration('pending', 1, 20, undefined, { visibility: 'hidden' });

    expect(issuedWhere()).toEqual({
      textStatus: 'PENDING',
      hiddenAt: { not: null },
      comment: { not: null },
      NOT: { comment: '' },
    });
    expect(reviewCount).toHaveBeenCalledWith({ where: issuedWhere() });
  });

  it('drops the hide arm entirely for visibility=all', async () => {
    await repo.findForModeration('approved', 1, 20, undefined, { visibility: 'all' });

    expect(issuedWhere()).not.toHaveProperty('hiddenAt');
    expect(issuedWhere().textStatus).toBe('APPROVED');
  });

  // TASK-601: the rating-abuse card opens the series the signal counted, and
  // that series is mostly star-only — rows none of the three piles show.
  it('drops the text arms for status=all and narrows by product and address', async () => {
    await repo.findForModeration('all', 1, 20, undefined, {
      productId: 'product-1',
      createdIp: '203.0.113.42',
    });

    expect(issuedWhere()).toEqual({
      hiddenAt: null,
      productId: 'product-1',
      createdIp: '203.0.113.42',
    });
    expect(reviewCount).toHaveBeenCalledWith({ where: issuedWhere() });
  });

  it('narrows a text pile by product too, keeping the text arms', async () => {
    await repo.findForModeration('pending', 1, 20, undefined, { productId: 'product-1' });

    expect(issuedWhere()).toEqual({ textStatus: 'PENDING', ...QUEUE_ARMS, productId: 'product-1' });
  });

  it('keeps the queue exactly as it was when visibility is absent', async () => {
    // The dashboard badge counts `moderationQueueWhere(PENDING)` with no second
    // argument; the default list must stay that same set of rows.
    await repo.findForModeration('pending', 1, 20, undefined, {});

    expect(issuedWhere()).toEqual({ textStatus: 'PENDING', ...QUEUE_ARMS });
  });
});

/**
 * The rating/text split (TASK-585) — the two read paths that used to share one
 * `isActive` flag and must now diverge.
 *
 * Prisma is mocked, so what is pinned is the WHERE SHAPE, and that is the whole
 * risk: both failures are silent on screen. An aggregate that still filters on the
 * text status quietly refuses to count a rating the owner decided counts
 * immediately; a public list that filters on `ratingVisible` instead of the text
 * status starts publishing unmoderated comments.
 */
describe('ReviewRepository — rating aggregate vs public text list (TASK-585)', () => {
  let repo: ReviewRepository;

  const reviewFindMany = jest.fn();
  const reviewCount = jest.fn();
  const reviewGroupBy = jest.fn();
  const transaction = jest.fn();

  const prismaMock = {
    $transaction: transaction,
    order: { findMany: jest.fn() },
    orderItem: { findFirst: jest.fn() },
    review: {
      findMany: reviewFindMany,
      count: reviewCount,
      groupBy: reviewGroupBy,
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    reviewFindMany.mockResolvedValue([]);
    reviewCount.mockResolvedValue(0);
    reviewGroupBy.mockResolvedValue([]);
    const module: TestingModule = await Test.createTestingModule({
      providers: [ReviewRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();
    repo = module.get(ReviewRepository);
  });

  // ─── 1. the aggregate counts ratings, not texts ─────────────────────────────

  it('counts EVERY visible rating, whether or not its text was approved', async () => {
    // The owner's decision of 2026-09-10: stars count the moment they are given.
    // A three-star rating whose comment is still in the moderation queue is part
    // of the product's average today, not whenever someone gets round to reading
    // the sentence next to it.
    reviewGroupBy.mockResolvedValue([
      { productId: 'product-1', _avg: { rating: 4.5 }, _count: { rating: 8 } },
    ]);

    const result = await repo.aggregate('product-1');

    expect(reviewGroupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { productId: 'product-1', ratingVisible: true } }),
    );
    expect(result).toEqual({ ratingAverage: 4.5, ratingCount: 8 });
  });

  it('does not consult the text status when aggregating', async () => {
    await repo.aggregate('product-1');

    // Spelled out separately from the `toEqual` above because this is the exact
    // regression: leaving a `textStatus` arm in the aggregate would still produce
    // a plausible-looking average — just the OLD one.
    expect(reviewGroupBy.mock.calls[0][0].where).not.toHaveProperty('textStatus');
  });

  it('reports no rating at all rather than zero when the product has none', async () => {
    reviewGroupBy.mockResolvedValue([]);

    expect(await repo.aggregate('product-1')).toEqual({ ratingAverage: null, ratingCount: 0 });
  });

  // ─── 2. the public list shows approved TEXTS ────────────────────────────────

  it('lists only approved texts, and only rows that actually have one', async () => {
    await repo.findApprovedByProduct('product-1', 1, 10);

    const where = reviewFindMany.mock.calls[0][0].where;
    expect(where).toEqual({
      productId: 'product-1',
      textStatus: 'APPROVED',
      hiddenAt: null,
      comment: { not: null },
      NOT: { comment: '' },
    });
    // A star-only row is APPROVED-able and must still never reach the list: it
    // would render as an author, a date and an empty speech bubble.
    expect(where).not.toHaveProperty('ratingVisible');
  });

  // TASK-587: the shop's answer travels with the review it answers. A second
  // round-trip per page would be the alternative, on a PUBLIC, uncached endpoint
  // that already fought off one N+1 (TASK-298).
  it('brings the shop reply along with the public list', async () => {
    await repo.findApprovedByProduct('product-1', 1, 10);

    expect(reviewFindMany.mock.calls[0][0].include).toEqual({ reply: true });
  });

  it('counts the page with the same filter, so `meta.total` matches what is shown', async () => {
    await repo.findApprovedByProduct('product-1', 1, 10);

    expect(reviewCount).toHaveBeenCalledWith({ where: reviewFindMany.mock.calls[0][0].where });
  });

  // ─── 3. rejecting a text leaves the rating alone ────────────────────────────

  it('rejects a TEXT by status, never by deleting the row — from the loaded version', async () => {
    const loadedAt = '2026-11-29T08:00:00.123Z';
    const tx = {
      review: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn(),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'review-1' }),
      },
    };
    transaction.mockImplementation((fn: (client: typeof tx) => unknown) => fn(tx));

    await repo.rejectText('review-1', loadedAt);

    // TASK-2673: the version is in the UPDATE's own WHERE, so a colleague's verdict
    // given meanwhile makes this match nothing (409) instead of being reversed.
    expect(tx.review.updateMany).toHaveBeenCalledWith({
      where: { id: 'review-1', updatedAt: new Date(loadedAt) },
      data: { textStatus: 'REJECTED' },
    });
    // Neither the rating nor its visibility may appear in the update: a moderator
    // turning down a sentence must not move the product's score.
    const written = tx.review.updateMany.mock.calls[0][0].data;
    expect(written).not.toHaveProperty('rating');
    expect(written).not.toHaveProperty('ratingVisible');
  });
});

/**
 * Bulk moderation (TASK-585) — the per-row buttons applied to a selection.
 *
 * `reject` used to `deleteMany`. It now writes a status, which is the difference
 * between an operator clearing a backlog and an operator destroying an unknown
 * number of ratings.
 */
describe('ReviewRepository — moderateMany writes statuses, never deletes', () => {
  let repo: ReviewRepository;

  const txFindMany = jest.fn();
  const txUpdateMany = jest.fn();
  const txDeleteMany = jest.fn();
  const tx = {
    review: { findMany: txFindMany, updateMany: txUpdateMany, deleteMany: txDeleteMany },
  };

  const prismaMock = {
    order: { findMany: jest.fn() },
    orderItem: { findFirst: jest.fn() },
    review: {},
    $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    txUpdateMany.mockResolvedValue({ count: 2 });
    txDeleteMany.mockResolvedValue({ count: 2 });
    const module: TestingModule = await Test.createTestingModule({
      providers: [ReviewRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();
    repo = module.get(ReviewRepository);
  });

  it('rejects a batch by setting REJECTED — the ratings survive', async () => {
    txFindMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);

    const count = await repo.moderateMany(['a', 'b'], 'reject');

    expect(txDeleteMany).not.toHaveBeenCalled();
    expect(txUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['a', 'b'] } },
      data: { textStatus: 'REJECTED' },
    });
    expect(count).toBe(2);
  });

  it('approves a batch by setting APPROVED', async () => {
    txFindMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);

    await repo.moderateMany(['a', 'b'], 'approve');

    expect(txUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['a', 'b'] } },
      data: { textStatus: 'APPROVED' },
    });
  });

  it('still aborts the whole batch on an unknown id', async () => {
    txFindMany.mockResolvedValue([{ id: 'a' }]);

    await expect(repo.moderateMany(['a', 'gone'], 'reject')).rejects.toThrow(/gone/);
    expect(txUpdateMany).not.toHaveBeenCalled();
  });
});

/**
 * The author's own row (TASK-586) — the two lookups and the one write behind
 * «дописати текст до вже поставленої оцінки» (owner's decision 5).
 *
 * Prisma is mocked, so what is pinned is the WHERE SHAPE, and here that shape IS
 * the authorisation. `findOwnById` carries the author id as a FILTER rather than
 * fetching the row and comparing afterwards; drop that arm and the endpoint
 * happily lets anyone rewrite anyone's review, with nothing on screen to show for
 * it.
 */
describe("ReviewRepository — the author's own review (TASK-586)", () => {
  let repo: ReviewRepository;

  const reviewFindFirst = jest.fn();
  const reviewUpdate = jest.fn();

  const prismaMock = {
    order: { findMany: jest.fn() },
    orderItem: { findFirst: jest.fn() },
    review: { findFirst: reviewFindFirst, update: reviewUpdate },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    reviewFindFirst.mockResolvedValue(null);
    reviewUpdate.mockResolvedValue({ id: 'review-1' });
    const module: TestingModule = await Test.createTestingModule({
      providers: [ReviewRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();
    repo = module.get(ReviewRepository);
  });

  it('finds the caller’s own row for a product, and skips a hidden one', async () => {
    await repo.findOwnByProduct('user-1', 'product-1');

    expect(reviewFindFirst).toHaveBeenCalledWith({
      where: { userId: 'user-1', productId: 'product-1', hiddenAt: null },
    });
  });

  it('scopes the by-id lookup to the author, so a stranger finds nothing', async () => {
    await repo.findOwnById('review-1', 'user-1');

    expect(reviewFindFirst).toHaveBeenCalledWith({
      where: { id: 'review-1', userId: 'user-1', hiddenAt: null },
    });
  });

  it('writes the new text and sends it back to moderation, touching nothing else', async () => {
    await repo.updateComment('review-1', 'Added a week later');

    expect(reviewUpdate).toHaveBeenCalledWith({
      where: { id: 'review-1' },
      data: { comment: 'Added a week later', textStatus: 'PENDING' },
    });
    // An edit is a statement about the TEXT. A `rating` or `ratingVisible` in this
    // payload would let an author move the product's score from a comment box.
    const written = reviewUpdate.mock.calls[0][0].data;
    expect(written).not.toHaveProperty('rating');
    expect(written).not.toHaveProperty('ratingVisible');
    expect(written).not.toHaveProperty('hiddenAt');
  });
});

/**
 * The shop's reply (TASK-587) — one per review, by the schema's `@unique` on
 * `ReviewReply.reviewId` and by the owner's decision that there is no thread.
 *
 * The write is an UPSERT for a plain reason: fixing a typo in a published answer
 * is a real need, and `create` would answer it with a unique-constraint error at
 * best, or a second row at worst. A second row is not a lesser feature — it is a
 * review with two shop answers and no rule about which one renders.
 */
describe('ReviewRepository — the shop replies once (TASK-587)', () => {
  let repo: ReviewRepository;

  const replyUpsert = jest.fn();
  const replyFind = jest.fn();
  /** TASK-2537: the version of "no reply yet" — what a first answer echoes. */
  const NO_REPLY = reviewReplyVersionOf(null);

  const tx = {
    reviewReply: { upsert: replyUpsert, findUnique: replyFind },
    // `pg_advisory_xact_lock` of the review's reply.
    $executeRaw: jest.fn(),
  };
  const prismaMock = {
    order: { findMany: jest.fn() },
    orderItem: { findFirst: jest.fn() },
    review: {},
    reviewReply: tx.reviewReply,
    $transaction: jest.fn((cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    replyUpsert.mockResolvedValue({ id: 'reply-1' });
    replyFind.mockResolvedValue(null);
    const module: TestingModule = await Test.createTestingModule({
      providers: [ReviewRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();
    repo = module.get(ReviewRepository);
  });

  it('upserts on the review id, so posting again REPLACES the answer', async () => {
    await repo.upsertReply('review-1', 'staff-1', 'Дякуємо!', NO_REPLY);

    expect(replyUpsert).toHaveBeenCalledWith({
      where: { reviewId: 'review-1' },
      create: { reviewId: 'review-1', authorUserId: 'staff-1', body: 'Дякуємо!' },
      update: { authorUserId: 'staff-1', body: 'Дякуємо!' },
    });
  });

  it('re-attributes a corrected answer to whoever corrected it', async () => {
    // The `update` arm carries `authorUserId` deliberately: after an edit, the
    // person answerable for the words on screen is the one who wrote THOSE words,
    // not whoever opened the thread.
    replyFind.mockResolvedValue({ body: 'Дякуємо!' });
    await repo.upsertReply(
      'review-1',
      'second-staffer',
      'Уточнення.',
      reviewReplyVersionOf({ body: 'Дякуємо!' }),
    );

    expect(replyUpsert.mock.calls[0][0].update).toEqual({
      authorUserId: 'second-staffer',
      body: 'Уточнення.',
    });
  });

  it('locks the reply and refuses one that moved on with 409 STALE_WRITE (TASK-2537)', async () => {
    // A colleague answered after this operator loaded the row ("no reply yet").
    replyFind.mockResolvedValue({ body: 'Відповідь колеги' });

    await expect(repo.upsertReply('review-1', 'staff-1', 'Моя', NO_REPLY)).rejects.toMatchObject({
      response: { error: 'STALE_WRITE' },
    });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(replyUpsert).not.toHaveBeenCalled();
  });
});

/**
 * What a submission records (TASK-588).
 *
 * Two columns arrive with the row and can never be reconstructed afterwards:
 * `ratingVisible`, the email gate's verdict at the moment of writing, and
 * `createdIp`, the only input the abuse signals have. Both are decided by the
 * service and written verbatim here; what this block pins is that the write
 * actually carries them and that `textStatus` stays the repository's own
 * invariant rather than something a caller can set.
 */
describe('ReviewRepository — what a submission records (TASK-588)', () => {
  let repo: ReviewRepository;

  const reviewCreate = jest.fn();
  const userFindUnique = jest.fn();

  const prismaMock = {
    order: { findMany: jest.fn() },
    orderItem: { findFirst: jest.fn() },
    review: { create: reviewCreate },
    user: { findUnique: userFindUnique },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    reviewCreate.mockResolvedValue({ id: 'review-1' });
    const module: TestingModule = await Test.createTestingModule({
      providers: [ReviewRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();
    repo = module.get(ReviewRepository);
  });

  it('writes the email gate’s verdict and the submitter’s address', async () => {
    await repo.create({
      userId: 'user-1',
      productId: 'product-1',
      rating: 5,
      comment: 'Чудово',
      ratingVisible: true,
      createdIp: '203.0.113.42',
    });

    expect(reviewCreate).toHaveBeenCalledWith({
      data: {
        userId: 'user-1',
        productId: 'product-1',
        rating: 5,
        comment: 'Чудово',
        ratingVisible: true,
        createdIp: '203.0.113.42',
        // Null unless the service says the author is already withdrawn (TASK-598).
        hiddenAt: null,
        hiddenReason: null,
        textStatus: 'PENDING',
      },
    });
  });

  it('leaves an unknown address null instead of defaulting it to anything', async () => {
    await repo.create({
      userId: 'user-1',
      productId: 'product-1',
      rating: 1,
      ratingVisible: false,
      createdIp: null,
    });

    expect(reviewCreate.mock.calls[0][0].data).toMatchObject({
      createdIp: null,
      ratingVisible: false,
      comment: null,
    });
  });

  it('asks the user table whether the author’s address is proven', async () => {
    userFindUnique.mockResolvedValue({ emailVerifiedAt: new Date('2026-09-01T00:00:00.000Z') });

    await expect(repo.isEmailVerified('user-1')).resolves.toBe(true);
    expect(userFindUnique).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      select: { emailVerifiedAt: true },
    });
  });

  it('treats an unstamped address — and a missing user — as unproven', async () => {
    userFindUnique.mockResolvedValueOnce({ emailVerifiedAt: null });
    await expect(repo.isEmailVerified('user-1')).resolves.toBe(false);

    // A user row that is gone must not read as "verified" by falling through a
    // truthiness check on undefined.
    userFindUnique.mockResolvedValueOnce(null);
    await expect(repo.isEmailVerified('ghost')).resolves.toBe(false);
  });
});

/**
 * Withdrawing — and restoring — an account's whole contribution (TASK-589).
 *
 * One click, every row: the abuse lever from the owner's 2026-09-10 decision.
 * Both flags move together because they answer different halves of "is this
 * visible": `hiddenAt` hides the TEXTS (three read paths filter on it) and
 * `ratingVisible` takes the STARS out of every average. Writing one without the
 * other is the failure that looks completely normal on screen — the reviews
 * vanish and the product's score does not budge.
 */
describe('ReviewRepository — hiding a whole account (TASK-589, reasons TASK-599)', () => {
  let repo: ReviewRepository;

  const reviewUpdateMany = jest.fn();
  const reviewFindMany = jest.fn();
  const userFindUnique = jest.fn();

  const prismaMock = {
    order: { findMany: jest.fn() },
    orderItem: { findFirst: jest.fn() },
    review: { updateMany: reviewUpdateMany, findMany: reviewFindMany },
    user: { findUnique: userFindUnique },
    // The hide runs three statements in one transaction; the callback receives
    // the same mock as its `tx`, so every statement lands in `reviewUpdateMany`.
    $transaction: jest.fn((fn: (tx: unknown) => unknown): unknown => fn(prismaMock)),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    reviewUpdateMany.mockResolvedValue({ count: 4 });
    const module: TestingModule = await Test.createTestingModule({
      providers: [ReviewRepository, { provide: PrismaService, useValue: prismaMock }],
    }).compile();
    repo = module.get(ReviewRepository);
  });

  it('takes every row out of the averages and stamps the visible ones with the reason', async () => {
    const written = await repo.hideAuthorReviews('abuser-1', ReviewHiddenReason.MODERATOR);

    const [stars, stamp] = reviewUpdateMany.mock.calls.map((call) => call[0]);
    expect(stars).toEqual({ where: { userId: 'abuser-1' }, data: { ratingVisible: false } });
    expect(stamp.where).toEqual({ userId: 'abuser-1', hiddenAt: null });
    expect(stamp.data.hiddenAt).toBeInstanceOf(Date);
    expect(stamp.data.hiddenReason).toBe(ReviewHiddenReason.MODERATOR);
    expect(written).toBe(4);
  });

  it('takes rows that were already hidden too, rather than only the visible ones', async () => {
    // Re-hiding must be idempotent: a filter like `hiddenAt: null` on the STARS
    // statement would leave a row whose stars were somehow flipped back on still
    // counting, and the operator would have clicked "hide" twice to no effect.
    await repo.hideAuthorReviews('abuser-1', ReviewHiddenReason.BAN);

    expect(reviewUpdateMany.mock.calls[0][0].where).not.toHaveProperty('hiddenAt');
  });

  it('upgrades a weaker reason but never downgrades a stronger one', async () => {
    // A moderator hiding a banned account: the ban's rows become MODERATOR, so
    // the later un-ban cannot lift them.
    await repo.hideAuthorReviews('abuser-1', ReviewHiddenReason.MODERATOR);
    expect(reviewUpdateMany.mock.calls[2][0]).toEqual({
      where: { userId: 'abuser-1', hiddenReason: { in: [ReviewHiddenReason.BAN] } },
      data: { hiddenReason: ReviewHiddenReason.MODERATOR },
    });

    // A ban of a moderated account: BAN is the weakest reason, so there is
    // nothing it may overwrite — no third statement at all.
    reviewUpdateMany.mockClear();
    await repo.hideAuthorReviews('abuser-1', ReviewHiddenReason.BAN);
    expect(reviewUpdateMany).toHaveBeenCalledTimes(2);
  });

  it('restores only the rows the named decision hid', async () => {
    await repo.restoreAuthorReviews('forgiven-1', ReviewHiddenReason.BAN, true);

    expect(reviewUpdateMany).toHaveBeenCalledWith({
      where: { userId: 'forgiven-1', hiddenReason: ReviewHiddenReason.BAN },
      data: { hiddenAt: null, hiddenReason: null, ratingVisible: true },
    });
  });

  it('can restore an account whose ratings still must not count', async () => {
    // Un-hiding is not a licence to skip the email gate: the caller may hand back
    // `false` for an author who has still never confirmed their address, and this
    // must write exactly that rather than "restored, therefore visible".
    await repo.restoreAuthorReviews('unconfirmed-1', ReviewHiddenReason.MODERATOR, false);

    expect(reviewUpdateMany.mock.calls[0][0].data).toEqual({
      hiddenAt: null,
      hiddenReason: null,
      ratingVisible: false,
    });
  });

  it('reports the strongest reason holding an author down', async () => {
    reviewFindMany.mockResolvedValue([
      { hiddenReason: ReviewHiddenReason.BAN },
      { hiddenReason: ReviewHiddenReason.MODERATOR },
    ]);
    await expect(repo.findAuthorHiddenReason('u')).resolves.toBe(ReviewHiddenReason.MODERATOR);

    reviewFindMany.mockResolvedValue([]);
    await expect(repo.findAuthorHiddenReason('u')).resolves.toBeNull();
  });

  it('reads the account hold as DELETED over BAN over none', async () => {
    userFindUnique.mockResolvedValue({ isActive: false, deletedAt: new Date() });
    await expect(repo.findAccountHoldReason('u')).resolves.toBe(ReviewHiddenReason.DELETED);
    userFindUnique.mockResolvedValue({ isActive: false, deletedAt: null });
    await expect(repo.findAccountHoldReason('u')).resolves.toBe(ReviewHiddenReason.BAN);
    userFindUnique.mockResolvedValue({ isActive: true, deletedAt: null });
    await expect(repo.findAccountHoldReason('u')).resolves.toBeNull();
    userFindUnique.mockResolvedValue(null);
    await expect(repo.findAccountHoldReason('u')).resolves.toBeNull();
  });
});

describe('strongerReason (TASK-599)', () => {
  it('ranks DELETED over MODERATOR over BAN, and anything over null', () => {
    expect(strongerReason(ReviewHiddenReason.BAN, ReviewHiddenReason.MODERATOR)).toBe(
      ReviewHiddenReason.MODERATOR,
    );
    expect(strongerReason(ReviewHiddenReason.DELETED, ReviewHiddenReason.MODERATOR)).toBe(
      ReviewHiddenReason.DELETED,
    );
    expect(strongerReason(null, ReviewHiddenReason.BAN)).toBe(ReviewHiddenReason.BAN);
    expect(strongerReason(null, null)).toBeNull();
  });
});
