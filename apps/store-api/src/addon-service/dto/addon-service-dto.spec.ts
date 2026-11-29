import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateAddonServiceDto } from './create-addon-service.dto';
import { SetCategoryTemplateDto } from './set-category-template.dto';
import { UpdateAddonServiceDto } from './update-addon-service.dto';

/** TASK-1984 (forms Rule 5d): an add-on service name is required on both ends. */
describe('Add-on service DTOs — a blank name (TASK-1984)', () => {
  it.each<ClassConstructor<object>>([CreateAddonServiceDto, UpdateAddonServiceDto])(
    '%p refuses a whitespace name',
    async (dto) => {
      const errors = await validate(plainToInstance(dto, { name: '  ', price: 0 }));
      const nameError = errors.find((e) => e.property === 'name');
      expect(Object.keys(nameError?.constraints ?? {})).toContain('isNotEmpty');
    },
  );

  it('accepts a free (0) service with a name', async () => {
    const errors = await validate(
      plainToInstance(CreateAddonServiceDto, { name: 'Скло', price: 0 }),
    );
    expect(errors).toEqual([]);
  });
});

/**
 * TASK-2537: the template save carries the `templateVersion` the category page loaded,
 * and it is REQUIRED — a missing or malformed one is a 400 naming the field.
 */
describe('SetCategoryTemplateDto — the stale-write token is required (TASK-2537)', () => {
  const VERSION = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const failedFields = async (payload: Record<string, unknown>) =>
    (await validate(plainToInstance(SetCategoryTemplateDto, payload))).map((e) => e.property);

  it('refuses a save without expectedVersion', async () => {
    expect(await failedFields({ addonServiceIds: [] })).toEqual(['expectedVersion']);
  });

  it('refuses a malformed expectedVersion', async () => {
    expect(await failedFields({ addonServiceIds: [], expectedVersion: 'v1' })).toEqual([
      'expectedVersion',
    ]);
  });

  it('accepts the version the read handed out', async () => {
    expect(await failedFields({ addonServiceIds: [], expectedVersion: VERSION })).toEqual([]);
  });
});

/**
 * TASK-2537: the edit save carries the `updatedAt` its form loaded, and it is REQUIRED —
 * an optional token would let any client that forgets it overwrite silently. A missing or
 * malformed one is a 400 naming the field, before the service is reached.
 */
describe('UpdateAddonServiceDto — the stale-write token is required (TASK-2537)', () => {
  const LOADED_AT = '2026-11-28T10:15:30.123Z';
  const fields = async (dto: ClassConstructor<object>, payload: Record<string, unknown>) =>
    (await validate(plainToInstance(dto, payload))).map((e) => e.property);

  it.each<[string, ClassConstructor<object>, Record<string, unknown>]>([
    ['UpdateAddonServiceDto', UpdateAddonServiceDto, { name: 'Скло' }],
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
    ['UpdateAddonServiceDto', UpdateAddonServiceDto, { name: 'Скло' }],
  ])('%s accepts the updatedAt the read handed out', async (_n, dto, payload) => {
    expect(await fields(dto, { ...payload, expectedUpdatedAt: LOADED_AT })).toEqual([]);
  });
});
