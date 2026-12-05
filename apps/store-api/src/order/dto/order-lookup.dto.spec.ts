import { normalizeOrderNumber, parseOrderNumber } from './order-lookup.dto';

describe('parseOrderNumber (TASK-2051)', () => {
  it('reads 5–9 digits as the human number', () => {
    expect(parseOrderNumber('10045')).toEqual({ number: 10045 });
    expect(parseOrderNumber('999999999')).toEqual({ number: 999999999 });
  });

  it('reads the number the way a buyer types it, once normalised', () => {
    expect(parseOrderNumber(normalizeOrderNumber('#10045'))).toEqual({ number: 10045 });
    expect(parseOrderNumber(normalizeOrderNumber('№ 10 045 '))).toEqual({ number: 10045 });
  });

  it('reads exactly 8 hex characters as the legacy id prefix', () => {
    expect(parseOrderNumber('0871a795')).toEqual({ idPrefix: '0871a795' });
    expect(parseOrderNumber(normalizeOrderNumber('#0871A795'))).toEqual({ idPrefix: '0871a795' });
  });

  it('reads 8 decimal digits as both — the two shapes cannot be told apart', () => {
    expect(parseOrderNumber('12345678')).toEqual({ number: 12345678, idPrefix: '12345678' });
  });

  it('never reads a leading zero as a number: one order must not get several spellings', () => {
    // `010045` would otherwise be a second key for order 10045 in the per-number throttle.
    expect(parseOrderNumber('010045')).toBeNull();
    expect(parseOrderNumber('00010045')).toEqual({ idPrefix: '00010045' });
  });

  it.each([
    '',
    '1234',
    '1234567890',
    '12345678901234567890',
    '94f',
    'zzzzzzzz',
    '0871a79',
    '0871a7955',
  ])('refuses %p', (value) => {
    expect(parseOrderNumber(value)).toBeNull();
  });
});
