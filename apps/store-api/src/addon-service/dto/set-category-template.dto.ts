import { IsArray, IsUUID } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IsExpectedVersion } from '../../common/concurrency';

/**
 * DTO for full-replacing a category's OWN add-on template (admin-only, TASK-174).
 *
 * An EMPTY array is meaningful, not a validation error: it clears the category's
 * own template, restoring pure inheritance from its nearest ancestor.
 */
export class SetCategoryTemplateDto {
  @ApiProperty({
    description:
      "The complete set of add-on services in this category's own template. Empty = clear the own template and fall back to inheritance.",
    example: ['550e8400-e29b-41d4-a716-446655440000'],
    type: [String],
  })
  @IsArray({ message: 'addonServiceIds must be an array' })
  @IsUUID('loose', { each: true, message: 'Each add-on service id must be a valid UUID' })
  addonServiceIds!: string[];

  /**
   * TASK-2537: REQUIRED — the `templateVersion` the page loaded. Of two tabs saving one
   * category's template, the later save is refused (409 STALE_WRITE) instead of
   * silently replacing the first one's set.
   */
  @IsExpectedVersion()
  expectedVersion!: string;
}
