import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { Prisma, ReviewHiddenReason, type Review } from '@prisma/client';
import { ReviewRepository, ReviewsNotFoundError } from './review.repository';
import {
  ReviewEntity,
  ReviewAggregateEntity,
  AdminReviewEntity,
  OwnReviewEntity,
  AdminReviewReplyEntity,
} from './entities';
import { ReviewModerationStatus } from './dto';
import type {
  CreateReviewDto,
  ReviewListQueryDto,
  AdminReviewQueryDto,
  UpdateReviewDto,
  CreateReviewReplyDto,
} from './dto';
import type { Paginated } from '../common/pagination';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;
/** Admin moderation queue default — the one admin page size (TASK-423). */
const DEFAULT_MODERATION_LIMIT = 20;

/**
 * One page of a product's approved reviews together with the product's rating
 * aggregate (which counts every rating, not just this page — see
 * {@link ReviewService.getApprovedReviews}).
 */
export interface ApprovedReviewsPage extends Paginated<ReviewEntity> {
  aggregate: ReviewAggregateEntity;
}

/**
 * ReviewService — business logic for product reviews.
 *
 * Responsibilities:
 *  - submission with the one-review-per-user-per-product guard (409) and the
 *    verified-purchase badge,
 *  - public reads: the rating aggregate over every counting rating, alongside the
 *    page of approved TEXTS — two different populations since TASK-585, which is
 *    why `aggregate.ratingCount` and `meta.total` legitimately disagree,
 *  - admin moderation of the TEXT (approve / reject), which never touches the
 *    rating beside it.
 *
 * The service never touches Prisma directly — all persistence goes through
 * {@link ReviewRepository}.
 */
