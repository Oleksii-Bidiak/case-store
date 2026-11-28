import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateAddonServiceDto } from './create-addon-service.dto';
import { SetCategoryTemplateDto } from './set-category-template.dto';
import { UpdateAddonServiceDto } from './update-addon-service.dto';

/** TASK-1984 (forms Rule 5d): an add-on service name is required on both ends. */
describe('Add-on service DTOs — a blank name (TASK-1984)', () => {
  it.each([CreateAddonServiceDto, UpdateAddonServiceDto])(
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
