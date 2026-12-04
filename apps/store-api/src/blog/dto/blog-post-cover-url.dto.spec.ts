import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateBlogPostDto } from './create-blog-post.dto';
import { UpdateBlogPostDto } from './update-blog-post.dto';

/**
 * TASK-2477 (owner decision 2026-11-12) — the cover is an image uploaded to this
 * store: an absolute `${PUBLIC_BASE_URL}/uploads/…` URL, nothing else. Only the
 * `coverImageUrl` errors are read. PUBLIC_BASE_URL is unset here, so the
 * fallback origin `http://localhost:3001` applies.
 */
const coverErrors = async (
  dto: ClassConstructor<object>,
  coverImageUrl: string,
): Promise<string[]> => {
  const errors = await validate(plainToInstance(dto, { coverImageUrl }));
  return errors
    .filter((e) => e.property === 'coverImageUrl')
    .flatMap((e) => Object.keys(e.constraints ?? {}));
};

const ORIGINAL = process.env.PUBLIC_BASE_URL;
beforeAll(() => {
  delete process.env.PUBLIC_BASE_URL;
});
afterAll(() => {
  if (ORIGINAL !== undefined) process.env.PUBLIC_BASE_URL = ORIGINAL;
});

describe.each([
  ['CreateBlogPostDto', CreateBlogPostDto],
  ['UpdateBlogPostDto', UpdateBlogPostDto],
])('%s coverImageUrl (TASK-2477)', (_name, dto) => {
  it.each([
    'http://localhost:3001/uploads/content/a.webp',
    'http://localhost:3001/uploads/media/a.webp',
  ])('accepts %s', async (url) => {
    expect(await coverErrors(dto, url)).toEqual([]);
  });

  it.each([
    'https://cdn.example.com/blog/a.jpg',
    'http://localhost:3001/api/a.jpg',
    'cdn.example.com/blog/a.jpg',
    'ftp://cdn.example.com/a.jpg',
    'mailto:a@b.c',
  ])('refuses %s', async (url) => {
    expect(await coverErrors(dto, url)).toContain('isOwnUploadUrl');
  });
});
