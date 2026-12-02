import { SEED_IMAGE_URL_PATTERN } from './seed-image-name';

/**
 * The launch checklist (TASK-2528) tells the seeded monogram from an owner's logo by
 * file name. The Postgres side of the same pattern is proven in
 * `dashboard.repository.int-spec.ts`.
 */
describe('SEED_IMAGE_URL_PATTERN (TASK-2528)', () => {
  const pattern = new RegExp(SEED_IMAGE_URL_PATTERN);

  it('matches the URL the seed writes for its monogram', () => {
    expect(pattern.test('http://localhost:3001/uploads/products/seed-0123456789abcdef.webp')).toBe(
      true,
    );
  });

  it.each([
    // What `LocalDiskStorageService.save()` names an upload.
    'https://shop.example/uploads/branding/3f2b8c1e-0d6a-4d7e-9b1a-2c4e6f8a0b1c.webp',
    'https://shop.example/uploads/media/3f2b8c1e-0d6a-4d7e-9b1a-2c4e6f8a0b1c.png',
    // Near misses: the name must be the whole last segment.
    'https://shop.example/uploads/my-seed-0123456789abcdef.webp',
    'https://shop.example/uploads/seed-0123456789abcdef.webp.png',
    'https://shop.example/uploads/seed-0123456789ABCDEF.webp',
  ])('does not match %s', (url) => {
    expect(pattern.test(url)).toBe(false);
  });
});
