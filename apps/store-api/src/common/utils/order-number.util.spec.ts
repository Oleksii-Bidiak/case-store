import { formatOrderNumber, legacyOrderNumber, orderLabel } from './order-number.util';

describe('formatOrderNumber', () => {
  it('prints the human number with a leading "#"', () => {
    expect(formatOrderNumber(10045)).toBe('#10045');
  });

  it('accepts the digits as a string — a stored payload holds them that way', () => {
    expect(formatOrderNumber('10045')).toBe('#10045');
  });
});

describe('legacyOrderNumber', () => {
  it('is "#" and the first eight characters of the id, upper-cased', () => {
    expect(legacyOrderNumber('550e8400-e29b-41d4-a716-446655440000')).toBe('#550E8400');
  });
});

describe('orderLabel', () => {
  const id = '550e8400-e29b-41d4-a716-446655440000';

  it('names the order by its human number when there is one', () => {
    expect(orderLabel(10045, id)).toBe('#10045');
  });

  it('falls back to the legacy form for a payload queued before the number existed', () => {
    expect(orderLabel(undefined, id)).toBe('#550E8400');
    expect(orderLabel(null, id)).toBe('#550E8400');
  });
});
