import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateProductGroupDto } from './create-product-group.dto';
import { UpdateProductGroupDto } from './update-product-group.dto';

/** TASK-1984 (forms Rule 5d): a group name of spaces is blank on both ends. */
describe('Product group DTOs — a blank name (TASK-1984)', () => {
  it.each<ClassConstructor<object>>([CreateProductGroupDto, UpdateProductGroupDto])(
    '%p refuses a whitespace name',
    async (dto) => {
      const errors = await validate(plainToInstance(dto, { name: '   ' }));
      const nameError = errors.find((e) => e.property === 'name');
      expect(Object.keys(nameError?.constraints ?? {})).toContain('minLength');
    },
  );
});

/** TASK-2537: a group save carries the `updatedAt` its form loaded — required. */
describe('UpdateProductGroupDto — the stale-write token (TASK-2537)', () => {
  it('refuses a save without expectedUpdatedAt', async () => {
    const errors = await validate(plainToInstance(UpdateProductGroupDto, { name: 'Glass' }));

    expect(errors.map((e) => e.property)).toEqual(['expectedUpdatedAt']);
  });

  it('accepts the updatedAt the read handed out', async () => {
    const dto = plainToInstance(UpdateProductGroupDto, {
      name: 'Glass',
      expectedUpdatedAt: '2026-11-28T10:15:30.123Z',
    });

    expect(await validate(dto)).toHaveLength(0);
  });
});
