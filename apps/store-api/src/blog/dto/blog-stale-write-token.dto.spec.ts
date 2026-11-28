import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateBlogCategoryDto } from './update-blog-category.dto';
import { UpdateBlogPostDto } from './update-blog-post.dto';

/**
 * TASK-2537: a blog edit save carries the `updatedAt` its form loaded, and it is REQUIRED
 * — an optional token would let any client that forgets it overwrite silently. A missing
 * or malformed one is a 400 naming the field, before the service is reached.
 */
describe('blog edit DTOs — the stale-write token is required (TASK-2537)', () => {
  const LOADED_AT = '2026-11-28T10:15:30.123Z';
  const fields = async (dto: ClassConstructor<object>, payload: Record<string, unknown>) =>
    (await validate(plainToInstance(dto, payload))).map((e) => e.property);

  const cases: [string, ClassConstructor<object>, Record<string, unknown>][] = [
    ['UpdateBlogPostDto', UpdateBlogPostDto, { title: 'Як обрати чохол' }],
    ['UpdateBlogCategoryDto', UpdateBlogCategoryDto, { name: 'Поради' }],
  ];

  it.each(cases)(
    '%s refuses a save without expectedUpdatedAt, or with a malformed one',
    async (_n, dto, payload) => {
      expect(await fields(dto, payload)).toEqual(['expectedUpdatedAt']);
      expect(await fields(dto, { ...payload, expectedUpdatedAt: 'yesterday' })).toEqual([
        'expectedUpdatedAt',
      ]);
    },
  );

  it.each(cases)('%s accepts the updatedAt the read handed out', async (_n, dto, payload) => {
    expect(await fields(dto, { ...payload, expectedUpdatedAt: LOADED_AT })).toEqual([]);
  });
});