@Injectable()
export class ReviewService {
  constructor(
    private readonly reviewRepository: ReviewRepository,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ReviewService.name);
  }

  /**
   * Submit a review for a product on behalf of an authenticated user.
   *
   * A user may review a product only once: the unique `(userId, productId)`
   * slot is checked up front and again defensively by catching Prisma's P2002
   * (handles the race where two requests pass the pre-check concurrently). The
   * text is created `PENDING` and carries a `verifiedPurchase` badge when the user
   * has an order line item for it.
   *
   * ## The email gate (TASK-588, the owner's decision 7)
   *
   * A rating from an author who has not confirmed their address is STORED but
   * does not count. Not refused: refusing would throw away the ratings of the
   * many people who confirm a day later, and would tell a spammer exactly which
   * of their accounts is worth verifying. The verdict is written into
   * `ratingVisible` at insert time rather than derived on read, because the
   * catalogue asks "does this count?" for every card on every page and cannot
   * afford to join `users` for the answer.
   *
   * `createdIp` is recorded for the abuse signals (TASK-589) and for nothing
   * else.
   *
   * @throws ConflictException when the user already reviewed the product.
   */
  async submitReview(
    userId: string,
    productId: string,
    dto: CreateReviewDto,
    createdIp: string | null,
  ): Promise<ReviewEntity> {
    const existing = await this.reviewRepository.findExisting(userId, productId);
    if (existing) {
      throw new ConflictException('You have already reviewed this product');
    }

    const [verifiedPurchase, emailVerified, hiddenReasonFound] = await Promise.all([
      this.reviewRepository.isVerifiedPurchase(userId, productId),
      this.reviewRepository.isEmailVerified(userId),
      this.reviewRepository.findAuthorHiddenReason(userId),
    ]);
    const authorHiddenReason = hiddenReasonFound ?? null;

    // Both gates, and the moderator's outranks the author's own (TASK-598). A
    // withdrawn account is not banned and not logged out, so without this arm it
    // simply went on submitting: the thirty ratings a moderator had just pulled
    // came straight back as thirty new ones that counted on arrival.
    const ratingVisible = emailVerified && authorHiddenReason === null;

    let review: Review;
    try {
      review = await this.reviewRepository.create({
        userId,
        productId,
        rating: dto.rating,
        comment: dto.comment ?? null,
        ratingVisible,
        createdIp,
        // Stamped so the row is withdrawn on every path the flag governs — the
        // public list, the author's own view, the moderation queue — and not only
        // in the average.
        hiddenAt: authorHiddenReason ? new Date() : null,
        // The reason the rest of the account is held under (TASK-599), so this
        // row is lifted by the same decision as its siblings and no other.
        hiddenReason: authorHiddenReason,
      });
    } catch (error) {
      // P2002 = unique constraint violation: a concurrent request inserted the
      // review between the pre-check and this insert. Surface the same 409.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('You have already reviewed this product');
      }
      throw error;
    }

    // `ratingVisible` is logged because it is the one thing about a submission
    // that is invisible to the person who made it: an unconfirmed author sees
    // their review accepted and their stars never appear anywhere.
    this.logger.info(
      { reviewId: review.id, userId, productId, ratingVisible },
      'Review submitted (pending)',
    );
    return ReviewEntity.fromPrisma(review, verifiedPurchase);
  }

  /**
   * A product's approved review TEXTS (paginated) together with its rating
   * aggregate.
   *
   * The two numbers are counted over DIFFERENT populations and are meant to
   * differ: `aggregate.ratingCount` is every rating that counts (star-only rows
   * included), `meta.total` is the texts this list can actually render. The owner
   * accepted that explicitly on 2026-09-10 — «кількість оцінок і кількість
   * відгуків можуть відрізнятись, і це нормально» — so nothing here reconciles
   * them. Doing so would hide the very ratings the split exists to surface.
   */
  async getApprovedReviews(
    productId: string,
    query: ReviewListQueryDto,
  ): Promise<ApprovedReviewsPage> {
    const page = query.page ?? DEFAULT_PAGE;
    const limit = query.limit ?? DEFAULT_LIMIT;

    const [{ reviews, total }, aggregate] = await Promise.all([
      this.reviewRepository.findApprovedByProduct(productId, page, limit),
      this.reviewRepository.aggregate(productId),
    ]);

    // The verified-purchase badge for the WHOLE page in ONE query. This used to be one
    // `isVerifiedPurchase` call per review inside a `Promise.all` — an N+1 that grew with the
    // page size (≤ 50) on a PUBLIC, uncached endpoint. The badge rule is unchanged: an author
    // is verified iff they have an order line item for this product.
    const verifiedUserIds = await this.reviewRepository.findVerifiedPurchaserIds(productId, [
      ...new Set(reviews.map((review) => review.userId)),
    ]);

    const items = reviews.map((review) =>
      ReviewEntity.fromPrisma(review, verifiedUserIds.has(review.userId)),
    );

    return {
      items,
      aggregate: ReviewAggregateEntity.fromAggregate(aggregate),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * The caller's own review of a product, or null (TASK-586).
   *
   * The storefront cannot offer «дописати текст» without first knowing there is a
   * rating to add text to, and it cannot learn that from the public list: a
   * star-only row deliberately never appears there. Hence a separate read, in the
   * author's own projection — see {@link OwnReviewEntity} for what it does and
   * does not carry.
   */
  async getOwnReview(userId: string, productId: string): Promise<OwnReviewEntity | null> {
    const review = await this.reviewRepository.findOwnByProduct(userId, productId);
    return review ? OwnReviewEntity.fromPrisma(review) : null;
  }

  /**
   * The author adds or changes the text beside a rating they already left
   * (TASK-586 — owner's decision 5, 2026-09-10). The new text goes back to
   * moderation; the rating does not move.
   *
   * An ABSENT `comment` is not an erasure. `{}` is what a half-wired form sends,
   * and reading it as «clear the text» would wipe a published comment, drop the
   * row back into the queue, and leave the author with no copy of what they wrote
   * — all in answer to a request that asked for nothing. So the row is returned
   * unchanged instead.
   *
   * @throws NotFoundException when no such review exists, when it belongs to
   *         somebody else, or when its author has been hidden — one answer for
   *         three cases, because distinguishing them is what makes an oracle.
   */
  async updateOwnReview(
    userId: string,
    id: string,
    dto: UpdateReviewDto,
  ): Promise<OwnReviewEntity> {
    const existing = await this.reviewRepository.findOwnById(id, userId);
    if (!existing) {
      throw new NotFoundException('Review not found');
    }

    if (dto.comment === undefined) {
      return OwnReviewEntity.fromPrisma(existing);
    }

    const updated = await this.reviewRepository.updateComment(id, dto.comment);
    this.logger.info(
      { reviewId: id, userId },
      'Review text edited by its author (back to PENDING)',
    );
    return OwnReviewEntity.fromPrisma(updated);
  }

  /**
   * List reviews for the admin moderation queue, filtered by status
   * (`pending` by default). Rows are enriched with author email and product
   * name for the admin table.
   */
  async getReviewsForModeration(query: AdminReviewQueryDto): Promise<Paginated<AdminReviewEntity>> {
    const page = query.page ?? DEFAULT_PAGE;
    // The admin queue's own default, 20 — the one page size every admin table
    // now uses (TASK-423). Deliberately NOT the storefront's DEFAULT_LIMIT: the
    // public per-product list and a moderation backlog are read by different
    // people for different reasons.
    const limit = query.limit ?? DEFAULT_MODERATION_LIMIT;
    const status = query.status ?? ReviewModerationStatus.PENDING;

    const { reviews, total } = await this.reviewRepository.findForModeration(
      status,
      page,
      limit,
      query.search,
      // Passed through as-is: absent means the queue's own default (`visible`),
      // decided once in `moderationQueueWhere` rather than again here.
      {
        visibility: query.visibility,
        productId: query.productId,
        createdIp: query.createdIp,
      },
    );

    return {
      items: reviews.map((row) => AdminReviewEntity.fromModerationRow(row)),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Publish a pending review's TEXT to the storefront. The rating beside it is
   * untouched — it was already counting, or is waiting on the author's email.
   *
   * @throws NotFoundException when no review has the given id.
   */
  async approveReview(id: string, expectedUpdatedAt: string): Promise<ReviewEntity> {
    const existing = await this.reviewRepository.findById(id);
    if (!existing) {
      throw new NotFoundException('Review not found');
    }

    // TASK-2673: 409 STALE_WRITE when the row moved on since the queue loaded it.
    const approved = await this.reviewRepository.approve(id, expectedUpdatedAt);
    this.logger.info({ reviewId: id }, 'Review text approved');
    return ReviewEntity.fromPrisma(approved);
  }

  /**
   * Turn down a review's TEXT (TASK-585). The row survives and the rating keeps
   * counting: a moderator judging a sentence is not judging the score, and the old
   * hard delete conflated the two — quietly moving the product's average as a side
   * effect, with no record that it had.
   *
   * @throws NotFoundException when no review has the given id.
   */
  async rejectReview(id: string, expectedUpdatedAt: string): Promise<ReviewEntity> {
    const existing = await this.reviewRepository.findById(id);
    if (!existing) {
      throw new NotFoundException('Review not found');
    }

    // TASK-2673: 409 STALE_WRITE when the row moved on since the queue loaded it.
    const rejected = await this.reviewRepository.rejectText(id, expectedUpdatedAt);
    this.logger.info({ reviewId: id }, 'Review text rejected (rating kept)');
    return ReviewEntity.fromPrisma(rejected);
  }

  /**
   * The shop answers a review (TASK-587 — owner's decision of 2026-09-14).
   *
   * One answer per review, so posting again REPLACES the text rather than adding
   * a second: there is no thread, and a correction is a normal thing to need.
   *
   * `actorUserId` is recorded on the row for accountability and is deliberately
   * absent from what comes back — the customer is answered by the shop, not by an
   * employee. See {@link ReviewReplyEntity}.
   *
   * @throws NotFoundException when no review has the given id.
   */
  async replyToReview(
    id: string,
    actorUserId: string,
    dto: Pick<CreateReviewReplyDto, 'body'>,
    expectedReplyVersion: string,
  ): Promise<AdminReviewReplyEntity> {
    const existing = await this.reviewRepository.findById(id);
    if (!existing) {
      throw new NotFoundException('Review not found');
    }

    // TASK-2537: 409 STALE_WRITE when a colleague answered or corrected meanwhile.
    const reply = await this.reviewRepository.upsertReply(
      id,
      actorUserId,
      dto.body,
      expectedReplyVersion,
    );
    this.logger.info({ reviewId: id, actorUserId }, 'Shop reply saved');
    return AdminReviewReplyEntity.fromPrismaWithVersion(reply);
  }

  /**
   * Approve or reject many review TEXTS at once (TASK-356) — the moderation
   * queue's per-row buttons applied to a selection, in one transaction.
   *
   * Both actions now write a status, so neither destroys anything. The log line
   * still records the count: an operator who bulk-rejects forty rows and then asks
   * "what happened to those reviews" gets an answer that matches what the database
   * actually did, which the old «deleted» wording would no longer do.
   *
   * @throws NotFoundException when any id is unknown — nothing is written.
   */
  async moderateMany(ids: string[], action: 'approve' | 'reject'): Promise<number> {
    let count: number;
    try {
      count = await this.reviewRepository.moderateMany(ids, action);
    } catch (error) {
      if (error instanceof ReviewsNotFoundError) {
        throw new NotFoundException(error.message);
      }
      throw error;
    }

    this.logger.info(
      { action, count, reviewIds: ids },
      action === 'reject' ? 'Review texts rejected in bulk' : 'Review texts approved in bulk',
    );

    return count;
  }

  /**
   * Withdraw everything an account ever wrote — every rating and every text
   * (TASK-589, the owner's 2026-09-10 decision).
   *
   * Per-row moderation is the wrong instrument here. It answers "is this sentence
   * publishable", one click at a time, and an abuser with thirty ratings costs
   * thirty clicks — while the RATINGS never reach the moderation queue at all, so
   * the screen an operator is looking at does not even show the damage.
   *
   * Also called when an account is banned, which is the other half of the same
   * decision: a ban that leaves the banned person's words on the storefront is
   * not the action the operator thought they were taking.
   *
   * And when an account is soft-deleted (TASK-603): deletion is the stronger
   * action, and it used to do less — a deleted account's texts stayed on the
   * storefront and its stars in the average.
   *
   * `reason` says which of those decisions this is (TASK-599), and it is
   * required rather than defaulted so no caller can forget to choose: each
   * lever later lifts only what it put down — see {@link unhideAuthor}.
   *
   * @returns how many reviews were withdrawn.
   */
  async hideAuthor(userId: string, reason: ReviewHiddenReason): Promise<number> {
    const count = await this.reviewRepository.hideAuthorReviews(userId, reason);
    this.logger.info({ userId, count, reason }, 'Author contribution hidden');
    return count;
  }

  /**
   * Restore an account's contribution (TASK-589).
   *
   * The email gate is RE-ASKED rather than assumed. `ratingVisible` folds two
   * independent gates — a moderator's `hiddenAt` and a proven address — and this
   * call lifts only the first. Forcing the second open would mean an account that
   * never confirmed its address could be handed counting ratings by way of an
   * ordinary un-ban, which no screen in the panel would report.
   *
   * ## Only what `reason` put down comes back (TASK-599)
   *
   * An un-ban passes `BAN` and restores the rows the ban hid — and nothing a
   * moderator hid, before or after the ban. Before this, `activateUser` cleared
   * `hiddenAt` on every row of the account, so switching a banned spammer back
   * on quietly republished everything a moderator had pulled.
   *
   * A moderator's restore passes `MODERATOR`. If the ACCOUNT is itself banned or
   * deleted at that moment, the rows are not published: they are handed over to
   * the account's own reason, so the moderator's verdict is lifted and the
   * reviews come back with the un-ban, not before it. The count returned is then
   * zero — nothing became visible.
   *
   * @returns how many reviews became visible again.
   */
  async unhideAuthor(userId: string, reason: ReviewHiddenReason): Promise<number> {
    if (reason === ReviewHiddenReason.MODERATOR) {
      const hold = await this.reviewRepository.findAccountHoldReason(userId);
      if (hold !== null) {
        const handedOver = await this.reviewRepository.relabelAuthorReviews(userId, reason, hold);
        this.logger.info(
          { userId, handedOver, hold },
          'Moderator hide lifted; reviews stay hidden while the account is held',
        );
        return 0;
      }
    }

    const ratingVisible = await this.reviewRepository.isEmailVerified(userId);
    const count = await this.reviewRepository.restoreAuthorReviews(userId, reason, ratingVisible);
    this.logger.info({ userId, count, ratingVisible, reason }, 'Author contribution restored');
    return count;
  }
}
