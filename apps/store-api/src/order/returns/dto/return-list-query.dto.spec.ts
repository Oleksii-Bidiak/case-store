import { plainToInstance } from 'class-transformer';
import { ReturnListQueryDto } from './return-list-query.dto';

// Mirrors the global ValidationPipe (transform + `enableImplicitConversion`).
const toDto = (query: Record<string, unknown>): ReturnListQueryDto =>
  plainToInstance(ReturnListQueryDto, query, { enableImplicitConversion: true });

/**
 * TASK-2051: the returns queue prints the order as «#10045», so that is what an
 * operator copies back into the search — the same normalisation the orders
 * list got in TASK-1976.
 */
describe('ReturnListQueryDto — search normalisation (TASK-2051)', () => {
  it('strips the leading "#" and the spaces around the term', () => {
    expect(toDto({ search: '  #10045  ' }).search).toBe('10045');
  });

  it('collapses a bare "#" and an all-whitespace term to no filter', () => {
    expect(toDto({ search: ' # ' }).search).toBeUndefined();
    expect(toDto({ search: '   ' }).search).toBeUndefined();
  });

  it('leaves an email as typed', () => {
    expect(toDto({ search: ' Olena@Example.com ' }).search).toBe('Olena@Example.com');
  });
});
