import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateDeviceBrandDto } from './create-device-brand.dto';
import { UpdateDeviceBrandDto } from './update-device-brand.dto';
import { CreateDeviceModelDto } from './create-device-model.dto';
import { UpdateDeviceModelDto } from './update-device-model.dto';

/** TASK-1984 (forms Rule 5d): device brand / model names are required on both ends. */
describe('Device DTOs — a blank name (TASK-1984)', () => {
  const deviceBrandId = '550e8400-e29b-41d4-a716-446655440000';

  it.each<ClassConstructor<object>>([
    CreateDeviceBrandDto,
    UpdateDeviceBrandDto,
    CreateDeviceModelDto,
    UpdateDeviceModelDto,
  ])('%p refuses a whitespace name', async (dto) => {
    const errors = await validate(plainToInstance(dto, { deviceBrandId, name: '   ' }));
    const nameError = errors.find((e) => e.property === 'name');
    expect(Object.keys(nameError?.constraints ?? {})).toContain('isNotEmpty');
  });

  it('accepts a real model name', async () => {
    const errors = await validate(
      plainToInstance(CreateDeviceModelDto, { deviceBrandId, name: 'iPhone 15' }),
    );
    expect(errors).toEqual([]);
  });
});

/**
 * TASK-2537: the edit save carries the `updatedAt` its form loaded, and it is REQUIRED —
 * an optional token would let any client that forgets it overwrite silently. A missing or
 * malformed one is a 400 naming the field, before the service is reached.
 */
describe('Device update DTOs — the stale-write token is required (TASK-2537)', () => {
  const LOADED_AT = '2026-11-28T10:15:30.123Z';
  const fields = async (dto: ClassConstructor<object>, payload: Record<string, unknown>) =>
    (await validate(plainToInstance(dto, payload))).map((e) => e.property);

  it.each<[string, ClassConstructor<object>, Record<string, unknown>]>([
    ['UpdateDeviceBrandDto', UpdateDeviceBrandDto, { name: 'Apple' }],
    ['UpdateDeviceModelDto', UpdateDeviceModelDto, { name: 'iPhone 15' }],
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
    ['UpdateDeviceBrandDto', UpdateDeviceBrandDto, { name: 'Apple' }],
    ['UpdateDeviceModelDto', UpdateDeviceModelDto, { name: 'iPhone 15' }],
  ])('%s accepts the updatedAt the read handed out', async (_n, dto, payload) => {
    expect(await fields(dto, { ...payload, expectedUpdatedAt: LOADED_AT })).toEqual([]);
  });
});
