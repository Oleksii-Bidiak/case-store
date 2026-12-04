import {
  IsString,
  IsOptional,
  IsBoolean,
  IsInt,
  IsUUID,
  MaxLength,
  Min,
  Matches,
  ValidateIf,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { MAX_RICH_TEXT_CONTENT_LENGTH } from '../../common/sanitize';
import { IsKeywordsField, IsOgImageField, IsOwnUploadUrl } from '../../common/validators';
import { PublishFieldsDto } from '../../publishing';
import { IsExpectedUpdatedAt } from '../../common/concurrency';

/**
 * DTO for updating a blog post (admin-only). All fields optional — only provided
 * fields are written. Publish control (`status` + `scheduledAt`) is inherited
 * from the shared {@link PublishFieldsDto}.
 */
export class UpdateBlogPostDto extends PublishFieldsDto {
  @ApiProperty({ description: 'Post title', example: 'iPhone 16 проти iPhone 15', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Title must be at most 255 characters' })
  title?: string;

  @ApiProperty({
    description: 'Post body as HTML (Tiptap output)',
    example: '<h2>Дизайн</h2><p>Текст…</p>',
    required: false,
    maxLength: MAX_RICH_TEXT_CONTENT_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_RICH_TEXT_CONTENT_LENGTH, {
    message: `Content must be at most ${MAX_RICH_TEXT_CONTENT_LENGTH} characters`,
  })
  content?: string;

  @ApiProperty({
    description: 'Short summary shown on cards and used as meta description',
    example: 'Розібрали камери, продуктивність та автономність.',
    required: false,
  })
  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Excerpt must be at most 500 characters' })
  excerpt?: string;

  @ApiProperty({
    description: 'Category id',
    example: '550e8400-e29b-41d4-a716-446655440000',
    required: false,
  })
  @IsOptional()
  @IsUUID('loose', { message: 'categoryId must be a valid UUID' })
  categoryId?: string;

  @ApiProperty({ description: 'Author display name', example: 'Олег Пилипенко', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(120, { message: 'Author name must be at most 120 characters' })
  authorName?: string;

  @ApiProperty({ description: 'URL-friendly slug', example: 'iphone16-vs-15', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Slug must be at most 255 characters' })
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message:
      'Slug must be lowercase, contain only letters, numbers, and hyphens, and not start or end with a hyphen',
  })
  slug?: string;

  @ApiProperty({
    description: 'Cover image URL — an image uploaded to this store (TASK-2477)',
    example: 'http://localhost:3001/uploads/content/iphone16.webp',
    required: false,
  })
  @IsOptional()
  @IsOwnUploadUrl({ message: 'coverImageUrl must be an image uploaded to this store' })
  @MaxLength(2048, { message: 'Cover image URL must be at most 2048 characters' })
  coverImageUrl?: string;

  @ApiProperty({
    description: 'Blurred placeholder data URI for the cover (LQIP)',
    example: 'data:image/png;base64,iVBORw0KG…',
    required: false,
  })
  @IsOptional()
  @IsString()
  @MaxLength(20000, { message: 'Cover blur data URI is too large' })
  coverBlurDataUrl?: string;

  @ApiProperty({
    description: 'Estimated reading time in minutes',
    example: 8,
    required: false,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Reading minutes must be an integer' })
  @Min(1, { message: 'Reading minutes must be at least 1' })
  readingMinutes?: number;

  @ApiProperty({
    description: 'Whether the post is the featured hero post',
    example: false,
    required: false,
  })
  @IsOptional()
  @IsBoolean({ message: 'featured must be a boolean' })
  featured?: boolean;

  @ApiProperty({
    description:
      'Whether the post appears in listings (TASK-436). `false` keeps it published and ' +
      'reachable at its own URL and in sitemap.xml, but out of the /blog grid, the search ' +
      'suggestions and the related-posts block.',
    example: true,
    required: false,
  })
  @IsOptional()
  @IsBoolean({ message: 'listed must be a boolean' })
  listed?: boolean;

  @ApiProperty({
    description: 'SEO meta title override (falls back to the post title when empty)',
    example: 'iPhone 16 чи iPhone 15: що брати у 2026 році',
    required: false,
    nullable: true,
    type: String,
  })
  @IsOptional()
  // Explicit `null` clears the override — see the create DTO's note.
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(255, { message: 'Meta title must be at most 255 characters' })
  metaTitle?: string | null;

  @ApiProperty({
    description: 'SEO meta description override (falls back to the excerpt when empty)',
    example: 'Порівняли камери, автономність і ціну — кому апгрейд вартий грошей.',
    required: false,
    nullable: true,
    type: String,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(500, { message: 'Meta description must be at most 500 characters' })
  metaDescription?: string | null;

  @IsKeywordsField()
  keywords?: string[];

  @IsOgImageField()
  ogImage?: string | null;

  /**
   * TASK-2537: REQUIRED, unlike every field above — the `updatedAt` the post form loaded.
   * Of two tabs saving one record, the later save is refused (409 STALE_WRITE) instead
   * of silently undoing the first.
   */
  @IsExpectedUpdatedAt()
  expectedUpdatedAt!: string;
}
