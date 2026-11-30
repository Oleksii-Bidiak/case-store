import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Review, ReviewHiddenReason, ReviewReply, ReviewTextStatus } from '@prisma/client';
import { assertCollectionVersion, guardedUpdate } from '../common/concurrency';
import { PrismaService } from '../prisma';
import { REVIEW_REPLY_LOCK_RESOURCE, reviewReplyItems } from './review-reply-version';
import {
  AUTHOR_NOT_HIDDEN,
  COUNTS_TOWARD_RATING,
  HAS_TEXT_TO_MODERATE,
  moderationQueueWhere,
  authorVisibilityWhere,
  type AuthorVisibilityFilter,
} from './review.constants';

/**
 * Which pile of the moderation queue to show. Maps 1:1 onto {@link ReviewTextStatus}
 * — the queue is about TEXTS, and since TASK-585 `rejected` is a population rather
 * than a hole where deleted rows used to be.
 *
 * `all` (TASK-601) is not a pile: it is every row, star-only ratings included —
 * see {@link ReviewRepository.findForModeration}.
 */
export type ReviewModerationFilter = 'pending' | 'approved' | 'rejected' | 'all';

/**
 * The moderation list's narrowing filters beyond the text pile and the search
 * term. Every field is optional and absent means "no narrowing" — except
 * `visibility`, whose absence means the queue's own default, `visible`.
 */
export interface ModerationListFilters {
  /** By the moderator's account-wide hide (TASK-596). */
  visibility?: AuthorVisibilityFilter;
  /** One product's reviews — a rating burst (TASK-601). */
  productId?: string;
  /** One address's reviews — a run of 1★ (TASK-601). */
  createdIp?: string;
}

/** Queue pile → the stored text status it selects. */
const MODERATION_FILTER_STATUS: Record<Exclude<ReviewModerationFilter, 'all'>, ReviewTextStatus> = {
  pending: ReviewTextStatus.PENDING,
  approved: ReviewTextStatus.APPROVED,
  rejected: ReviewTextStatus.REJECTED,
};

/**
 * Raised by {@link ReviewRepository.moderateMany} when the batch names a review
 * that no longer exists, so the transaction rolls back instead of half-applying.
 *
 * A domain error, not a `NotFoundException`: repositories in this codebase do
 * not speak HTTP. `ReviewService` maps it.
 */
export class ReviewsNotFoundError extends Error {
  constructor(readonly missingIds: string[]) {
    super(`Unknown review id(s): ${missingIds.join(', ')}`);
    this.name = 'ReviewsNotFoundError';
  }
}

/**
 * Allowed fields for creating a review. The moderation state is not one of them:
 * the text is always inserted `PENDING` and that is enforced here, not passed in
 * by callers.
 */
export interface CreateReviewInput {
  userId: string;
  productId: string;
  rating: number;
  comment?: string | null;
  /**
   * The email gate's verdict at the moment of writing (TASK-588) — decided by the
   * service, because "does this rating count?" is a business rule, not a query.
   */
  ratingVisible: boolean;
  /**
   * The address the submission arrived from, or null when it is not known.
   * Never a placeholder: see the column's docblock in `schema.prisma`.
   */
  createdIp: string | null;
  /**
   * Set when the author was already withdrawn by a moderator (TASK-598), so the
   * new row arrives withdrawn too. Null for everybody else.
   */
  hiddenAt?: Date | null;
  /**
   * Which decision withdrew the author (TASK-599) — required whenever
   * `hiddenAt` is set, null otherwise; the database refuses the pair apart.
   */
  hiddenReason?: ReviewHiddenReason | null;
}

/**
 * The hide reasons, weakest first (TASK-599). A reason is only ever replaced by a
 * STRONGER one: banning an account a moderator already withdrew must leave the
 * moderator's verdict in place, or the un-ban would lift it again — which is the
 * exact defect this ranking exists to prevent.
 */
export const HIDDEN_REASON_RANK: readonly ReviewHiddenReason[] = [
  ReviewHiddenReason.BAN,
  ReviewHiddenReason.MODERATOR,
  ReviewHiddenReason.DELETED,
];

/** The reasons strictly weaker than `reason` — the ones it may overwrite. */
function weakerReasons(reason: ReviewHiddenReason): ReviewHiddenReason[] {
  return HIDDEN_REASON_RANK.slice(0, HIDDEN_REASON_RANK.indexOf(reason));
}

