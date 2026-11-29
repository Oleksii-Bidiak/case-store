import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MediaMetadataDto, UpdateMediaMetadataDto } from './media-metadata.dto';

/**
 * TASK-2537: `PATCH /admin/media/:id` carries the `updatedAt` the panel holds, and it is
 * REQUIRED — an optional token would let any client that forgets it overwrite silently.
 * The UPLOAD body shares the metadata fields but has no record to be stale against, so
 * it stays token-free.
 */
describe('media metadata DTOs — the stale-write token (TASK-2537)', () => {
  const fields = async (dto: typeof MediaMetadataDto, payload: Record<string, unknown>) =>
    (await validate(plainToInstance(dto, payload))).map((e) => e.property);

  it('the PATCH body refuses an edit without expectedUpdatedAt, or with a malformed one', async () => {
    expect(await fields(UpdateMediaMetadataDto, { alt: 'Фото' })).toEqual(['expectedUpdatedAt']);
    expect(
      await fields(UpdateMediaMetadataDto, { alt: 'Фото', expectedUpdatedAt: 'yesterday' }),
    ).toEqual(['expectedUpdatedAt']);
    expect(
      await fields(UpdateMediaMetadataDto, {
        alt: 'Фото',
        expectedUpdatedAt: '2026-11-28T10:15:30.123Z',
      }),
    ).toEqual([]);
  });

  it('the upload body still needs no token', async () => {
    expect(await fields(MediaMetadataDto, { alt: 'Фото' })).toEqual([]);
  });
});
