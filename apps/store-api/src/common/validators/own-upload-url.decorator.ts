import { ValidateBy, ValidationOptions } from 'class-validator';

/**
 * Same default the upload service builds image URLs with when PUBLIC_BASE_URL
 * is unset (`uploads/image-upload.service.ts`).
 */
const DEFAULT_PUBLIC_BASE_URL = 'http://localhost:3001';

const UPLOADS_PREFIX = '/uploads/';

export const OWN_UPLOAD_URL_MESSAGE = (property: string): string =>
  `${property} must be an image uploaded to this store (${UPLOADS_PREFIX}…)`;

export interface IsOwnUploadUrlOptions {
  /** Accept an explicit `null` — the "clear this image" signal of the admin forms. */
  nullable?: boolean;
  message?: string;
}

/**
 * The origin uploads are served from, read at VALIDATION time: class-validator
 * has no DI, so ConfigService is out of reach — same precedent as
 * `common/sanitize/sanitize-rich-text.ts`. `undefined` when the env value is not
 * an http(s) URL, in which case nothing can match and every value is refused.
 */
function uploadsOrigin(): string | undefined {
  try {
    const url = new URL(process.env.PUBLIC_BASE_URL ?? DEFAULT_PUBLIC_BASE_URL);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `value` is an absolute URL of a file under our own `/uploads/`. */
export function isOwnUploadUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;

  // `new URL` normalises `..` (and its percent-encoded form) away, so
  // `/uploads/../admin` would come out as `/admin` — or, worse, a traversal that
  // lands back under `/uploads/` would pass. Judge the RAW input instead.
  if (value.includes('..') || /%2e/i.test(value)) return false;

  // `new URL` also trims surrounding whitespace, drops tabs and newlines and reads
  // `\` as `/` — the parsed URL would be ours while the RAW string is what gets
  // stored. Refuse anything it would have to clean up.
  if (value !== value.trim() || /[\u0000-\u001f\u007f\\]/.test(value)) return false;

  const origin = uploadsOrigin();
  if (!origin) return false;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false; // relative paths and bare hosts have no base to resolve against
  }

  // `origin` ignores userinfo, so `https://x@our-host/uploads/…` would otherwise pass.
  if (url.username || url.password) return false;

  return url.origin === origin && url.pathname.startsWith(UPLOADS_PREFIX);
}

/**
 * An admin-writable image field accepts only a file uploaded to THIS store's
 * server — owner decision 2026-11-12, TASK-2477.
 *
 * Uploads come back from `uploads/image-upload.service.ts` (and the media
 * library) as `${PUBLIC_BASE_URL}/uploads/<subdir>/<file>`, so the rule is:
 * absolute URL, same origin as `PUBLIC_BASE_URL` (scheme + host + port), path
 * under `/uploads/`, no traversal. A hot-linked external picture can vanish,
 * change or be swapped by its owner at any time, and nothing on our side would
 * notice; an upload is ours and is re-encoded on the way in.
 *
 * ── Combining ────────────────────────────────────────────────────────────────
 * - `undefined` ("leave it alone") is NOT handled here — put `@IsOptional()`
 *   above it. Note that `@IsOptional()` also skips `null`, so with it `null` is
 *   accepted regardless of `nullable`.
 * - `{ nullable: true }` accepts an explicit `null` (the admin forms' clear
 *   signal) for DTOs that use `ValidateIf` instead of `@IsOptional()`.
 * - Keep `@MaxLength(...)` alongside; this rule says nothing about length.
 */
export function IsOwnUploadUrl(
  options: IsOwnUploadUrlOptions = {},
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  const { nullable = false, message } = options;
  return ValidateBy(
    {
      name: 'isOwnUploadUrl',
      constraints: [nullable],
      validator: {
        validate: (value: unknown): boolean =>
          (nullable && value === null) || isOwnUploadUrl(value),
        defaultMessage: (args) => message ?? OWN_UPLOAD_URL_MESSAGE(args?.property ?? 'value'),
      },
    },
    validationOptions,
  );
}
