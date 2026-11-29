import { IsArray, IsUUID, ArrayUnique } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IsExpectedVersion } from '../../common/concurrency';

/**
 * Body for replacing a product's (or a whole group's) device-compatibility set
 * (TASK-190). An empty array clears all compat. Duplicate ids are rejected;
 * unknown ids are rejected by the service (400) before any write.
 */
export class SetDeviceCompatDto {
  @ApiProperty({
    description: 'Device model ids this product/group is compatible with (replace-all semantics)',
    example: ['550e8400-e29b-41d4-a716-446655440000'],
    type: [String],
  })
  @IsArray()
  @ArrayUnique({ message: 'deviceModelIds must not contain duplicates' })
  @IsUUID('loose', { each: true, message: 'Each device model id must be a valid UUID' })
  deviceModelIds!: string[];

  /**
   * TASK-2537: the token the page loaded — the product's `deviceCompatVersion` for
   * `PUT /products/:id/device-compat`, its `groupDeviceCompatVersion` for
   * `PUT /products/group/:groupId/device-compat`. A set changed since is refused
   * with 409 STALE_WRITE instead of being silently overwritten.
   */
  @IsExpectedVersion()
  expectedVersion!: string;
}
