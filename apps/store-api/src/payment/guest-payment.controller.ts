import { Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { OrderService } from '../order';
import { FailClosedThrottle } from '../throttler';
import { PaymentCheckoutEntity } from './entities';
import { PaymentCheckoutResponse } from './payment.controller';
import { PaymentService } from './payment.service';

/**
 * The guest's door onto online payment (TASK-2033).
 *
 *   POST /api/payments/guest/:token/checkout — open an attempt from the e-mail link
 *
 * A guest who opened their order from the confirmation e-mail has no session,
 * so {@link PaymentController}'s class-level `JwtAuthGuard` shuts them out. Here
 * the access token proves the order instead, through
 * {@link OrderService.getGuestOrder} — hash, soft delete, TTL, and the same 404
 * for every failure, exactly like `GET /orders/guest/:token`. A separate class so
 * the account door's guard stays class-level and untouched.
 *
 * Rate-limited and fail-closed for the same reason as the other guest-link
 * routes: the path segment is the credential, and a limiter that fails open
 * would answer an unlimited stream of guesses.
 */
@ApiTags('Payments')
@ApiExtraModels(PaymentCheckoutEntity, PaymentCheckoutResponse)
@Controller('payments/guest')
export class GuestPaymentController {
  constructor(
    private readonly paymentService: PaymentService,
    private readonly orderService: OrderService,
  ) {}

  /**
   * POST /api/payments/guest/:token/checkout
   *
   * The same {@link PaymentService.createCheckout} as the account route, so every
   * guard applies unchanged — already paid, not payable, bank transfer, partly
   * paid, delivery matrix and the reservation deadline (TASK-2081).
   */
  @Post(':token/checkout')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @FailClosedThrottle()
  @ApiOperation({
    summary: 'Start an online payment for an order (guest link)',
    operationId: 'paymentControllerCreateGuestCheckout',
  })
  @ApiParam({ name: 'token', description: 'Opaque access token from the confirmation email' })
  @ApiOkResponse({ description: 'Signed provider handoff', type: PaymentCheckoutResponse })
  @ApiResponse({
    status: 404,
    description:
      'No order for this token, or the link has expired (deliberately indistinguishable)',
  })
  @ApiResponse({
    status: 409,
    description:
      'Order is already paid or cannot be paid; `PAYMENT_CHECKOUT_RESERVATION_EXPIRED` — the ' +
      'reservation deadline has passed',
  })
  @ApiResponse({ status: 429, description: 'Too many requests — rate limit exceeded' })
  @ApiResponse({ status: 503, description: 'Online payment is not configured' })
  async createCheckout(@Param('token') token: string): Promise<PaymentCheckoutResponse> {
    const order = await this.orderService.getGuestOrder(token);
    // Back to the guest's own link: the confirmation page needs a session. The
    // token reaching LiqPay as result_url is accepted — it is the buyer's link
    // and LiqPay is the processor; our own logs never carry it.
    const resultPath = `/orders/guest/${encodeURIComponent(token)}`;
    return { data: await this.paymentService.createCheckout(order, { resultPath }) };
  }
}
