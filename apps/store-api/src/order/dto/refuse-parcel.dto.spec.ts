import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { RefuseParcelDto } from './refuse-parcel.dto';

/** TASK-2050: the body of «Відмова / не забрав» on a shipped order. */
describe('RefuseParcelDto', () => {
  const valid = { reason: 'NOT_PICKED_UP', expectedUpdatedAt: '2026-12-04T10:00:00.000Z' };

  const propertiesRefused = (body: Record<string, unknown>) =>
    validateSync(plainToInstance(RefuseParcelDto, body)).map((error) => error.property);

  it.each(['REFUSED_AT_PICKUP', 'NOT_PICKED_UP'])('accepts reason %s without a note', (reason) => {
    expect(propertiesRefused({ ...valid, reason })).toEqual([]);
  });

  it('requires a reason', () => {
    expect(propertiesRefused({ expectedUpdatedAt: valid.expectedUpdatedAt })).toEqual(['reason']);
  });

  it('refuses an unknown reason', () => {
    expect(propertiesRefused({ ...valid, reason: 'LOST_BY_CARRIER' })).toEqual(['reason']);
  });

  it('requires expectedUpdatedAt, as an ISO date', () => {
    expect(propertiesRefused({ reason: valid.reason })).toEqual(['expectedUpdatedAt']);
    expect(propertiesRefused({ ...valid, expectedUpdatedAt: 'yesterday' })).toEqual([
      'expectedUpdatedAt',
    ]);
  });

  it('trims the note', () => {
    const dto = plainToInstance(RefuseParcelDto, { ...valid, note: '  не відповідає  ' });

    expect(validateSync(dto)).toEqual([]);
    expect(dto.note).toBe('не відповідає');
  });

  it('reads a blank note as no note', () => {
    const dto = plainToInstance(RefuseParcelDto, { ...valid, note: '   ' });

    expect(validateSync(dto)).toEqual([]);
    expect(dto.note).toBeUndefined();
  });

  it('accepts a 500-character note and refuses a longer one', () => {
    expect(propertiesRefused({ ...valid, note: 'x'.repeat(500) })).toEqual([]);
    expect(propertiesRefused({ ...valid, note: 'x'.repeat(501) })).toEqual(['note']);
  });

  it('refuses a note that is not a string', () => {
    expect(propertiesRefused({ ...valid, note: 42 })).toEqual(['note']);
  });
});
