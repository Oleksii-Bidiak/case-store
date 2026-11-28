import { ConflictException } from '@nestjs/common';

/**
 * The stable code of a refused stale admin write (TASK-2537): the client read version N,
 * a colleague saved N+1 meanwhile, and saving the client's copy would silently erase that
 * change. Resource-agnostic on purpose — the admin panel keys ONE "reload and retry"
 * message off it for every form.
 *
 * `ORDER_STALE` (order.errors.ts) predates this and stays as it is.
 */
export const STALE_WRITE = 'STALE_WRITE';

/**
 * 409 STALE_WRITE. The body is `{ error, message }` because `HttpExceptionFilter` rebuilds
 * the envelope from those two properties alone — any other property never reaches the wire.
 */
export class StaleWriteException extends ConflictException {
  constructor(message = 'This record changed since it was loaded — reload and retry') {
    super({ error: STALE_WRITE, message });
  }
}
