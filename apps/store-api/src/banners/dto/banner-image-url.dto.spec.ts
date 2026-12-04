import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BannerPlacement } from '@prisma/client';
import { CreateBannerDto } from './create-banner.dto';
import { UpdateBannerDto } from './update-banner.dto';

/**
 * TASK-2477: a banner image is a file uploaded to this store, nothing else.
 * PUBLIC_BASE_URL is pinned unset, so the fallback origin applies.
 */
const OWN = 'http://localhost:3001/uploads/content/summer.webp';

async function imageErrors(dto: ClassConstructor<object>, imageUrl: unknown): Promise<string[]> {
  const payload = { placement: BannerPlacement.HERO_SLIDE, title: 'Summer', imageUrl };
  const errors = await validate(plainToInstance(dto, payload));
  return Object.keys(errors.find((e) => e.property === 'imageUrl')?.constraints ?? {});
}

const ORIGINAL_BASE = process.env.PUBLIC_BASE_URL;
beforeAll(() => {
  delete process.env.PUBLIC_BASE_URL;
});
afterAll(() => {
  if (ORIGINAL_BASE !== undefined) process.env.PUBLIC_BASE_URL = ORIGINAL_BASE;
});

describe.each<ClassConstructor<object>>([CreateBannerDto, UpdateBannerDto])(
  '%p imageUrl — TASK-2477',
  (dto) => {
    it('accepts our own upload, also when padded (the DTO trims it)', async () => {
      expect(await imageErrors(dto, OWN)).toEqual([]);
      expect(await imageErrors(dto, `  ${OWN} `)).toEqual([]);
      expect(plainToInstance(dto, { imageUrl: `  ${OWN} ` })).toMatchObject({ imageUrl: OWN });
    });

    it('clears with null', async () => {
      expect(await imageErrors(dto, null)).toEqual([]);
    });

    it.each([
      'https://cdn.example.com/summer.webp',
      'https://cdn.example.com/uploads/summer.webp',
      'http://localhost:3001/api/summer.webp',
      '/uploads/content/summer.webp',
      '',
    ])('refuses %p', async (imageUrl) => {
      expect(await imageErrors(dto, imageUrl)).toContain('isOwnUploadUrl');
    });
  },
);
