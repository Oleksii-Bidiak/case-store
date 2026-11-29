import { IntersectionType } from '@nestjs/swagger';
import { plainToInstance } from 'class-transformer';
import { IsString, validate } from 'class-validator';
import { ExpectedUpdatedAtDto, ExpectedVersionDto } from './expected-version.dto';

/**
 * The shared version fields of a guarded admin write (TASK-2537). Exercised through
 * `IntersectionType`, because that is how a feature DTO picks them up — the
 * class-validator metadata has to survive the mapped type, or the field is silently
 * unvalidated.
 */

class PatchDto {
  @IsString()
  name!: string;
}

class GuardedPatchDto extends IntersectionType(PatchDto, ExpectedUpdatedAtDto) {}
class GuardedListDto extends IntersectionType(PatchDto, ExpectedVersionDto) {}

async function failedProperties(
  cls: new () => object,
  body: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, body));
  return errors.map((error) => error.property);
}

const SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

describe('ExpectedUpdatedAtDto via IntersectionType', () => {
  it('accepts a full ISO-8601 timestamp', async () => {
    expect(
      await failedProperties(GuardedPatchDto, {
        name: 'x',
        expectedUpdatedAt: '2026-11-28T10:15:30.123Z',
      }),
    ).toEqual([]);
  });

  it('is REQUIRED: a missing value fails', async () => {
    expect(await failedProperties(GuardedPatchDto, { name: 'x' })).toEqual(['expectedUpdatedAt']);
  });

  it.each([[''], ['yesterday'], ['2026-02-30T00:00:00Z'], [1732790130123]])(
    'rejects %p',
    async (value) => {
      expect(
        await failedProperties(GuardedPatchDto, { name: 'x', expectedUpdatedAt: value }),
      ).toEqual(['expectedUpdatedAt']);
    },
  );
});

describe('ExpectedVersionDto via IntersectionType', () => {
  it('accepts a lowercase sha256 hex fingerprint', async () => {
    expect(await failedProperties(GuardedListDto, { name: 'x', expectedVersion: SHA })).toEqual([]);
  });

  it('is REQUIRED: a missing value fails', async () => {
    expect(await failedProperties(GuardedListDto, { name: 'x' })).toEqual(['expectedVersion']);
  });

  it.each([[''], [SHA.toUpperCase()], [SHA.slice(1)], [`${SHA}0`], [42]])(
    'rejects %p',
    async (value) => {
      expect(await failedProperties(GuardedListDto, { name: 'x', expectedVersion: value })).toEqual(
        ['expectedVersion'],
      );
    },
  );
});
