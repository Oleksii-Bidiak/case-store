import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateBrandDto } from './create-brand.dto';
import { UpdateBrandDto } from './update-brand.dto';

/**
 * TASK-1984 (forms Rule 5): the brand DTOs refuse what the admin form refuses —
 * a blank name. TASK-2477: the logo is an image uploaded to this store, nothing
 * else (PUBLIC_BASE_URL is pinned unset, so the fallback origin applies).
 */
async function failed(
  dto: ClassConstructor<object>,
  payload: Record<string, unknown>,
): Promise<Record<string, string[]>> {
  const errors = await validate(plainToInstance(dto, payload));
  return Object.fromEntries(errors.map((e) => [e.property, Object.keys(e.constraints ?? {})]));
}

const ORIGINAL_BASE = process.env.PUBLIC_BASE_URL;
beforeAll(() => {
  delete process.env.PUBLIC_BASE_URL;
});
afterAll(() => {
  if (ORIGINAL_BASE !== undefined) process.env.PUBLIC_BASE_URL = ORIGINAL_BASE;
});

describe('Brand DTOs — TASK-1984', () => {
  it.each([CreateBrandDto, UpdateBrandDto])(
    '%p refuses a blank or whitespace name',
    async (dto) => {
      expect((await failed(dto, { name: '' })).name).toContain('isNotEmpty');
      expect((await failed(dto, { name: '   ' })).name).toContain('isNotEmpty');
    },
  );

  it('trims the name it accepts', () => {
    expect(plainToInstance(CreateBrandDto, { name: '  Spigen ' }).name).toBe('Spigen');
  });

  it.each([CreateBrandDto, UpdateBrandDto])(
    '%p takes a logo uploaded to this store (TASK-2477)',
    async (dto) => {
      for (const logo of [
        'http://localhost:3001/uploads/content/spigen.webp',
        'http://localhost:3001/uploads/media/spigen.webp',
      ]) {
        expect(
          await failed(dto, {
            name: 'Spigen',
            logo,
            expectedUpdatedAt: '2026-11-28T10:15:30.123Z',
          }),
        ).toEqual({});
      }
    },
  );

  it.each([CreateBrandDto, UpdateBrandDto])(
    '%p refuses an external image, a bare host, another scheme or a script',
    async (dto) => {
      for (const logo of [
        'https://cdn.example.com/spigen.svg',
        'http://localhost:3001/api/a.png',
        'cdn.example.com/spigen.svg',
        'ftp://example.com/a.png',
        'javascript:alert(1)',
      ]) {
        expect((await failed(dto, { name: 'Spigen', logo })).logo).toContain('isOwnUploadUrl');
      }
    },
  );
});

/**
 * TASK-2537: the edit save carries the `updatedAt` its form loaded, and it is REQUIRED —
 * an optional token would let any client that forgets it overwrite silently. A missing or
 * malformed one is a 400 naming the field, before the service is reached.
 */
describe('UpdateBrandDto — the stale-write token is required (TASK-2537)', () => {
  const LOADED_AT = '2026-11-28T10:15:30.123Z';
  const fields = async (dto: ClassConstructor<object>, payload: Record<string, unknown>) =>
    (await validate(plainToInstance(dto, payload))).map((e) => e.property);

  it.each<[string, ClassConstructor<object>, Record<string, unknown>]>([
    ['UpdateBrandDto', UpdateBrandDto, { name: 'Spigen' }],
  ])(
    '%s refuses a save without expectedUpdatedAt, or with a malformed one',
    async (_n, dto, payload) => {
      expect(await fields(dto, payload)).toEqual(['expectedUpdatedAt']);
      expect(await fields(dto, { ...payload, expectedUpdatedAt: 'yesterday' })).toEqual([
        'expectedUpdatedAt',
      ]);
    },
  );

  it.each<[string, ClassConstructor<object>, Record<string, unknown>]>([
    ['UpdateBrandDto', UpdateBrandDto, { name: 'Spigen' }],
  ])('%s accepts the updatedAt the read handed out', async (_n, dto, payload) => {
    expect(await fields(dto, { ...payload, expectedUpdatedAt: LOADED_AT })).toEqual([]);
  });
});
