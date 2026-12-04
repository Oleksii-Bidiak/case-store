import { IsString, IsOptional, IsEnum, IsDateString, MaxLength, Validate } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { BannerPlacement } from '@prisma/client';
import { PublishFieldsDto } from '../../publishing';
import { IsOwnUploadUrl } from '../../common/validators';
import { PublicationWindowConstraint } from './publication-window.constraint';
import { IsExpectedUpdatedAt } from '../../common/concurrency';

/** Trim leading/trailing whitespace from string inputs (leave non-strings as-is). */
const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * DTO for updating a homepage banner (admin-only). All fields optional — only
 * provided fields are written. Publish control (`status` + `scheduledAt`) comes
 * from the shared {@link PublishFieldsDto}, extended here with the banner-only
 * window end (`scheduledUntil`, TASK-429).
 */
export class UpdateBannerDto extends PublishFieldsDto {
  @ApiProperty({
    description: 'Homepage placement slot',
    enum: BannerPlacement,
    example: BannerPlacement.HERO_SLIDE,
    required: false,
  })
  @IsOptional()
  @IsEnum(BannerPlacement, {
    message: `placement must be one of: ${Object.values(BannerPlacement).join(', ')}`,
  })
  placement?: BannerPlacement;

  @ApiProperty({ description: 'Banner headline', example: 'Літній розпродаж', required: false })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255, { message: 'Title must be at most 255 characters' })
  title?: string;

  @ApiProperty({
    description: 'Supporting text under the headline',
    example: 'Знижки до -50% на аксесуари',
    required: false,
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500, { message: 'Subtitle must be at most 500 characters' })
  subtitle?: string;

  @ApiProperty({
    description: 'Banner image URL — an image uploaded to this store (TASK-2477)',
    example: 'http://localhost:3001/uploads/content/summer.webp',
    required: false,
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  // TASK-2477: only our own uploads. The admin form OMITS a blank image (it never
  // sends `""`), so an empty string is refused rather than stored; `null` still
  // clears it (`@IsOptional()` lets it through to the repository).
  @IsOwnUploadUrl({ message: 'Image URL must be an image uploaded to this store' })
  @MaxLength(2048, { message: 'Image URL must be at most 2048 characters' })
  imageUrl?: string;

  @ApiProperty({ description: 'Base64 blur placeholder for next/image', required: false })
  @IsOptional()
  @IsString()
  imageBlurDataUrl?: string;

  @ApiProperty({ description: 'Call-to-action label', example: 'Купити зараз', required: false })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100, { message: 'CTA label must be at most 100 characters' })
  ctaLabel?: string;

  @ApiProperty({ description: 'Call-to-action link (href)', example: '/products', required: false })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2048, { message: 'CTA href must be at most 2048 characters' })
  ctaHref?: string;

  @ApiProperty({
    description: 'Optional accent / variant key interpreted by the storefront UI',
    example: 'accent',
    required: false,
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(50, { message: 'Theme must be at most 50 characters' })
  theme?: string;

  @ApiProperty({
    description:
      'ISO-8601 instant to auto-UNPUBLISH at — the end of the publication window ' +
      '(TASK-429). Written together with `status`: a PUT that carries no `status` ' +
      'leaves an existing window untouched. Omit (with a `status`) to clear it. ' +
      'Must be later than scheduledAt when both are given.',
    example: '2026-09-01T00:00:00.000Z',
    required: false,
    type: String,
    format: 'date-time',
  })
  @IsOptional()
  @IsDateString({}, { message: 'scheduledUntil must be an ISO-8601 date-time string' })
  @Validate(PublicationWindowConstraint)
  scheduledUntil?: string;

  // TASK-295: no `sortOrder` — a new row is appended by the repository (max + 1) and the
  // order is edited only through the reorder endpoint, never through this form.

  /**
   * TASK-2537: REQUIRED, unlike every field above — the `updatedAt` the banner form loaded.
   * Of two tabs saving one record, the later save is refused (409 STALE_WRITE) instead
   * of silently undoing the first.
   */
  @IsExpectedUpdatedAt()
  expectedUpdatedAt!: string;
}
