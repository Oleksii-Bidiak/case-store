import { IsString, IsOptional, MaxLength, Matches } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IsExpectedUpdatedAt } from '../../common/concurrency';

/**
 * DTO for updating a blog category (admin-only). All fields optional — only
 * provided fields are written.
 */
export class UpdateBlogCategoryDto {
  @ApiProperty({ description: 'Category display name', example: 'Гайди', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(120, { message: 'Name must be at most 120 characters' })
  name?: string;

  @ApiProperty({ description: 'URL-friendly slug', example: 'guides', required: false })
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Slug must be at most 255 characters' })
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message:
      'Slug must be lowercase, contain only letters, numbers, and hyphens, and not start or end with a hyphen',
  })
  slug?: string;

  // TASK-295: no `sortOrder` — a new row is appended by the repository (max + 1) and the
  // order is edited only through the reorder endpoint, never through this form.

  /**
   * TASK-2537: REQUIRED, unlike every field above — the `updatedAt` the category row loaded.
   * Of two tabs saving one record, the later save is refused (409 STALE_WRITE) instead
   * of silently undoing the first.
   */
  @IsExpectedUpdatedAt()
  expectedUpdatedAt!: string;
}
