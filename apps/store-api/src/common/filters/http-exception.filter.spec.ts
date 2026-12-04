import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import * as Sentry from '@sentry/nestjs';
import { HttpExceptionFilter } from './http-exception.filter';
import { RetryAfterException } from './retry-after.exception';
import { ValidationFailedException } from './validation-failed.exception';
import { ProductNotReadyException, ProductStockChangedException } from '../../product';
import { OrderBalanceChangeUnconfirmedException, OrderLinesRefusedException } from '../../order';

// Sentry is stubbed so the spec asserts capture behaviour without any DSN/network.
jest.mock('@sentry/nestjs', () => ({
  captureException: jest.fn(),
}));

describe('HttpExceptionFilter', () => {
  let filter: HttpExceptionFilter;
  let logger: { setContext: jest.Mock; error: jest.Mock };
  let jsonMock: jest.Mock;
  let statusMock: jest.Mock;

  const captureException = Sentry.captureException as jest.Mock;

  function createHost(url = '/api/test', method = 'GET'): ArgumentsHost {
    const response = { status: statusMock, json: jsonMock };
    const request = { url, method };
    return {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => request,
      }),
    } as unknown as ArgumentsHost;
  }

  beforeEach(() => {
    jsonMock = jest.fn();
    statusMock = jest.fn().mockReturnValue({ json: jsonMock });
    logger = { setContext: jest.fn(), error: jest.fn() };
    filter = new HttpExceptionFilter(logger as unknown as PinoLogger);
    captureException.mockClear();
  });

  it('returns the standard error envelope for an HttpException', () => {
    filter.catch(new BadRequestException('bad input'), createHost('/api/x', 'POST'));

    expect(statusMock).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    const body = jsonMock.mock.calls[0][0];
    expect(body).toMatchObject({
      statusCode: HttpStatus.BAD_REQUEST,
      error: 'Bad Request',
      message: 'bad input',
      path: '/api/x',
    });
    expect(body.timestamp).toEqual(expect.any(String));
  });

  it('does NOT send 4xx client/validation errors to Sentry', () => {
    filter.catch(new BadRequestException(['field must not be empty']), createHost());

    expect(captureException).not.toHaveBeenCalled();
  });

  it('sends explicit 5xx HttpExceptions to Sentry with request tags', () => {
    filter.catch(new InternalServerErrorException('boom'), createHost('/api/orders', 'POST'));

    expect(statusMock).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(captureException).toHaveBeenCalledTimes(1);
    const [captured, context] = captureException.mock.calls[0];
    expect(captured).toBeInstanceOf(HttpException);
    expect(context).toEqual({ tags: { path: '/api/orders', method: 'POST' } });
  });

  it('sends unhandled (non-HTTP) exceptions to Sentry and returns a 500 envelope', () => {
    const bug = new Error('unexpected');
    filter.catch(bug, createHost('/api/boom', 'GET'));

    expect(statusMock).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(logger.error).toHaveBeenCalled();
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException.mock.calls[0][0]).toBe(bug);

    const body = jsonMock.mock.calls[0][0];
    expect(body).toMatchObject({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      error: 'InternalServerError',
      message: 'Internal server error',
    });
  });

  // ─── TASK-762: the one key allowed through the rebuilt envelope ──────────────
  describe('RetryAfterException', () => {
    let setHeader: jest.Mock;

    function hostWithHeaders(): ArgumentsHost {
      setHeader = jest.fn();
      const response = { status: statusMock, json: jsonMock, setHeader };
      return {
        switchToHttp: () => ({
          getResponse: () => response,
          getRequest: () => ({ url: '/api/contact', method: 'POST' }),
        }),
      } as unknown as ArgumentsHost;
    }

    it('passes retryAfterSeconds through and sets the Retry-After header', () => {
      filter.catch(
        new RetryAfterException({
          error: 'CONTACT_COOLDOWN',
          message: 'wait',
          retryAfterSeconds: 42,
        }),
        hostWithHeaders(),
      );

      expect(statusMock).toHaveBeenCalledWith(HttpStatus.TOO_MANY_REQUESTS);
      expect(jsonMock.mock.calls[0][0]).toMatchObject({
        statusCode: 429,
        error: 'CONTACT_COOLDOWN',
        message: 'wait',
        retryAfterSeconds: 42,
      });
      expect(setHeader).toHaveBeenCalledWith('Retry-After', '42');
    });

    it('rounds a fractional wait UP and never advertises zero', () => {
      filter.catch(
        new RetryAfterException({ error: 'X', message: 'wait', retryAfterSeconds: 0.2 }),
        hostWithHeaders(),
      );

      expect(jsonMock.mock.calls[0][0].retryAfterSeconds).toBe(1);
      expect(setHeader).toHaveBeenCalledWith('Retry-After', '1');
    });

    it('still drops the same key from any other exception — the pass-through is by class', () => {
      filter.catch(
        new HttpException(
          { statusCode: 429, error: 'X', message: 'm', retryAfterSeconds: 99, internal: 'secret' },
          HttpStatus.TOO_MANY_REQUESTS,
        ),
        hostWithHeaders(),
      );

      const body = jsonMock.mock.calls[0][0];
      expect(body).not.toHaveProperty('retryAfterSeconds');
      expect(body).not.toHaveProperty('internal');
      expect(setHeader).not.toHaveBeenCalled();
    });
  });

  // TASK-1984 (D3): the second key allowed through, on the same terms as
  // `retryAfterSeconds` — by class, never by body shape.
  describe('ValidationFailedException', () => {
    it('passes fieldErrors through and keeps the joined message unchanged', () => {
      filter.catch(
        new ValidationFailedException(
          ['shippingAddress.phone must be a phone', 'email must be an email'],
          [
            { field: 'shippingAddress.phone', constraint: 'isInternationalPhone' },
            { field: 'email', constraint: 'isEmail' },
          ],
        ),
        createHost('/api/orders', 'POST'),
      );

      expect(statusMock).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
      expect(jsonMock.mock.calls[0][0]).toMatchObject({
        statusCode: 400,
        error: 'Bad Request',
        message: 'shippingAddress.phone must be a phone; email must be an email',
        fieldErrors: [
          { field: 'shippingAddress.phone', constraint: 'isInternationalPhone' },
          { field: 'email', constraint: 'isEmail' },
        ],
      });
    });

    it('drops a fieldErrors key carried by any other exception body', () => {
      filter.catch(
        new BadRequestException({
          statusCode: 400,
          error: 'Bad Request',
          message: 'm',
          fieldErrors: [{ field: 'x', constraint: 'y' }],
        }),
        createHost(),
      );

      expect(jsonMock.mock.calls[0][0]).not.toHaveProperty('fieldErrors');
    });
  });

  // TASK-2573: the third pass-through, on the same by-class terms.
  describe('ProductNotReadyException', () => {
    it('passes blockers through with the PRODUCT_NOT_READY code', () => {
      filter.catch(
        new ProductNotReadyException(['price', 'photo']),
        createHost('/api/products/p1/activate', 'PATCH'),
      );

      expect(statusMock).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
      expect(jsonMock.mock.calls[0][0]).toMatchObject({
        statusCode: 400,
        error: 'PRODUCT_NOT_READY',
        message: expect.any(String),
        blockers: ['price', 'photo'],
      });
    });

    it('drops a blockers key carried by any other exception body', () => {
      filter.catch(
        new BadRequestException({ error: 'PRODUCT_NOT_READY', message: 'm', blockers: ['x'] }),
        createHost(),
      );

      expect(jsonMock.mock.calls[0][0]).not.toHaveProperty('blockers');
    });
  });

  // TASK-2704: the fourth, on the same terms. The form puts the stock the product
  // holds now under «Залишок» and re-bases its stock guard on it.
  describe('ProductStockChangedException', () => {
    it('passes currentStock through with the STOCK_CHANGED code', () => {
      filter.catch(new ProductStockChangedException(4), createHost('/api/products/p1', 'PUT'));

      expect(statusMock).toHaveBeenCalledWith(HttpStatus.CONFLICT);
      expect(jsonMock.mock.calls[0][0]).toMatchObject({
        statusCode: 409,
        error: 'STOCK_CHANGED',
        message: expect.any(String),
        currentStock: 4,
      });
    });

    it('drops a currentStock key carried by any other exception body', () => {
      filter.catch(
        new ConflictException({ error: 'STOCK_CHANGED', message: 'm', currentStock: 4 }),
        createHost(),
      );

      expect(jsonMock.mock.calls[0][0]).not.toHaveProperty('currentStock');
    });
  });

  // TASK-2442: the fifth. A refused order names each refused line.
  describe('OrderLinesRefusedException', () => {
    it('passes lines through with the line code', () => {
      const lines = [
        { productId: 'p1', name: 'Чохол', reason: 'INSUFFICIENT_STOCK' as const, available: 2 },
      ];
      filter.catch(new OrderLinesRefusedException(lines), createHost('/api/orders', 'POST'));

      expect(statusMock).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
      expect(jsonMock.mock.calls[0][0]).toMatchObject({
        statusCode: 400,
        error: 'INSUFFICIENT_STOCK',
        message: expect.any(String),
        lines,
      });
    });

    it('drops a lines key carried by any other exception body', () => {
      filter.catch(
        new ConflictException({ error: 'INSUFFICIENT_STOCK', message: 'm', lines: [] }),
        createHost(),
      );

      expect(jsonMock.mock.calls[0][0]).not.toHaveProperty('lines');
    });
  });

  describe('OrderBalanceChangeUnconfirmedException', () => {
    const balanceChange = {
      totalBeforeKop: 29_900,
      totalAfterKop: 44_900,
      balanceBeforeKop: 0,
      balanceAfterKop: 15_000,
    };

    it('passes balanceChange through with the 409 code', () => {
      filter.catch(
        new OrderBalanceChangeUnconfirmedException(balanceChange),
        createHost('/api/admin/orders/o1', 'PATCH'),
      );

      expect(statusMock).toHaveBeenCalledWith(HttpStatus.CONFLICT);
      expect(jsonMock.mock.calls[0][0]).toMatchObject({
        statusCode: 409,
        error: 'ORDER_BALANCE_CHANGE_UNCONFIRMED',
        message: expect.any(String),
        balanceChange,
      });
    });

    it('drops a balanceChange key carried by any other exception body', () => {
      filter.catch(
        new ConflictException({
          error: 'ORDER_BALANCE_CHANGE_UNCONFIRMED',
          message: 'm',
          balanceChange,
        }),
        createHost(),
      );

      expect(jsonMock.mock.calls[0][0]).not.toHaveProperty('balanceChange');
    });
  });
});
