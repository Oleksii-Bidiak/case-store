import { IsString, IsOptional, IsBoolean, IsNotEmpty, MaxLength, Matches } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { trimString } from '../../common/utils';
import { IsOwnUploadUrl } from '../../common/validators';
import { IsExpectedUpdatedAt } from '../../common/concurrency';

/**
 * DTO for updating an existing brand (admin-only).
 *
 * All fields are optional — only provided fields will be updated.
 */
export class UpdateBrandDto {
  @ApiProperty({
    description: 'Brand name',
    example: 'Spigen',
    required: false,
  })
  @IsOptional()
  // TASK-1984: absent = unchanged, but a sent name is trimmed and must not be blank.
  @Transform(trimString)
  @IsString()
  @IsNotEmpty({ message: 'Brand name must not be empty' })
  @MaxLength(255, { message: 'Brand name must be at most 255 characters' })
  name?: string;

  @ApiProperty({
    description: 'URL-friendly slug',
    example: 'spigen',
    required: false,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Slug must be at most 255 characters' })
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message:
      'Slug must be lowercase, contain only letters, numbers, and hyphens, and not start or end with a hyphen',
  })
  slug?: string;

  @ApiProperty({
    description: 'URL of the brand logo — an image uploaded to this store (TASK-2477)',
    example: 'http://localhost:3001/uploads/content/spigen-logo.webp',
    required: false,
    nullable: true,
  })
  @IsOptional()
  @IsOwnUploadUrl({ message: 'Logo must be an image uploaded to this store' })
  logo?: string;

  @ApiProperty({
    description: 'Whether the brand is active and visible in the store',
    example: true,
    required: false,
  })
  @IsOptional()
  @IsBoolean({ message: 'isActive must be true or false' })
  isActive?: boolean;

  /**
   * TASK-2537: REQUIRED, unlike every field above — the `updatedAt` the brand form loaded.
   * Of two tabs saving one record, the later save is refused (409 STALE_WRITE) instead
   * of silently undoing the first.
   */
  @IsExpectedUpdatedAt()
  expectedUpdatedAt!: string;
}