/** The stronger of two reasons (null counts as weaker than any). */
export function strongerReason(
  a: ReviewHiddenReason | null,
  b: ReviewHiddenReason | null,
): ReviewHiddenReason | null {
  if (a === null) return b;
  if (b === null) return a;
  return HIDDEN_REASON_RANK.indexOf(a) >= HIDDEN_REASON_RANK.indexOf(b) ? a : b;
}

/**
 * Aggregated rating for a single product — every rating that counts, whatever
 * became of the text beside it. `ratingAverage` is null when the product has no
 * counting ratings at all. Mirrors the `ProductRating` shape already used in
 * `product.repository.ts`, which must answer the same question the same way.
 */
export interface ReviewAggregateData {
  ratingAverage: number | null;
  ratingCount: number;
}

/**
 * A review with whatever the shop has answered — null when nobody has (TASK-587).
 * At most one, by the `@unique` on `ReviewReply.reviewId`.
 */
export interface ReviewWithReply extends Review {
  reply: ReviewReply | null;
}

/**
 * A moderation-queue row: the review enriched with the author's email/name and
 * the product's name and SKU, needed to render the admin table without extra
 * lookups. `sku` is nullable because `Product.sku` is — a position may be saved
 * before an article number is assigned.
 *
 * Carries the shop's reply too (TASK-587): a queue that does not show what was
 * already answered invites an operator to answer it again, and the upsert behind
 * the reply route would then overwrite a colleague's words without a trace.
 */
export interface ReviewModerationRow extends ReviewWithReply {
  user: { email: string };
  product: { name: string; sku: string | null };
}

/**
 * Result of a paginated review query.
 */
export interface PaginatedReviewsResult {
  reviews: ReviewWithReply[];
  total: number;
}

/**
 * Result of a paginated moderation-queue query (enriched rows).
 */
export interface PaginatedModerationResult {
  reviews: ReviewModerationRow[];
  total: number;
}

/**
 * ReviewRepository — all Prisma access for product reviews lives here
 * (Clean Architecture: services never touch PrismaClient directly).
 *
 * Since TASK-585 a review has TWO independent gates, and every query below picks
 * exactly one of them: `ratingVisible` decides whether the stars count toward the
 * product's score, `textStatus` decides whether the comment may be read. Reaching
 * for the wrong one is the whole class of bug this split introduced — and both
 * mistakes look completely normal on screen.
 */
