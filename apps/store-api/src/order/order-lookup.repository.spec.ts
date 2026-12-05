import { OrderLookupRepository, orderNumberIdRange } from './order-lookup.repository';

/**
 * TASK-625: the public lookup must be able to walk the primary-key index.
 * `id: { startsWith }` compiles to `id LIKE 'prefix%'`, which a btree under the
 * database's default (non-C) collation cannot use — a seq scan of `orders` on
 * every public request. A `[prefix, successor)` range can.
 */
describe('orderNumberIdRange', () => {
  it('bounds an 8-hex prefix by its successor', () => {
    expect(orderNumberIdRange('abcdef01')).toEqual({ gte: 'abcdef01', lt: 'abcdef02' });
  });

  it('steps 9 → a inside the hex alphabet (":" would sort as punctuation)', () => {
    expect(orderNumberIdRange('abcdef09')).toEqual({ gte: 'abcdef09', lt: 'abcdef0a' });
  });

  it('carries past f', () => {
    expect(orderNumberIdRange('abcdef0f')).toEqual({ gte: 'abcdef0f', lt: 'abcdef10' });
    expect(orderNumberIdRange('0fffffff')).toEqual({ gte: '0fffffff', lt: '10000000' });
  });

  it('leaves the top prefix open-ended (no successor exists)', () => {
    expect(orderNumberIdRange('ffffffff')).toEqual({ gte: 'ffffffff' });
  });
});

describe('OrderLookupRepository.findByNumberAndPhone', () => {
  it('queries the id as a range, not a LIKE', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repository = new OrderLookupRepository({ order: { findMany } } as never);

    await repository.findByNumberAndPhone({ idPrefix: 'abcdef01' }, '380501234567');

    const { where } = findMany.mock.calls[0][0];
    expect(where.id).toEqual({ gte: 'abcdef01', lt: 'abcdef02' });
    expect(where).not.toHaveProperty('number');
    expect(where.OR).toEqual([{ guestPhone: '380501234567' }, { user: { phone: '380501234567' } }]);
    expect(where.deletedAt).toBeNull();
  });

  // TASK-2051: the human number, and the 8-digit input that could be either.
  it('matches the human number by equality, with the same phone condition', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repository = new OrderLookupRepository({ order: { findMany } } as never);

    await repository.findByNumberAndPhone({ number: 10045 }, '380501234567');

    const { where } = findMany.mock.calls[0][0];
    expect(where).toEqual({
      deletedAt: null,
      number: 10045,
      OR: [{ guestPhone: '380501234567' }, { user: { phone: '380501234567' } }],
    });
  });

  it('matches either reading of an 8-digit input — and still requires the phone', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repository = new OrderLookupRepository({ order: { findMany } } as never);

    await repository.findByNumberAndPhone(
      { number: 12345678, idPrefix: '12345678' },
      '380501234567',
    );

    const { where } = findMany.mock.calls[0][0];
    expect(where).toEqual({
      deletedAt: null,
      AND: [{ OR: [{ number: 12345678 }, { id: { gte: '12345678', lt: '12345679' } }] }],
      OR: [{ guestPhone: '380501234567' }, { user: { phone: '380501234567' } }],
    });
  });

  it('selects the human number for the projection', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repository = new OrderLookupRepository({ order: { findMany } } as never);

    await repository.findByNumberAndPhone({ number: 10045 }, '380501234567');

    expect(findMany.mock.calls[0][0].select.number).toBe(true);
  });

  it('selects the delivery method and the snapshot, but no guest contact columns (TASK-1030)', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repository = new OrderLookupRepository({ order: { findMany } } as never);

    await repository.findByNumberAndPhone({ idPrefix: 'abcdef01' }, '380501234567');

    const { select } = findMany.mock.calls[0][0];
    expect(select.deliveryMethod).toBe(true);
    expect(select.shippingAddress).toBe(true);
    for (const forbidden of ['guestEmail', 'guestPhone', 'guestName', 'notes', 'internalNotes']) {
      expect(select).not.toHaveProperty(forbidden);
    }
  });
});
