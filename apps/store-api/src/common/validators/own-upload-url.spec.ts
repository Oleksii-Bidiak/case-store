import { IsOptional } from 'class-validator';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { IsOwnUploadUrl } from './own-upload-url.decorator';

/**
 * `@IsOwnUploadUrl()` — owner decision 2026-11-12 (TASK-2477): an admin-writable
 * image field accepts only a file uploaded to our own server, i.e. an absolute
 * `${PUBLIC_BASE_URL}/uploads/…` URL.
 */

class StrictDto {
  @IsOwnUploadUrl()
  image!: unknown;
}

class NullableDto {
  @IsOwnUploadUrl({ nullable: true })
  image!: unknown;
}

class OptionalDto {
  @IsOptional()
  @IsOwnUploadUrl()
  image?: unknown;
}

class MessageDto {
  @IsOwnUploadUrl({ message: 'logo must be an uploaded image' })
  image!: unknown;
}

async function errorsFor(cls: new () => object, image: unknown) {
  const instance = plainToInstance(cls, image === undefined ? {} : { image });
  return (await validate(instance)).filter((e) => e.property === 'image');
}

const BASE = 'https://api.shop.test';
const ORIGINAL = process.env.PUBLIC_BASE_URL;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.PUBLIC_BASE_URL;
  else process.env.PUBLIC_BASE_URL = ORIGINAL;
});

describe('IsOwnUploadUrl', () => {
  beforeEach(() => {
    process.env.PUBLIC_BASE_URL = BASE;
  });

  it.each([
    [`${BASE}/uploads/content/x.webp`, 'a content upload'],
    [`${BASE}/uploads/media/x.webp`, 'a media-library upload'],
  ])('accepts %s (%s)', async (url) => {
    expect(await errorsFor(StrictDto, url)).toHaveLength(0);
  });

  it('accepts uploads when PUBLIC_BASE_URL carries a trailing slash', async () => {
    process.env.PUBLIC_BASE_URL = `${BASE}/`;
    expect(await errorsFor(StrictDto, `${BASE}/uploads/content/x.webp`)).toHaveLength(0);
  });

  it.each<[unknown, string]>([
    ['https://cdn.example.com/uploads/x.webp', 'another host'],
    [`${BASE}/api/x.png`, 'our host, outside uploads'],
    [`${BASE}/uploadsX/a.png`, 'a path that only starts with the word uploads'],
    [`${BASE}/uploads`, 'the uploads root itself'],
    ['http://api.shop.test/uploads/x.png', 'a scheme mismatch'],
    [`${BASE}:8443/uploads/x.png`, 'a port mismatch'],
    [`${BASE}/uploads/../admin`, 'dot-dot traversal'],
    [`${BASE}/uploads/%2e%2e/x`, 'encoded traversal'],
    [`${BASE}/uploads/%2E%2E/x`, 'encoded traversal, upper case'],
    [`${BASE}/uploads%2fx.png`, 'an encoded slash after uploads'],
    ['https://x@api.shop.test/uploads/a.png', 'userinfo before our host'],
    ['https://user:pw@api.shop.test/uploads/a.png', 'user and password before our host'],
    ['https://api.shop.test@evil.test/uploads/a.png', 'our host as userinfo of another'],
    // `new URL` would normalise these into one of ours, but the raw string is
    // what gets stored — so they must be refused, not cleaned up.
    [` ${BASE}/uploads/x.png`, 'a leading space'],
    [`${BASE}/uploads/x.png `, 'a trailing space'],
    [`${BASE}/uploads/x\n.png`, 'an embedded newline'],
    [`${BASE}/uploads/x\t.png`, 'an embedded tab'],
    [`${BASE}\\uploads\\x.png`, 'backslashes for slashes'],
    ['api.shop.test/uploads/x.png', 'no scheme'],
    ['javascript:alert(1)', 'a javascript: URL'],
    ['/uploads/x.png', 'a relative path'],
    ['', 'an empty string'],
    ['not a url', 'garbage'],
    [42, 'a number'],
    [{ url: `${BASE}/uploads/x.png` }, 'an object'],
  ])('refuses %p (%s)', async (value) => {
    expect(await errorsFor(StrictDto, value)).toHaveLength(1);
  });

  it('falls back to http://localhost:3001 when PUBLIC_BASE_URL is unset', async () => {
    delete process.env.PUBLIC_BASE_URL;
    expect(await errorsFor(StrictDto, 'http://localhost:3001/uploads/x.png')).toHaveLength(0);
    expect(await errorsFor(StrictDto, `${BASE}/uploads/x.png`)).toHaveLength(1);
  });

  it('reads PUBLIC_BASE_URL at validation time, not at decoration time', async () => {
    process.env.PUBLIC_BASE_URL = 'https://other.shop.test';
    expect(await errorsFor(StrictDto, 'https://other.shop.test/uploads/x.png')).toHaveLength(0);
    expect(await errorsFor(StrictDto, `${BASE}/uploads/x.png`)).toHaveLength(1);
  });

  describe('null and undefined', () => {
    it('accepts null only with { nullable: true }', async () => {
      expect(await errorsFor(NullableDto, null)).toHaveLength(0);
      expect(await errorsFor(StrictDto, null)).toHaveLength(1);
    });

    it('nullable does not widen the rule for real values', async () => {
      expect(await errorsFor(NullableDto, 'https://cdn.example.com/uploads/x.webp')).toHaveLength(
        1,
      );
    });

    it('leaves undefined to IsOptional', async () => {
      expect(await errorsFor(OptionalDto, undefined)).toHaveLength(0);
      expect(await errorsFor(StrictDto, undefined)).toHaveLength(1);
    });
  });

  it('uses the caller-supplied message', async () => {
    const [error] = await errorsFor(MessageDto, 'https://cdn.example.com/x.png');
    expect(Object.values(error.constraints ?? {})).toEqual(['logo must be an uploaded image']);
  });
});
