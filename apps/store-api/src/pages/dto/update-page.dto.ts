import { IsString, IsOptional, IsInt, IsEnum, MaxLength, Min, Matches } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { PageKind } from '@prisma/client';
import { MAX_RICH_TEXT_CONTENT_LENGTH } from '../../common/sanitize';
import { IsKeywordsField, IsOgImageField } from '../../common/validators';
import { PublishFieldsDto } from '../../publishing';
import { HUB_SLUGS } from '../hub-routes';
import { IsExpectedUpdatedAt } from '../../common/concurrency';

/**
 * DTO for updating a static page (admin-only).
 * All fields are optional — only provided fields are written. Publish control
 * (`status` + `scheduledAt`) is inherited from the shared {@link PublishFieldsDto};
 * `isActive` is derived server-side from `status`.
 */
export class UpdatePageDto extends PublishFieldsDto {
  @ApiProperty({ description: 'Page title', example: 'Privacy Policy', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Title must be at most 255 characters' })
  title?: string;

  @ApiProperty({
    description: 'Page body as HTML (Tiptap output)',
    example: '<h2>Section</h2><p>Content…</p>',
    required: false,
    maxLength: MAX_RICH_TEXT_CONTENT_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_RICH_TEXT_CONTENT_LENGTH, {
    message: `Content must be at most ${MAX_RICH_TEXT_CONTENT_LENGTH} characters`,
  })
  content?: string;

  @ApiProperty({ description: 'URL-friendly slug', example: 'privacy-policy', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Slug must be at most 255 characters' })
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message:
      'Slug must be lowercase, contain only letters, numbers, and hyphens, and not start or end with a hyphen',
  })
  slug?: string;

  @ApiProperty({
    description:
      'What this row is — LEGAL: a document at /legal/<slug>; INFO: a help page at ' +
      `/info/<slug>; HUB: meta tags for an existing hub route (slug must be one of: ${HUB_SLUGS.join(', ')})`,
    enum: PageKind,
    example: PageKind.INFO,
    required: false,
  })
  @IsOptional()
  @IsEnum(PageKind, {
    message: `kind must be one of: ${Object.values(PageKind).join(', ')}`,
  })
  kind?: PageKind;

  @ApiProperty({
    description: 'Short summary',
    example: 'How we handle your data.',
    required: false,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Excerpt must be at most 500 characters' })
  excerpt?: string;

  @ApiProperty({
    description: 'SEO meta title',
    example: 'Privacy Policy — Mobile Store',
    required: false,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Meta title must be at most 255 characters' })
  metaTitle?: string;

  @ApiProperty({
    description: 'SEO meta description',
    example: 'Read our privacy policy.',
    required: false,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Meta description must be at most 500 characters' })
  metaDescription?: string;

  @IsKeywordsField()
  keywords?: string[];

  @IsOgImageField()
  ogImage?: string | null;

  @ApiProperty({
    description: 'Sort order for display (lower values appear first)',
    example: 10,
    required: false,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Sort order must be an integer' })
  @Min(0, { message: 'Sort order must be at least 0' })
  sortOrder?: number;

  /**
   * TASK-2537: REQUIRED, unlike every field above — the `updatedAt` the page form loaded.
   * Of two tabs saving one record, the later save is refused (409 STALE_WRITE) instead
   * of silently undoing the first.
   */
  @IsExpectedUpdatedAt()
  expectedUpdatedAt!: string;
}
