import { IntersectionType, PartialType } from '@nestjs/swagger';
import { ExpectedUpdatedAtDto } from '../../common/concurrency';
import { CreateAttributeDefinitionDto } from './create-attribute-definition.dto';

/**
 * DTO for updating a structured-spec template (admin-only). Every field is
 * optional; `categoryId` is never editable (a definition stays on its category).
 *
 * TASK-2537: `expectedUpdatedAt` is REQUIRED — the `updatedAt` the editor row loaded. Of
 * two tabs saving one template, the later save is refused (409 STALE_WRITE). A product
 * spec save that widens a SELECT's `options` moves it too, on purpose: `options` is a
 * field of this form, and a stale save would drop the value a product now holds.
 */
export class UpdateAttributeDefinitionDto extends IntersectionType(
  PartialType(CreateAttributeDefinitionDto),
  ExpectedUpdatedAtDto,
) {}
