import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

/** Trim leading/trailing whitespace from string inputs (leave non-strings as-is). */
const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * The category a delete creates on the spot to receive the deleted subtree's
 * products (TASK-652, decision B-2 of plan 178 — the admin dialog's mini-form).
 *
 * Only a name and a parent: the slug is generated from the name exactly as a
 * normal create does, and everything else (description, SEO, image) can be filled
 * in afterwards through the regular edit form. Creating the target additionally
 * requires `categories:write` — checked in the service, because it depends on the
 * body rather than on the route.
 */
export class DeleteCategoryMoveToNewDto {
  @ApiProperty({
    description: 'Name of the category to create and move the products into',
    example: 'Інші аксесуари',
    maxLength: 255,
  })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Category name must not be empty' })
  @MaxLength(255, { message: 'Category name must be at most 255 characters' })
  name!: string;

  @ApiProperty({
    description:
      'Parent of the new category (null or absent = a root category). Must be a live ' +
      'category outside the subtree being deleted.',
    example: '550e8400-e29b-41d4-a716-446655440000',
    type: String,
    nullable: true,
    required: false,
  })
  @IsOptional()
  @IsUUID('loose', { message: 'Parent ID must be a valid UUID' })
  parentId?: string | null;
}

/**
 * Body of `DELETE /api/admin/categories/:id` (TASK-652).
 *
 * Deleting a category tombstones its WHOLE subtree and first moves every product
 * filed anywhere in it — active, inactive and soft-deleted alike — into ONE target
 * category outside that subtree. Products are never deleted or deactivated with
 * their category (decision B-2 of plan 178).
 *
 * AT MOST ONE of `moveToId` / `moveToNew` may be sent. Sending NEITHER (an empty or
 * absent body — TASK-655) deletes a truly empty category: no live subcategory, no
 * product of any state (soft-deleted ones included) and no carousel; anything else is
 * refused. Both rules are checked by `CategoryService` / `CategoryRepository` (400
 * `CATEGORY_MOVE_TARGET_REQUIRED`) rather than here, so the response carries the stable
 * error code the admin panel keys its announcement off.
 *
 * `allowHiddenTarget` (TASK-1837) is the operator's explicit consent to move the
 * products into a HIDDEN existing target — hidden itself (`isActive = false`) or under a
 * hidden ancestor (`ancestorsActive = false`, TASK-2624). A product is public only while
 * its category and every ancestor are active, so such a move takes them off the storefront.
 * Without it the repository refuses a hidden target with 409
 * `CATEGORY_MOVE_TARGET_HIDDEN`, decided under the tree lock, so a target hidden after
 * the dialog loaded never silently hides the products.
 *
 * `expectedBranchVersion` (TASK-2551, REQUIRED) is the `deletionImpact.branchVersion` of
 * the preview the dialog showed. The repository re-fingerprints the branch under its locks
 * and refuses with 409 `CATEGORY_TREE_STALE` if a subcategory, a product or a carousel
 * pointing into it (TASK-2612) arrived or left since — the operator confirmed numbers
 * and names that are no longer true.
 */
export class DeleteCategoryDto {
  @ApiProperty({
    description:
      'The deletionImpact.branchVersion of the GET /api/admin/categories/:id read the ' +
      'dialog showed. If the branch (its live subcategories, non-deleted products or the ' +
      'carousels pointing into it) ' +
      'changed since, the delete is refused with 409 CATEGORY_TREE_STALE and nothing changes',
    example: '9f2c4e1ab07d5c3e8f6a2b1d0c9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e',
  })
  @IsString({ message: 'expectedBranchVersion must be a string' })
  @IsNotEmpty({ message: 'expectedBranchVersion must not be empty' })
  @MaxLength(128, { message: 'expectedBranchVersion must be at most 128 characters' })
  expectedBranchVersion!: string;

  @ApiProperty({
    description:
      'Move the products into this EXISTING live category. Must be outside the subtree ' +
      'being deleted. Mutually exclusive with `moveToNew`; omit both only for a truly ' +
      'empty category (no subcategory, no product — deleted ones included — no carousel).',
    example: '550e8400-e29b-41d4-a716-446655440000',
    required: false,
  })
  @IsOptional()
  @IsUUID('loose', { message: 'moveToId must be a valid UUID' })
  moveToId?: string;

  @ApiProperty({
    description:
      'Create a new category and move the products into it (requires `categories:write` ' +
      'in addition to the delete permission). Mutually exclusive with `moveToId`; omit ' +
      'both only for a truly empty category.',
    type: () => DeleteCategoryMoveToNewDto,
    required: false,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => DeleteCategoryMoveToNewDto)
  moveToNew?: DeleteCategoryMoveToNewDto;

  @ApiProperty({
    description:
      'Consent to move the products into a HIDDEN `moveToId` target — inactive itself or ' +
      'under an inactive ancestor; they then disappear from the storefront until that ' +
      'category (or the hidden ancestor) is shown again. Without ' +
      'it a hidden target is refused with 409 `CATEGORY_MOVE_TARGET_HIDDEN` and nothing ' +
      'changes. Ignored for `moveToNew` (the new category is always created active).',
    example: true,
    required: false,
    type: Boolean,
  })
  @IsOptional()
  // The RAW value, not the implicitly converted one: with `enableImplicitConversion` a
  // string "false" would become `true` — and this flag is consent, so only a real
  // boolean counts.
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key])
  @IsBoolean({ message: 'allowHiddenTarget must be true or false' })
  allowHiddenTarget?: boolean;
}
