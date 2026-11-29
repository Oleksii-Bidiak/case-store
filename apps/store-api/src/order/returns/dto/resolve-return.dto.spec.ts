import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ResolveReturnDto } from './resolve-return.dto';

/** The DTO as the global ValidationPipe sees it: transformed, then validated. */
const parse = (body: Record<string, unknown>) => {
  const dto = plainToInstance(ResolveReturnDto, body);
  return { dto, errors: validateSync(dto) };
};

/** The version the operator's screen was loaded with (TASK-2537). */
const expectedUpdatedAt = '2026-11-28T10:00:00.000Z';

describe('ResolveReturnDto', () => {
  it('accepts a status move', () => {
    expect(parse({ status: 'RECEIVED', restock: true, expectedUpdatedAt }).errors).toEqual([]);
  });

  // The notes-only PATCH: approving and refusing moved to POST /decision, and
  // notes on a REQUESTED or REJECTED return have no status to travel with.
  it('accepts notes without a status', () => {
    expect(parse({ operatorNotes: 'Дзвонив клієнт', expectedUpdatedAt }).errors).toEqual([]);
  });

  it('turns blank notes into null, so "   " clears them', () => {
    expect(parse({ operatorNotes: '   ' }).dto.operatorNotes).toBeNull();
  });

  it('refuses either step without the loaded version (TASK-2537)', () => {
    expect(parse({ status: 'RECEIVED' }).errors.map((e) => e.property)).toEqual([
      'expectedUpdatedAt',
    ]);
    expect(parse({ operatorNotes: 'x' }).errors.map((e) => e.property)).toEqual([
      'expectedUpdatedAt',
    ]);
  });

  it('still rejects a status outside the enum', () => {
    expect(parse({ status: 'CLOSED' }).errors).not.toEqual([]);
  });

  // R2 A3 (TASK-2046): money on a return is a ledger payout now
  // (POST /admin/orders/:orderId/money/out) — the old amount field is gone and
  // the global pipe's forbidNonWhitelisted refuses it.
  it('no longer accepts refundedAmount', () => {
    const dto = plainToInstance(ResolveReturnDto, { status: 'RECEIVED', refundedAmount: '499.00' });
    expect(validateSync(dto, { whitelist: true, forbidNonWhitelisted: true })).not.toEqual([]);
  });
});
