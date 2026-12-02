import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean } from 'class-validator';

/**
 * Swagger-decorated classes for the launch checklist «Запуск магазину» (TASK-2528):
 * `GET /api/admin/dashboard/launch` and `PUT /api/admin/dashboard/launch/hidden`.
 * Booleans only — the card says «done / not yet», never how many. Every field carries an
 * explicit `@ApiProperty({ type })` so Orval emits typed models.
 */
export class LaunchChecklistStepsDto {
  @ApiProperty({
    type: Boolean,
    description:
      'Email, phone and working hours filled in Settings → Contacts, and neither the email ' +
      'nor the phone is the seed dummy',
    example: true,
  })
  contacts!: boolean;

  @ApiProperty({
    type: Boolean,
    description: 'A store name and a logo of the owner’s own (not the seeded monogram)',
    example: false,
  })
  storeIdentity!: boolean;

  @ApiProperty({
    type: Boolean,
    description:
      'The `offer` and `privacy-policy` legal pages are published, and no published legal ' +
      'page holds an unfilled `[placeholder]`',
    example: false,
  })
  legalPages!: boolean;

  @ApiProperty({
    type: Boolean,
    description:
      'At least one delivery method a customer can use, and pickup is not offered without ' +
      'an active pickup point',
    example: true,
  })
  delivery!: boolean;

  @ApiProperty({
    type: Boolean,
    description: 'At least one category visible on the storefront',
    example: true,
  })
  category!: boolean;

  @ApiProperty({
    type: Boolean,
    description: 'At least one public product with a price, stock and a photo',
    example: false,
  })
  product!: boolean;

  @ApiProperty({ type: Boolean, description: 'At least one order, any status', example: false })
  firstOrder!: boolean;

  @ApiProperty({
    type: Boolean,
    description: 'At least one active staff account besides the owner',
    example: false,
  })
  secondStaff!: boolean;
}

export class LaunchChecklistDto {
  @ApiProperty({
    type: Boolean,
    description: 'The owner hid the checklist card on the dashboard',
    example: false,
  })
  hidden!: boolean;

  @ApiProperty({ type: LaunchChecklistStepsDto })
  steps!: LaunchChecklistStepsDto;
}

export class LaunchChecklistResponse {
  @ApiProperty({ type: LaunchChecklistDto })
  data!: LaunchChecklistDto;
}

/** Body of `PUT /api/admin/dashboard/launch/hidden`. */
export class SetLaunchChecklistHiddenDto {
  @ApiProperty({
    type: Boolean,
    description: 'true hides the checklist card, false shows it again',
    example: true,
  })
  // The raw value, not the global pipe's implicit conversion — which reads "yes" or 1
  // as true and would hide the card on a malformed request instead of refusing it.
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key])
  @IsBoolean()
  hidden!: boolean;
}
