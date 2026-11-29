import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SetDeviceCompatDto } from './set-device-compat.dto';
import { UpdateProductSpecsDto } from './update-product-specs.dto';
import { UpdateProductDto } from './update-product.dto';

const VERSION = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/**
 * TASK-2537: every product save of the admin edit page carries the token of what it
 * loaded, and the token is REQUIRED — an optional one would let any client that
 * forgets it overwrite silently, which is the bug this closes. A missing token is a
 * 400 naming the field, before the service is reached.
 */
describe('product save DTOs — the stale-write token is required (TASK-2537)', () => {
  const fieldErrors = async (
    dto: ClassConstructor<object>,
    payload: Record<string, unknown>,
    field: string,
  ) => (await validate(plainToInstance(dto, payload))).filter((e) => e.property === field);

  it.each<[string, ClassConstructor<object>, Record<string, unknown>, string]>([
    ['UpdateProductDto', UpdateProductDto, { name: 'Case' }, 'expectedUpdatedAt'],
    ['UpdateProductSpecsDto', UpdateProductSpecsDto, { specs: [] }, 'expectedVersion'],
    ['SetDeviceCompatDto', SetDeviceCompatDto, { deviceModelIds: [] }, 'expectedVersion'],
  ])('%s refuses a save without %s', async (_name, dto, payload, field) => {
    expect(await fieldErrors(dto, payload, field)).toHaveLength(1);
  });

  it.each<[string, ClassConstructor<object>, Record<string, unknown>]>([
    ['UpdateProductDto', UpdateProductDto, { name: 'Case', expectedUpdatedAt: 'yesterday' }],
    ['UpdateProductSpecsDto', UpdateProductSpecsDto, { specs: [], expectedVersion: 'v1' }],
    ['SetDeviceCompatDto', SetDeviceCompatDto, { deviceModelIds: [], expectedVersion: 'ABC' }],
  ])('%s refuses a malformed token', async (_name, dto, payload) => {
    expect(await validate(plainToInstance(dto, payload))).toHaveLength(1);
  });

  it.each<[string, ClassConstructor<object>, Record<string, unknown>]>([
    [
      'UpdateProductDto',
      UpdateProductDto,
      { name: 'Case', expectedUpdatedAt: '2026-11-28T10:15:30.123Z' },
    ],
    ['UpdateProductSpecsDto', UpdateProductSpecsDto, { specs: [], expectedVersion: VERSION }],
    ['SetDeviceCompatDto', SetDeviceCompatDto, { deviceModelIds: [], expectedVersion: VERSION }],
  ])('%s accepts the token the read handed out', async (_name, dto, payload) => {
    expect(await validate(plainToInstance(dto, payload))).toHaveLength(0);
  });
});
