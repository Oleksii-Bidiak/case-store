import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsISO8601, IsNotEmpty, IsString, Matches } from 'class-validator';

/**
 * The version fields a guarded admin write echoes back (TASK-2537). Both are REQUIRED:
 * an optional version would let any client that forgets it overwrite silently, which is
 * exactly the bug this closes. A feature DTO picks one up with
 * `IntersectionType(UpdateXDto, ExpectedUpdatedAtDto)`.
 */

/** The row's `updatedAt` exactly as the client last read it. */
export function IsExpectedUpdatedAt(): PropertyDecorator {
  return applyDecorators(
    ApiProperty({
      description:
        'The `updatedAt` of the record as it was loaded. If the record changed since, ' +
        'the write is refused with 409 STALE_WRITE.',
      example: '2026-11-28T10:15:30.123Z',
      format: 'date-time',
      type: String,
    }),
    IsNotEmpty(),
    IsISO8601({ strict: true }),
  );
}

/** A sha256 hex fingerprint of a child list, as returned by its read (`version`). */
export function IsExpectedVersion(): PropertyDecorator {
  return applyDecorators(
    ApiProperty({
      description:
        'The `version` of the list as it was loaded. If the list changed since, ' +
        'the write is refused with 409 STALE_WRITE.',
      example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      pattern: '^[a-f0-9]{64}$',
      type: String,
    }),
    IsNotEmpty(),
    IsString(),
    Matches(/^[a-f0-9]{64}$/),
  );
}

export class ExpectedUpdatedAtDto {
  @IsExpectedUpdatedAt()
  expectedUpdatedAt!: string;
}

/**
 * The same version as a QUERY parameter, for a guarded write that has no body — a
 * `DELETE` (TASK-2673): `DELETE /admin/discounts/:id?expectedUpdatedAt=…`.
 */
export class ExpectedUpdatedAtQueryDto {
  @IsExpectedUpdatedAt()
  expectedUpdatedAt!: string;
}

export class ExpectedVersionDto {
  @IsExpectedVersion()
  expectedVersion!: string;
}
