import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SetCarouselItemsDto } from './set-carousel-items.dto';
import { UpdateCarouselDto } from './update-carousel.dto';

/**
 * TASK-2537: both saves of the carousel edit page carry the version their read handed
 * out, and both are REQUIRED — the form echoes the carousel's `updatedAt`
 * (`expectedUpdatedAt`), the item list echoes the list's `version` (`expectedVersion`).
 * A missing or malformed token is a 400 naming the field, before the service is reached.
 */
describe('carousel edit DTOs — the stale-write tokens are required (TASK-2537)', () => {
  const fields = async (dto: ClassConstructor<object>, payload: Record<string, unknown>) =>
    (await validate(plainToInstance(dto, payload))).map((e) => e.property);

  it('UpdateCarouselDto refuses a save without expectedUpdatedAt, or with a malformed one', async () => {
    expect(await fields(UpdateCarouselDto, { title: 'Хіти' })).toEqual(['expectedUpdatedAt']);
    expect(
      await fields(UpdateCarouselDto, { title: 'Хіти', expectedUpdatedAt: 'yesterday' }),
    ).toEqual(['expectedUpdatedAt']);
    expect(
      await fields(UpdateCarouselDto, {
        title: 'Хіти',
        expectedUpdatedAt: '2026-11-28T10:15:30.123Z',
      }),
    ).toEqual([]);
  });

  it('SetCarouselItemsDto refuses a save without expectedVersion, or with a malformed one', async () => {
    expect(await fields(SetCarouselItemsDto, { items: [] })).toEqual(['expectedVersion']);
    expect(await fields(SetCarouselItemsDto, { items: [], expectedVersion: 'v1' })).toEqual([
      'expectedVersion',
    ]);
    expect(
      await fields(SetCarouselItemsDto, { items: [], expectedVersion: 'a'.repeat(64) }),
    ).toEqual([]);
  });
});
