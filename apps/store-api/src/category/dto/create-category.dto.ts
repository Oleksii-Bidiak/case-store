import {
  IsString,
  IsOptional,
  IsBoolean,
  IsUUID,
  MaxLength,
  Matches,
  IsNotEmpty,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { trimString } from '../../common/utils';
import { IsKeywordsField, IsOgImageField, IsOwnUploadUrl } from '../../common/validators';
import { IsCategoryIconField, type CategoryIconKey } from '../category-icons';

/**
 * DTO for creating a new category.
 *
 * Admin-only endpoint. Slug is auto-generated from name if not provided.
 * ParentId references another Category to build a hierarchy.
 */
export class CreateCategoryDto {
  @ApiProperty({
    description: 'Category name',
    example: 'Phone Cases',
  })
  // TASK-1984 (forms Rule 5d): the admin form refuses a blank name, so the API
  // does too — trimmed first, so "   " is blank rather than a name.
  @Transform(trimString)
  @IsString()
  @IsNotEmpty({ message: 'Category name must not be empty' })
  @MaxLength(255, { message: 'Category name must be at most 255 characters' })
  name!: string;

  @ApiProperty({
    description: 'URL-friendly slug (auto-generated from name if not provided)',
    example: 'phone-cases',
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
    description: 'Category description',
    example: 'Protective cases for all smartphone models',
    required: false,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000, {
    message: 'Description must be at most 2000 characters',
  })
  description?: string;

  @ApiProperty({
    description: 'URL of the category image — an image uploaded to this store (TASK-2477)',
    example: 'http://localhost:3001/uploads/content/phone-cases.webp',
    required: false,
  })
  @IsOptional()
  @IsOwnUploadUrl({ message: 'Image must be an image uploaded to this store' })
  image?: string;

  @ApiProperty({
    description: 'Parent category ID for building hierarchy (null for root categories)',
    example: '550e8400-e29b-41d4-a716-446655440000',
    required: false,
  })
  @IsOptional()
  @IsUUID('loose', { message: 'Parent ID must be a valid UUID' })
  parentId?: string;

  // NOTE (TASK-291, plan 158 §3.10.1): `sortOrder` is deliberately NOT accepted here.
  // `PATCH /api/admin/categories/reorder` is the single writer of sibling order, and a
  // new category is appended to the end of its destination bucket by the repository.
  // Re-adding this field would let a stale or scripted call re-introduce a duplicate
  // slot into a bucket the batch endpoint just densified to a contiguous 0..n-1.

  @ApiProperty({
    description: 'Whether the category is active and visible in the store',
    example: true,
    required: false,
    default: true,
  })
  @IsOptional()
  @IsBoolean({ message: 'isActive must be true or false' })
  isActive?: boolean;

  @ApiProperty({
    description: 'SEO meta title override (falls back to name when empty)',
    example: 'Phone Cases — Premium Protection | Store',
    required: false,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255, { message: 'Meta title must be at most 255 characters' })
  metaTitle?: string;

  @ApiProperty({
    description: 'SEO meta description override',
    example: 'Shop premium protective phone cases for every model.',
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

  // TASK-1956: absent → no icon, `null` → no icon, unknown key → 400.
  @IsCategoryIconField()
  icon?: CategoryIconKey | null;
}
