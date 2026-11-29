import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateAttributeDefinitionDto } from './create-attribute-definition.dto';
import { UpdateAttributeDefinitionDto } from './update-attribute-definition.dto';
import { SPEC_OPTION_SEPARATOR_MESSAGE, hasSpecValueSeparator } from './spec-option-separators';

/**
 * TASK-514: a facet option containing a `?specs=` separator is refused where it
 * is written. «Силікон, м'який» would otherwise be split by both parsers into
 * two values no product carries, and the facet would silently find nothing.
 */
const optionErrors = async (dto: ClassConstructor<object>, options: unknown) => {
  const errors = await validate(
    plainToInstance(dto, { key: 'material', label: 'Матеріал', type: 'SELECT', options }),
  );
  return errors.filter((error) => error.property === 'options');
};

describe('facet option separators (TASK-514)', () => {
  describe('hasSpecValueSeparator', () => {
    it.each([
      ['a comma', "Силікон, м'який", true],
      ['a semicolon', 'TPU;PC', true],
      ['a plain value', 'Силікон', false],
      ['a colon — only the first one splits key from values', 'USB-C: 20 Вт', false],
      ['a dash and parentheses', 'Силікон — мʼякий (soft touch)', false],
    ])('%s → %s', (_label, value, expected) => {
      expect(hasSpecValueSeparator(value)).toBe(expected);
    });
  });

  describe.each([
    ['CreateAttributeDefinitionDto', CreateAttributeDefinitionDto],
    ['UpdateAttributeDefinitionDto', UpdateAttributeDefinitionDto],
  ] as const)('%s.options', (_name, dto) => {
    it('accepts options without separators', async () => {
      expect(await optionErrors(dto, ['Силікон', 'Шкіра', 'USB-C: 20 Вт'])).toHaveLength(0);
    });

    it.each([
      ['a comma', ['Силікон', "Силікон, м'який"]],
      ['a semicolon', ['TPU;PC']],
    ])('refuses an option with %s, in Ukrainian', async (_label, options) => {
      const errors = await optionErrors(dto, options);

      expect(errors).toHaveLength(1);
      expect(Object.values(errors[0].constraints ?? {})).toContain(SPEC_OPTION_SEPARATOR_MESSAGE);
    });

    it('leaves a non-string member to the @IsString message', async () => {
      const errors = await optionErrors(dto, ['Силікон', 5]);

      expect(errors).toHaveLength(1);
      expect(errors[0].constraints).toHaveProperty('isString');
      expect(errors[0].constraints).not.toHaveProperty('noSpecValueSeparators');
    });

    it('does not require options at all', async () => {
      expect(await optionErrors(dto, undefined)).toHaveLength(0);
    });
  });
});

/**
 * TASK-2537: the edit save carries the `updatedAt` its form loaded, and it is REQUIRED —
 * an optional token would let any client that forgets it overwrite silently. A missing or
 * malformed one is a 400 naming the field, before the service is reached.
 */
describe('UpdateAttributeDefinitionDto — the stale-write token is required (TASK-2537)', () => {
  const LOADED_AT = '2026-11-28T10:15:30.123Z';
  const fields = async (dto: ClassConstructor<object>, payload: Record<string, unknown>) =>
    (await validate(plainToInstance(dto, payload))).map((e) => e.property);

  it.each<[string, ClassConstructor<object>, Record<string, unknown>]>([
    ['UpdateAttributeDefinitionDto', UpdateAttributeDefinitionDto, { label: 'Матеріал' }],
  ])(
    '%s refuses a save without expectedUpdatedAt, or with a malformed one',
    async (_n, dto, payload) => {
      expect(await fields(dto, payload)).toEqual(['expectedUpdatedAt']);
      expect(await fields(dto, { ...payload, expectedUpdatedAt: 'yesterday' })).toEqual([
        'expectedUpdatedAt',
      ]);
    },
  );

  it.each<[string, ClassConstructor<object>, Record<string, unknown>]>([
    ['UpdateAttributeDefinitionDto', UpdateAttributeDefinitionDto, { label: 'Матеріал' }],
  ])('%s accepts the updatedAt the read handed out', async (_n, dto, payload) => {
    expect(await fields(dto, { ...payload, expectedUpdatedAt: LOADED_AT })).toEqual([]);
  });
});
