import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

/** Longest reply we store — the same cap the review it answers is held to. */
export const REVIEW_REPLY_MAX_LENGTH = 1000;

/**
 * Body of `POST /api/admin/reviews/:id/reply` (TASK-587).
 *
 * Only the text. The author is stamped by the server from the authenticated
 * actor, never taken from the client — the same rule as `CreateUserNoteDto`, and
 * for the same reason: an `authorUserId` in the body would let one operator file
 * the shop's public answer under a colleague's name, and this field is the only
 * record of who said it.
 */
export class CreateReviewReplyDto {
  @ApiProperty({
    description: 'The shop’s reply, shown under the review on the storefront',
    example: 'Дякуємо за відгук! Передали ваші зауваження постачальнику.',
    minLength: 1,
    maxLength: REVIEW_REPLY_MAX_LENGTH,
  })
  // Trim BEFORE validating, so three spaces are refused as empty rather than
  // published as a reply block containing a blank line (the `CreateUserNoteDto`
  // precedent — `@IsNotEmpty` alone happily accepts whitespace).
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'body must not be empty' })
  @MaxLength(REVIEW_REPLY_MAX_LENGTH)
  body!: string;

  /**
   * TASK-2537: REQUIRED — the `replyVersion` of the moderation row the operator answered
   * from ("no reply yet" has a version of its own). The save is an upsert, so without it
   * a colleague's answer — or correction — would be silently replaced; with it the later
   * save is refused (409 STALE_WRITE). See `review-reply-version.ts` for why this is a
   * fingerprint of the reply rather than a nullable timestamp.
   */
  @ApiProperty({
    description:
      'The `replyVersion` of the review as loaded (sha256; "no reply yet" has its own ' +
      'value). If the reply changed since, the save is refused with 409 STALE_WRITE.',
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    pattern: '^[a-f0-9]{64}$',
    type: String,
  })
  @IsNotEmpty()
  @IsString()
  @Matches(/^[a-f0-9]{64}$/)
  expectedReplyVersion!: string;
}
