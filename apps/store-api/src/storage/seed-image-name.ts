/**
 * The file name the seed's image generator gives every picture it renders:
 * `seed-<16 hex>.webp`, content-derived (`prisma/seed/lib/images/seed-image.generator.ts`).
 *
 * An owner's upload can never carry it: `LocalDiskStorageService.save()` names every
 * uploaded file `${randomUUID()}.${ext}` — a 36-character hyphenated UUID. That is what
 * lets two readers tell a seeded image from a real one by name alone: the generator's own
 * prune pass, and the launch checklist (TASK-2528), which does not count the seeded
 * monogram as the shop's logo.
 *
 * The source is valid both as a JavaScript regex and as a Postgres ARE.
 */
export const SEED_IMAGE_FILE_NAME_SOURCE = 'seed-[0-9a-f]{16}\\.webp';

/** A URL (or path) whose last segment is a seed image file name. Postgres ARE and JS alike. */
export const SEED_IMAGE_URL_PATTERN = `(^|/)${SEED_IMAGE_FILE_NAME_SOURCE}$`;
