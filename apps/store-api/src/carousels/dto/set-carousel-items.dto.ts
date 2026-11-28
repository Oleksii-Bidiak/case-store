import { ArrayMaxSize, IsArray, IsInt, IsUUID, Min, ValidateNested } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsExpectedVersion } from '../../common/concurrency';

/**
 * One hand-picked product entry in a MANUAL carousel item write.
 */
export class SetCarouselItemDto {
  @ApiProperty({
    description: 'Product UUID',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsUUID('loose', { message: 'productId must be a valid UUID' })
  productId!: string;

  @ApiProperty({ description: 'Display order within the carousel (lower = first)', example: 0 })
  @Type(() => Number)
  @IsInt({ message: 'Sort order must be an integer' })
  @Min(0, { message: 'Sort order must be at least 0' })
  sortOrder!: number;
}

/**
 * Full-replace payload for a carousel's hand-picked item set. The 100-item cap
 * is a generous defensive bound (DB sanity), not a product-facing limit.
 */
export class SetCarouselItemsDto {
  @ApiProperty({
    description: 'Complete replacement item set (empty array clears the carousel)',
    type: [SetCarouselItemDto],
  })
  @IsArray()
  @ArrayMaxSize(100, { message: 'A carousel can hold at most 100 hand-picked items' })
  @ValidateNested({ each: true })
  @Type(() => SetCarouselItemDto)
  items!: SetCarouselItemDto[];

  /**
   * TASK-2537: REQUIRED — the `version` of the item list the page loaded (`meta.version`
   * of `GET /admin/carousels/:id/items`). Of two tabs replacing one carousel's items, the
   * later save is refused (409 STALE_WRITE) instead of silently undoing the first. It is
   * a separate token from the carousel's `updatedAt`: neither save moves the other's.
   */
  @IsExpectedVersion()
  expectedVersion!: string;
}
