import { ConflictException, HttpStatus } from '@nestjs/common';
import { STALE_WRITE, StaleWriteException } from './concurrency.errors';

/**
 * The one 409 every guarded admin write throws on a lost update (TASK-2537). The global
 * `HttpExceptionFilter` rebuilds the envelope from `resp.error` and `resp.message` only,
 * so those two properties ARE the wire contract.
 */
describe('StaleWriteException', () => {
  it('is a ConflictException with status 409', () => {
    const exception = new StaleWriteException();

    expect(exception).toBeInstanceOf(ConflictException);
    expect(exception.getStatus()).toBe(HttpStatus.CONFLICT);
  });

  it('carries the STALE_WRITE code in `error` and a short English message', () => {
    expect(STALE_WRITE).toBe('STALE_WRITE');
    expect(new StaleWriteException().getResponse()).toEqual({
      error: STALE_WRITE,
      message: expect.stringMatching(/reload/i),
    });
  });

  it('accepts a caller-specific message without losing the code', () => {
    expect(new StaleWriteException('The specs changed').getResponse()).toEqual({
      error: STALE_WRITE,
      message: 'The specs changed',
    });
  });
});
