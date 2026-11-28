import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateCategoryDto } from './create-category.dto';
import { UpdateCategoryDto } from './update-category.dto';

const LOADED_AT = '2026-11-28T10:15:30.123Z';

/**
 * TASK-1984 (forms Rule 5): the category DTOs refuse what the admin form refuses —
 * a blank name and an image link that is not an absolute http(s) URL.
 */
async function failed(
  dto: ClassConstructor<object>,
  payload: Record<string, unknown>,
): Promise<Record<string, string[]>> {
  const errors = await validate(plainToInstance(dto, payload));
  return Object.fromEntries(errors.map((e) => [e.property, Object.keys(e.constraints ?? {})]));
}

describe('Category DTOs — TASK-1984', () => {
  it.each([CreateCategoryDto, UpdateCategoryDto])('%p refuses a blank name', async (dto) => {
    expect((await failed(dto, { name: '' })).name).toContain('isNotEmpty');
    expect((await failed(dto, { name: '  ' })).name).toContain('isNotEmpty');
  });

  it.each([CreateCategoryDto, UpdateCategoryDto])(
    '%p takes an absolute http(s) image, localhost included',
    async (dto) => {
      for (const image of [
        'https://cdn.example.com/a.jpg',
        'http://localhost:3001/uploads/a.jpg',
      ]) {
        expect(await failed(dto, { name: 'Cases', image, expectedUpdatedAt: LOADED_AT })).toEqual(
          {},
        );
      }
    },
  );

  it.each([CreateCategoryDto, UpdateCategoryDto])(
    '%p refuses a bare host or another scheme',
    async (dto) => {
      for (const image of ['cdn.example.com/a.jpg', 'ftp://example.com/a.jpg']) {
        expect((await failed(dto, { name: 'Cases', image })).image).toContain('isUrl');
      }
    },
  );
});

/**
 * TASK-2537: the edit save carries the `updatedAt` its form loaded, and it is REQUIRED —
 * an optional token would let any client that forgets it overwrite silently. A missing
 * or malformed one is a 400 naming the field, before the service is reached.
 */
describe('UpdateCategoryDto — the stale-write token is required (TASK-2537)', () => {
  it('refuses a save without expectedUpdatedAt', async () => {
    expect(Object.keys(await failed(UpdateCategoryDto, { name: 'Cases' }))).toEqual([
      'expectedUpdatedAt',
    ]);
  });

  it('refuses a malformed expectedUpdatedAt', async () => {
    expect(
      Object.keys(
        await failed(UpdateCategoryDto, { name: 'Cases', expectedUpdatedAt: 'yesterday' }),
      ),
    ).toEqual(['expectedUpdatedAt']);
  });

  it('accepts the updatedAt the read handed out', async () => {
    expect(
      await failed(UpdateCategoryDto, { name: 'Cases', expectedUpdatedAt: LOADED_AT }),
    ).toEqual({});
  });
});
