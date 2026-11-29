import { ApiProperty } from '@nestjs/swagger';
import { ReviewReply } from '@prisma/client';
import { reviewReplyVersionOf } from '../review-reply-version';

/**
 * The shop's answer to a review, as everybody outside the database sees it
 * (TASK-587).
 *
 * TWO FIELDS, AND THE OMISSION IS THE POINT. `ReviewReply.authorUserId` is
 * recorded — somebody has to be answerable internally for what the shop said —
 * but it is NOT here, because the storefront renders the SHOP and not a person.
 * That is the owner's decision of 2026-09-14, and keeping the id off the wire is
 * what makes it stick: an entity that carried it would sooner or later have a
 * name rendered from it by someone who assumed it was there to be shown.
 *
 * There is also no `updatedAt`. A corrected answer is still the shop's answer;
 * showing a customer that it was edited invites a conversation about what it used
 * to say, which is a thread — and the owner decided there is no thread.
 */
export class ReviewReplyEntity {
  @ApiProperty({
    description: 'The shop’s reply text',
    example: 'Дякуємо за відгук! Передали ваші зауваження постачальнику.',
  })
  body!: string;

  @ApiProperty({ description: 'When the shop answered', example: '2026-07-02T09:15:00.000Z' })
  createdAt!: Date;

  static fromPrisma(reply: ReviewReply): ReviewReplyEntity {
    const entity = new ReviewReplyEntity();
    entity.body = reply.body;
    entity.createdAt = reply.createdAt;
    return entity;
  }
}

/**
 * The answer of `POST /admin/reviews/:id/reply` (TASK-2537): the reply as above plus the
 * `version` the save produced, so the panel can correct its own answer at once without
 * a reload. ADMIN ONLY — the storefront keeps {@link ReviewReplyEntity}: the version is
 * a fingerprint of the text, meaningless to a customer.
 */
export class AdminReviewReplyEntity extends ReviewReplyEntity {
  @ApiProperty({
    description:
      'The reply version this save produced (same meaning as `replyVersion` on the ' +
      'moderation row). Send it as `expectedReplyVersion` with the next correction',
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    pattern: '^[a-f0-9]{64}$',
  })
  version!: string;

  static fromPrismaWithVersion(reply: ReviewReply): AdminReviewReplyEntity {
    const entity = new AdminReviewReplyEntity();
    entity.body = reply.body;
    entity.createdAt = reply.createdAt;
    entity.version = reviewReplyVersionOf(reply);
    return entity;
  }
}
