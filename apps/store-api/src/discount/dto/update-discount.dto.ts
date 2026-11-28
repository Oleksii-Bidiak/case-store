import { IntersectionType, PartialType } from '@nestjs/swagger';
import { ExpectedUpdatedAtDto } from '../../common/concurrency';
import { CreateDiscountDto } from './create-discount.dto';

/**
 * DTO for updating a discount (admin only). All fields optional — only the
 * provided ones are changed. `code` may be updated but stays normalized to
 * uppercase via the inherited transform.
 *
 * `expectedUpdatedAt` is REQUIRED (TASK-2537): of two admin tabs saving one code,
 * the later save is refused with 409 STALE_WRITE instead of silently undoing the
 * first one.
 */
export class UpdateDiscountDto extends IntersectionType(
  PartialType(CreateDiscountDto),
  ExpectedUpdatedAtDto,
) {}
