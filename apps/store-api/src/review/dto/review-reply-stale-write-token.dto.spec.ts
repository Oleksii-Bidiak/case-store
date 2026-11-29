import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateReviewReplyDto } from './create-review-reply.dto';

/**
 * TASK-2537: the shop's reply is an upsert, so the save carries the `replyVersion` of
 * the reply as the operator saw it — "no reply yet" included, which has a version of
 * its own. REQUIRED: without it a second operator's answer silently replaces the first.
 */
describe('CreateReviewReplyDto — the reply version is required (TASK-2537)', () => {
  const fields = async (payload: Record<string, unknown>) =>
    (await validate(plainToInstance(CreateReviewReplyDto, payload))).map((e) => e.property);

  it('refuses a reply without expectedReplyVersion, or with a malformed one', async () => {
    expect(await fields({ body: 'Дякуємо!' })).toEqual(['expectedReplyVersion']);
    expect(await fields({ body: 'Дякуємо!', expectedReplyVersion: 'none' })).toEqual([
      'expectedReplyVersion',
    ]);
  });

  it('accepts the replyVersion the moderation row handed out', async () => {
    expect(await fields({ body: 'Дякуємо!', expectedReplyVersion: 'a'.repeat(64) })).toEqual([]);
  });
});
