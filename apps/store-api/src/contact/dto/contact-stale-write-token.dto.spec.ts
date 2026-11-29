import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateContactMessageDto } from './update-contact-message.dto';

/**
 * TASK-2537: an admin edit of a contact message (note and/or status) carries the
 * `updatedAt` the operator loaded, and it is REQUIRED — an optional token would let any
 * client that forgets it overwrite a colleague's note silently.
 */
describe('UpdateContactMessageDto — the stale-write token is required (TASK-2537)', () => {
  const fields = async (payload: Record<string, unknown>) =>
    (await validate(plainToInstance(UpdateContactMessageDto, payload))).map((e) => e.property);

  it('refuses an edit without expectedUpdatedAt, or with a malformed one', async () => {
    expect(await fields({ adminNote: 'Передзвонити' })).toEqual(['expectedUpdatedAt']);
    expect(await fields({ status: 'READ', expectedUpdatedAt: 'yesterday' })).toEqual([
      'expectedUpdatedAt',
    ]);
  });

  it('accepts the updatedAt the read handed out', async () => {
    expect(
      await fields({ adminNote: 'Передзвонити', expectedUpdatedAt: '2026-11-28T10:15:30.123Z' }),
    ).toEqual([]);
  });
});