@Injectable()
export class ReviewRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Insert a new review with its text pending moderation. The unique
   * `(userId, productId)` constraint raises Prisma error P2002 when the user has
   * already reviewed the product — the service maps that to a 409.
   *
   * `textStatus` is written explicitly rather than left to the column default, so
   * the invariant lives where it is enforced: no caller can submit pre-approved
   * text. `ratingVisible` and `createdIp` come from the caller (TASK-588) — the
   * first is the email gate's verdict, the second the only input the abuse
   * signals will ever have for this row, and neither can be reconstructed later.
   */
  create(data: CreateReviewInput): Promise<Review> {
    return this.prisma.review.create({
      data: {
        userId: data.userId,
        productId: data.productId,
        rating: data.rating,
        comment: data.comment ?? null,
        ratingVisible: data.ratingVisible,
        createdIp: data.createdIp,
        hiddenAt: data.hiddenAt ?? null,
        hiddenReason: data.hiddenReason ?? null,
        textStatus: ReviewTextStatus.PENDING,
      },
    });
  }

  /**
   * Why this account's contribution is withdrawn, or null when it is not
   * (TASK-598, reason since TASK-599).
   *
   * Returns the STRONGEST reason among the author's rows, so a new row inherits
   * the decision that is actually holding the rest down — a row written as `BAN`
   * beside thirty `MODERATOR` ones would be the only one an un-ban lifts.
   *
   * `hideAuthorReviews` stamps the rows that exist at that moment and nothing
   * consulted it again, so the lever did not hold: the account is not banned and
   * not logged out, and every review it wrote AFTERWARDS arrived with
   * `ratingVisible = true` and counted immediately. Hiding thirty ratings and
   * watching thirty fresh ones appear is not a moderation action.
   *
   * Asked per submission rather than denormalised onto `User`: submission is not
   * a hot path — it is capped at five an hour per account — and a second flag to
   * keep in step is how `ratingVisible` and `hiddenAt` drifted apart in the first
   * place.
   */
  async findAuthorHiddenReason(userId: string): Promise<ReviewHiddenReason | null> {
    const rows = await this.prisma.review.findMany({
      where: { userId, hiddenReason: { not: null } },
      select: { hiddenReason: true },
      distinct: ['hiddenReason'],
    });
    return rows.reduce<ReviewHiddenReason | null>(
      (acc, row) => strongerReason(acc, row.hiddenReason),
      null,
    );
  }

  /**
   * What is holding the ACCOUNT itself down, as a review hide reason (TASK-599):
   * `DELETED` for a soft-deleted account, `BAN` for a switched-off one, null for
   * a live one (or one that does not exist).
   *
   * Asked when a moderator restores an author: lifting the moderator's verdict
   * must not publish the reviews of an account that is banned or deleted — those
   * rows are handed over to the account's own reason instead, so they come back
   * with the un-ban and not before.
   */
  async findAccountHoldReason(userId: string): Promise<ReviewHiddenReason | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true, deletedAt: true },
    });
    if (!user) return null;
    if (user.deletedAt) return ReviewHiddenReason.DELETED;
    if (!user.isActive) return ReviewHiddenReason.BAN;
    return null;
  }

  /**
   * Whether this author has proven their address (TASK-588) — the email gate's
   * only question.
   *
   * Asked at submission and at restore, never on a read path: `ratingVisible` is
   * the denormalised answer precisely so the catalogue never has to join `users`
   * for it. A missing row reads as unproven rather than falling through a
   * truthiness check, so a deleted account cannot end up counting.
   */
  async isEmailVerified(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerifiedAt: true },
    });
    return user?.emailVerifiedAt != null;
  }

  /**
   * The public list under a product: approved TEXTS, newest first, paginated.
   *
   * Three filters, each excluding something the page must never render:
   *  - `textStatus: APPROVED` — a moderator has read it;
   *  - a non-empty `comment` — a star-only rating is a perfectly valid review that
   *    has nothing to show, and would render as an author, a date and an empty
   *    speech bubble. This is why the rating count and the number of reviews
   *    legitimately differ (the owner's decision, 2026-09-10);
   *  - `hiddenAt: null` — a moderator removed this account's whole contribution.
   *
   * Deliberately NOT filtered on `ratingVisible`: an author whose email is not yet
   * confirmed has no stars in the average, but an approved text of theirs is still
   * a text a human chose to publish.
   */
  async findApprovedByProduct(
    productId: string,
    page: number,
    limit: number,
  ): Promise<PaginatedReviewsResult> {
    const skip = (page - 1) * limit;
    const where: Prisma.ReviewWhereInput = {
      productId,
      textStatus: ReviewTextStatus.APPROVED,
      ...AUTHOR_NOT_HIDDEN,
      ...HAS_TEXT_TO_MODERATE,
    };
    const [reviews, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        // The shop's answer travels with the review it answers (TASK-587). A
        // second round-trip per page is the alternative, on a PUBLIC, uncached
        // endpoint that already had one N+1 removed from it (TASK-298).
        include: { reply: true },
      }),
      this.prisma.review.count({ where }),
    ]);
    return { reviews, total };
  }

  /**
   * The product's rating: average and count over every rating that COUNTS.
   *
   * Filtered by {@link COUNTS_TOWARD_RATING} and nothing else — the text's fate is
   * irrelevant here, which is the owner's decision of 2026-09-10 made literal. A
   * three-star rating whose comment is still in the queue is part of the average
   * today.
   *
   * Returns `{ ratingAverage: null, ratingCount: 0 }` when nothing counts, so the
   * storefront can say «ще немає оцінок» instead of rendering a zero-star product.
   */
  async aggregate(productId: string): Promise<ReviewAggregateData> {
    const groups = await this.prisma.review.groupBy({
      by: ['productId'],
      where: { productId, ...COUNTS_TOWARD_RATING },
      _avg: { rating: true },
      _count: { rating: true },
    });
    const group = groups[0];
    if (!group) {
      return { ratingAverage: null, ratingCount: 0 };
    }
    return { ratingAverage: group._avg.rating, ratingCount: group._count.rating };
  }

  /**
   * List reviews for the admin moderation queue, filtered by the TEXT's status,
   * newest first, paginated. Each row is enriched with the author email/name and
   * the product name.
   *
   * Three piles rather than the old two: since TASK-585 a rejection is a verdict
   * the row keeps, not a deletion, so `rejected` selects something that exists and
   * can be re-read — or reversed.
   *
   * ## Why the queue is about TEXTS and not about rows (TASK-598)
   *
   * `textStatus` is written `PENDING` on every submission, star-only ones
   * included, and this filtered on nothing else — so fifty customers leaving fifty
   * silent five-star ratings produced fifty queue entries with an empty comment
   * and a sidebar badge reading 50. There is nothing to approve in them: the
   * public list requires a non-empty comment, so approving publishes nothing and
   * the only way to clear the badge was to "reject" a review nobody wrote. The
   * owner's decision of 2026-09-10 says star-only records do not appear in the
   * list; they have no business making moderation work either.
   *
   * {@link HAS_TEXT_TO_MODERATE} is the same non-empty test the public list uses,
   * and `hiddenAt` goes with it: a withdrawn account's sentences are not waiting
   * for a verdict, they are withdrawn — by DEFAULT. Since TASK-596 the caller may
   * ask for the withdrawn pile (`visibility: 'hidden'`) or for both, which is how
   * the panel reaches a hidden account's rows to restore them.
   */
  async findForModeration(
    status: ReviewModerationFilter,
    page: number,
    limit: number,
    search?: string,
    filters: ModerationListFilters = {},
  ): Promise<PaginatedModerationResult> {
    const skip = (page - 1) * limit;
    // `all` drops the TEXT arms — the verdict and "there is a sentence" — because
    // the rows a rating-abuse signal counts are mostly star-only, and a list that
    // kept those arms would open empty on exactly the series it was linked to
    // (TASK-601). The visibility arm stays: the signal skips withdrawn rows too.
    const where: Prisma.ReviewWhereInput =
      status === 'all'
        ? authorVisibilityWhere(filters.visibility)
        : moderationQueueWhere(MODERATION_FILTER_STATUS[status], filters.visibility);
    if (filters.productId) {
      where.productId = filters.productId;
    }
    if (filters.createdIp) {
      where.createdIp = filters.createdIp;
    }

    // TASK-423: free-text search over the three things the queue actually
    // displays — the review text, who wrote it, and what it is about. The arms
    // mirror the semantics of `OrderRepository.findAllForAdmin` (case-insensitive
    // `contains`, OR-ed): an operator types a fragment of a name or a product,
    // not a prefix, and «Чохол» must match `чохол`.
    //
    // No phone arm here (unlike orders): a review carries no phone, and the join
    // to `user` would have to widen for a column the queue never shows.
    if (search) {
      where.OR = [
        { comment: { contains: search, mode: 'insensitive' } },
        { user: { email: { contains: search, mode: 'insensitive' } } },
        { product: { name: { contains: search, mode: 'insensitive' } } },
      ];
    }
    const [reviews, total] = await Promise.all([
      this.prisma.review.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: { select: { email: true } },
          // `sku` joined since TASK-430: two positions in this catalogue can share
          // a display name (the same case in two colours), so a moderator reading
          // «Чохол силіконовий» could not tell WHICH one the review is about — and
          // the SKU is what they then search the catalogue by.
          product: { select: { name: true, sku: true } },
          // What the shop has already said (TASK-587) — see ReviewModerationRow.
          reply: true,
        },
      }),
      this.prisma.review.count({ where }),
    ]);
    return { reviews, total };
  }

  /**
   * Find a single review by id. Used by approve/reject to assert existence
   * before mutating.
   */
  findById(id: string): Promise<Review | null> {
    return this.prisma.review.findUnique({ where: { id } });
  }

  /**
   * The caller's OWN review of a product — what `GET /products/:id/reviews/mine`
   * answers (TASK-586). Null when they have not reviewed it.
   *
   * `findFirst` rather than the `userId_productId` unique lookup, because
   * {@link AUTHOR_NOT_HIDDEN} is not part of that index: a row whose author a
   * moderator has hidden must come back as "nothing". Answering it here rather
   * than at the endpoint keeps this lookup and {@link findOwnById} agreeing —
   * otherwise the storefront offers an "add your text" form on a row the PATCH
   * below will refuse, and the author is handed an error they can do nothing
   * about.
   */
  findOwnByProduct(userId: string, productId: string): Promise<Review | null> {
    return this.prisma.review.findFirst({ where: { userId, productId, ...AUTHOR_NOT_HIDDEN } });
  }

  /**
   * One review BY ID, scoped to its author (TASK-586).
   *
   * The author id is a FILTER, not a field to compare after fetching, and that is
   * the authorisation: a row belonging to somebody else is not found, so the
   * endpoint answers 404 and never 403. A 403 would confirm the row exists, which
   * turns `PATCH /api/reviews/:id` into an id oracle — walk the space, keep what
   * answers 403, and you have a map of real reviews without being allowed to read
   * one.
   *
   * {@link AUTHOR_NOT_HIDDEN} for the same reason as above: a hidden account
   * keeps no write access to its own rows.
   */
  findOwnById(id: string, userId: string): Promise<Review | null> {
    return this.prisma.review.findFirst({ where: { id, userId, ...AUTHOR_NOT_HIDDEN } });
  }

  /**
   * Write the author's text and send it back to moderation (TASK-586).
   *
   * Two fields, and no more. `rating` and `ratingVisible` are absent because an
   * edit is a statement about the sentence, not about the score; `hiddenAt` is
   * absent because an author must not be able to un-hide themselves by typing.
   * The unconditional `PENDING` is the owner's decision 5 made literal — text that
   * changed has not been read by anyone, whatever verdict the previous version
   * carried.
   */
  updateComment(id: string, comment: string | null): Promise<Review> {
    return this.prisma.review.update({
      where: { id },
      data: { comment, textStatus: ReviewTextStatus.PENDING },
    });
  }

  /**
   * Publish a review's TEXT. Touches nothing else: the rating was already counting
   * (or already gated by the author's unconfirmed email), and approving a sentence
   * is not a statement about either.
   *
   * `expectedUpdatedAt` (TASK-2673) is the queue row's `updatedAt`: a row a colleague
   * moderated (or whose author was hidden) since is refused with 409 STALE_WRITE, a
   * missing one with 404. See {@link setTextStatus}.
   */
  approve(id: string, expectedUpdatedAt: string): Promise<Review> {
    return this.setTextStatus(id, ReviewTextStatus.APPROVED, expectedUpdatedAt);
  }

  /**
   * Turn down a review's TEXT (TASK-585). The row stays, the rating keeps counting,
   * and only the verdict moves.
   *
   * This replaces a hard delete. The old behaviour had two costs that were never
   * visible from the admin panel: the author's rating disappeared from the
   * product's average, and the freed `(userId, productId)` slot let the same person
   * post the same text again — so rejecting abuse was also inviting it back.
   *
   * Guarded by `expectedUpdatedAt` like {@link approve} (TASK-2673).
   */
  rejectText(id: string, expectedUpdatedAt: string): Promise<Review> {
    return this.setTextStatus(id, ReviewTextStatus.REJECTED, expectedUpdatedAt);
  }

  /**
   * The one verdict write behind {@link approve} / {@link rejectText}: through
   * {@link guardedUpdate}, so two moderators giving opposite verdicts from the same
   * loaded row cannot silently reverse each other — the later one matches 0 rows.
   *
   * Nothing else that writes `reviews` moves `updatedAt` without really changing the row:
   * there are no vote / helpful counters, and the shop's reply is its own table.
   */
  private setTextStatus(
    id: string,
    textStatus: ReviewTextStatus,
    expectedUpdatedAt: string,
  ): Promise<Review> {
    return this.prisma.$transaction(async (tx) => {
      await guardedUpdate(
        tx.review,
        { id, expectedUpdatedAt },
        { textStatus },
        { notFound: () => new NotFoundException('Review not found') },
      );
      return tx.review.findUniqueOrThrow({ where: { id } });
    });
  }

  /**
   * Approve or reject many review TEXTS at once (TASK-356), in one transaction.
   *
   * All-or-nothing on purpose: missing ids abort before any write — including the
   * case where a colleague moderated the same queue a second earlier, which is
   * exactly when two people are working a review backlog together. Nothing is
   * destroyed either way since TASK-585, so a half-applied batch is now merely
   * confusing rather than unrecoverable, but a moderation queue that silently
   * skipped part of a selection would still leave rows nobody looks at again.
   *
   * Returns how many rows were written.
   */
  async moderateMany(ids: string[], action: 'approve' | 'reject'): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.review.findMany({
        where: { id: { in: ids } },
        select: { id: true },
      });

      if (found.length !== ids.length) {
        const known = new Set(found.map((row) => row.id));
        throw new ReviewsNotFoundError(ids.filter((id) => !known.has(id)));
      }

      const { count } = await tx.review.updateMany({
        where: { id: { in: ids } },
        data: {
          textStatus: action === 'reject' ? ReviewTextStatus.REJECTED : ReviewTextStatus.APPROVED,
        },
      });
      return count;
    });
  }

  /**
   * Withdraw an account's WHOLE contribution in one write (TASK-589) — every
   * rating and every text, which is the abuse lever from the owner's 2026-09-10
   * decision.
   *
   * BOTH flags move, because they answer different halves of "is this visible":
   * `hiddenAt` is what the three text read-paths filter on, `ratingVisible` is
   * what keeps the stars out of every average. Writing one without the other
   * leaves a state that looks entirely normal — the reviews disappear and the
   * product's score does not move.
   *
   * Since TASK-599 it also records WHICH decision withdrew the rows. Three
   * statements in one transaction:
   *  1. every row of the author loses its stars — unfiltered on purpose, so
   *     re-hiding stays idempotent and a row whose stars had somehow been flipped
   *     back on is caught, rather than leaving the operator clicking a button
   *     that does nothing;
   *  2. visible rows are stamped hidden now, with `reason`;
   *  3. rows already hidden for a WEAKER reason take `reason` but keep their
   *     `hiddenAt` — "hidden when" is what an appeal asks. Rows hidden for an
   *     equal or stronger reason are left alone: see {@link HIDDEN_REASON_RANK}.
   *
   * Returns how many of the author's rows there are — the number the operator is
   * told was withdrawn, as before.
   */
  async hideAuthorReviews(userId: string, reason: ReviewHiddenReason): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.review.updateMany({
        where: { userId },
        data: { ratingVisible: false },
      });
      await tx.review.updateMany({
        where: { userId, hiddenAt: null },
        data: { hiddenAt: new Date(), hiddenReason: reason },
      });
      const weaker = weakerReasons(reason);
      if (weaker.length > 0) {
        await tx.review.updateMany({
          where: { userId, hiddenReason: { in: weaker } },
          data: { hiddenReason: reason },
        });
      }
      return count;
    });
  }

  /**
   * Give an account back what ONE decision took (TASK-589; reason since
   * TASK-599).
   *
   * Only rows hidden for exactly `reason` come back. An un-ban lifts `BAN` and
   * leaves a moderator's `MODERATOR` rows where they are — before TASK-599 it
   * cleared `hiddenAt` on every row of the user, so switching a banned spammer
   * back on republished everything a moderator had pulled, without a trace.
   *
   * `ratingVisible` is a PARAMETER rather than a hard `true`, and that is the
   * point: the flag folds two gates — the hide and the author's confirmed address
   * — so lifting the first does not waive the second. The service re-asks the
   * email gate and passes the answer here; a `true` written blind would turn an
   * ordinary un-ban into a way around it, with nothing on any screen to say so.
   *
   * Returns how many rows were restored.
   */
  async restoreAuthorReviews(
    userId: string,
    reason: ReviewHiddenReason,
    ratingVisible: boolean,
  ): Promise<number> {
    const { count } = await this.prisma.review.updateMany({
      where: { userId, hiddenReason: reason },
      data: { hiddenAt: null, hiddenReason: null, ratingVisible },
    });
    return count;
  }

  /**
   * Hand rows hidden for `from` over to `to`, keeping them hidden (TASK-599).
   *
   * What a moderator's restore does to a banned or deleted account: the
   * moderator's verdict is lifted, but the account's own state still holds the
   * rows, so they wait under that reason instead of being published.
   *
   * Returns how many rows changed hands.
   */
  async relabelAuthorReviews(
    userId: string,
    from: ReviewHiddenReason,
    to: ReviewHiddenReason,
  ): Promise<number> {
    const { count } = await this.prisma.review.updateMany({
      where: { userId, hiddenReason: from },
      data: { hiddenReason: to },
    });
    return count;
  }

  /**
   * Write the shop's answer to a review (TASK-587).
   *
   * An UPSERT keyed on `reviewId`, which the schema makes unique. Two reasons it
   * is not a plain `create`:
   *  - correcting a published answer is an ordinary need — a typo, a price that
   *    changed, a promise the shop can no longer keep — and `create` would meet it
   *    with a constraint violation;
   *  - without the `@unique` a `create` would instead leave TWO answers under one
   *    review, and nothing in the system says which of them renders.
   *
   * The `update` arm carries `authorUserId` deliberately: after an edit, the
   * person answerable for the words on screen is whoever wrote THOSE words, not
   * whoever answered first.
   *
   * TASK-2537: only if the reply is still the one the operator saw — `expectedVersion`
   * (`reviewReplyVersionOf`, `[]` for "no reply yet") is compared under the
   * `review-reply` advisory lock; a reply that moved on (a colleague answered or
   * corrected it) is refused with 409 STALE_WRITE and nothing is written. The upsert
   * runs under the same lock, so two first answers cannot both pass. Returns the reply
   * as stored, from the same transaction.
   */
  upsertReply(
    reviewId: string,
    authorUserId: string,
    body: string,
    expectedVersion: string,
  ): Promise<ReviewReply> {
    return this.prisma.$transaction(async (tx) => {
      await assertCollectionVersion(
        tx,
        [REVIEW_REPLY_LOCK_RESOURCE, reviewId],
        async (client) =>
          reviewReplyItems(
            await client.reviewReply.findUnique({
              where: { reviewId },
              select: { body: true },
            }),
          ),
        expectedVersion,
      );
      return tx.reviewReply.upsert({
        where: { reviewId },
        create: { reviewId, authorUserId, body },
        update: { authorUserId, body },
      });
    });
  }

  /**
   * Whether the user has at least one order line item for the given product —
   * powers the "verified purchase" badge. Truthy result → verified.
   *
   * Single-review path (submission). Lists use {@link findVerifiedPurchaserIds}.
   */
  async isVerifiedPurchase(userId: string, productId: string): Promise<boolean> {
    const orderItem = await this.prisma.orderItem.findFirst({
      where: { productId, order: { userId } },
      select: { id: true },
    });
    return orderItem !== null;
  }

  /**
   * Which of `userIds` have at least one order line item for `productId` — the BATCHED twin
   * of {@link isVerifiedPurchase}, resolving the verified-purchase badge for a WHOLE review
   * page in one query instead of one per review (the N+1 the public product-reviews endpoint
   * used to fan out; same shape as `ProductRepository.getRatingsByProductId`).
   *
   * The predicate is deliberately IDENTICAL to `isVerifiedPurchase`'s — an order of the user's
   * containing the product, whatever its status and including soft-deleted ones. The badge
   * must not change, only the query count. Users absent from the returned set are unverified.
   */
  async findVerifiedPurchaserIds(productId: string, userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) {
      return new Set();
    }
    // Grouped from the ORDER side: `distinct` needs a scalar, and `Order.userId` is one —
    // `OrderItem` only reaches the user through its relation.
    const orders = await this.prisma.order.findMany({
      where: { userId: { in: userIds }, items: { some: { productId } } },
      select: { userId: true },
      distinct: ['userId'],
    });
    // `Order.userId` is nullable since TASK-338 (guest orders), so the select is typed
    // `string | null`. A null cannot actually reach here — SQL `IN` never matches NULL,
    // so the `userIds` filter already excludes guest orders — but it is dropped rather
    // than cast, because that is also the correct behaviour: a guest purchase carries no
    // account to attach a verified-purchase badge to.
    return new Set(orders.flatMap((order) => (order.userId === null ? [] : [order.userId])));
  }

  /**
   * Existence check used to raise a 409 before attempting an insert when a user
   * already reviewed a product. Relies on the unique `(userId, productId)` index.
   */
  findExisting(userId: string, productId: string): Promise<Review | null> {
    return this.prisma.review.findUnique({
      where: { userId_productId: { userId, productId } },
    });
  }
}
