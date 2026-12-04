import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { OrderStatus } from '@prisma/client';
import { CronJob } from 'cron';
import { PinoLogger } from 'nestjs-pino';
import { schedulingEnabled, stopCronJob } from '../common/scheduling';
import { OrderService } from '../order';
import { PAYMENT_CLOCK, type Clock } from './payment.clock';
import { PAYMENT_PROVIDER, type PaymentProvider } from './payment.port';
import { PaymentRepository } from './payment.repository';
import { PaymentService } from './payment.service';
import { PaymentOutcome } from './payment.types';

/** Registered name of the cron job — used to look it up via SchedulerRegistry. */
const RECONCILE_JOB_NAME = 'payment-reconcile';

/** Default schedule: every minute. */
const DEFAULT_CRON = '* * * * *';

/**
 * How long an attempt must have been PENDING before we poll the provider.
 *
 * A constant rather than a setting: it is not a business decision, it is "long
 * enough that the customer has plausibly finished typing a 3DS code". Polling
 * sooner just spends API calls to be told `wait_secure`.
 */
const POLL_GRACE_MINUTES = 2;

/** Cap per tick, so one bad hour cannot turn a minute's cron into an hour's work. */
const BATCH_SIZE = 50;

/**
 * How long a REQUESTED refund keeps being polled (R2 review). Past this the
 * provider is not going to answer it by itself: it is left to the operator's
 * «void» action and surfaced in the log, instead of occupying the poll list
 * forever and starving newer refunds. `PAYMENT_REFUND_POLL_MAX_AGE_DAYS`.
 */
const DEFAULT_REFUND_POLL_MAX_AGE_DAYS = 7;

const MS_PER_DAY = 24 * 60 * 60_000;

/**
 * What the reservation deadline DOES (TASK-627, owner decision 2026-09-24).
 *
 * - `cancel` (default) — the order is cancelled and its stock returned; the
 *   buyer gets one «оплату не отримано» letter (TASK-352 b).
 * - `release` — only the stock hold is given back (`restockedAt` stamped); the
 *   order keeps its status, its payment attempts stay open, and no letter is
 *   sent. A later payment re-reserves the stock if it is still there.
 *
 * Anything other than the exact string `release` means `cancel`: the env schema
 * rejects other values at boot, and a fallback that silently stopped cancelling
 * would be the worse surprise.
 */
export type ReservationExpiryMode = 'cancel' | 'release';

/**
 * PaymentReconcileWorker — the safety net that makes online payment trustworthy.
 *
 * **This is not follow-up work.** LiqPay does not document whether or how often
 * it retries a callback, so a callback lost to a deploy, a network blip or a
 * 500 would otherwise mean a customer who paid and an order that stays unpaid
 * forever, with nothing in the system to notice (docs/payments-liqpay.md §3.8).
 *
 * Each tick does two things, in this order:
 *
 *  1. **Poll** every attempt still PENDING past a grace period and apply
 *     whatever the provider says. This runs FIRST on purpose — a payment that
 *     actually succeeded gets applied (clearing the order's reservation
 *     deadline) before step 2 could consider cancelling it. That ordering is the
 *     protection against "order cancelled although the customer paid".
 *  2. **Expire** reservations whose deadline has passed with no payment
 *     (PENDING, or FAILED after a refused card — TASK-2081): the open attempts
 *     become EXPIRED (a refused one stays FAILED) and the order is cancelled through
 *     `OrderService`, which returns the reserved stock. Cash-on-delivery orders
 *     never have a deadline and so are never touched. With
 *     ORDER_RESERVATION_EXPIRY=release (TASK-627) only the stock goes back —
 *     the order and its attempts stay open (see {@link ReservationExpiryMode}).
 *
 * Registered via {@link SchedulerRegistry} rather than `@Cron` so the schedule
 * comes from `PAYMENT_RECONCILE_CRON` at runtime, and takes an injectable
 * {@link Clock} so its time arithmetic is deterministic under test — both
 * mirroring {@link NotificationOutboxWorker}.
 */
@Injectable()
export class PaymentReconcileWorker implements OnModuleInit, OnModuleDestroy {
  private readonly cronExpression: string;
  private readonly autoCancelEnabled: boolean;
  private readonly expiryMode: ReservationExpiryMode;
  private readonly refundPollMaxAgeDays: number;

  constructor(
    private readonly paymentRepository: PaymentRepository,
    private readonly paymentService: PaymentService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly orderService: OrderService,
    private readonly config: ConfigService,
    private readonly schedulerRegistry: SchedulerRegistry,
    @Inject(PAYMENT_CLOCK) private readonly clock: Clock,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(PaymentReconcileWorker.name);
    this.cronExpression = this.config.get<string>('PAYMENT_RECONCILE_CRON', DEFAULT_CRON);
    // Defaults ON: an unpaid order holding stock indefinitely is the worse
    // failure. Only the exact string 'false' disables it, so a typo does not
    // silently switch off stock recovery.
    this.autoCancelEnabled = this.config.get<string>('ORDER_AUTOCANCEL_UNPAID', 'true') !== 'false';
    this.expiryMode =
      this.config.get<string>('ORDER_RESERVATION_EXPIRY', 'cancel') === 'release'
        ? 'release'
        : 'cancel';
    const maxAgeDays = Number(this.config.get<string>('PAYMENT_REFUND_POLL_MAX_AGE_DAYS'));
    this.refundPollMaxAgeDays =
      Number.isInteger(maxAgeDays) && maxAgeDays > 0
        ? maxAgeDays
        : DEFAULT_REFUND_POLL_MAX_AGE_DAYS;
  }

  onModuleInit(): void {
    if (!schedulingEnabled(this.config)) return;
    const job = new CronJob(this.cronExpression, () => {
      void this.tick();
    });

    this.schedulerRegistry.addCronJob(RECONCILE_JOB_NAME, job);
    job.start();

    this.logger.info(
      {
        event: 'payment.reconcile.scheduled',
        cron: this.cronExpression,
        autoCancelUnpaid: this.autoCancelEnabled,
        reservationExpiry: this.expiryMode,
      },
      `Payment reconcile worker scheduled (${this.cronExpression})`,
    );
  }

  /** See {@link stopCronJob} — Nest does not close manually registered jobs. */
  onModuleDestroy(): void {
    stopCronJob(this.schedulerRegistry, RECONCILE_JOB_NAME);
  }

  /**
   * Run one reconciliation pass. Public so it can be unit-tested directly
   * without waiting for the scheduler. Swallows (and logs) any error so a bad
   * tick never propagates into the cron runner.
   */
  async tick(): Promise<void> {
    try {
      await this.pollPendingAttempts();
      await this.pollRequestedRefunds();
      await this.expireStaleReservations();
    } catch (err) {
      this.logger.error({ event: 'payment.reconcile.error', err }, 'Payment reconcile tick failed');
    }
  }

  /**
   * Ask the provider about attempts that have been PENDING too long, and apply
   * anything final. A poll that returns nothing, or reports work still in
   * progress, leaves the attempt PENDING for the next tick — the one thing that
   * must never happen is treating "I could not find out" as "it failed".
   */
  private async pollPendingAttempts(): Promise<number> {
    if (!this.provider.isConfigured()) {
      return 0;
    }

    const cutoff = new Date(this.clock.now().getTime() - POLL_GRACE_MINUTES * 60_000);
    const pending = await this.paymentRepository.findPendingOlderThan(cutoff, BATCH_SIZE);
    let applied = 0;

    for (const payment of pending) {
      try {
        const event = await this.provider.fetchStatus(payment.id);

        // No answer, or "still working on it" — poll again next tick. Not
        // recorded as an event: a poll every minute would otherwise fill the
        // audit log with statuses the customer never saw.
        if (!event || event.outcome === PaymentOutcome.IGNORED) {
          continue;
        }

        const result = await this.paymentService.applyEvent(event);
        if (result.applied) {
          applied += 1;
          this.logger.warn(
            {
              event: 'payment.reconcile.recovered',
              paymentId: payment.id,
              orderId: payment.orderId,
              outcome: event.outcome,
            },
            'Reconcile applied a provider event the callback never delivered',
          );
        }
      } catch (err) {
        // One bad payment must not stop the batch — the rest of the queue is
        // very likely fine, and this one is retried next tick.
        this.logger.error(
          { event: 'payment.reconcile.attempt_failed', paymentId: payment.id, err },
          'Could not reconcile a payment attempt',
        );
      }
    }

    return applied;
  }

  /**
   * Ask the provider about attempts carrying a REQUESTED refund older than the
   * same grace period (TASK-1500, R2 A2) — the backstop for a `reversed`
   * callback that never arrived. Only a reported refund is fed on, through the
   * same {@link PaymentService.applyEvent} as the webhook (same idempotency,
   * same confirm-the-oldest-request rule); a poll that still shows the payment
   * itself means the refund is not through yet — ask again next tick.
   *
   * Newest request first, and only requests younger than
   * `PAYMENT_REFUND_POLL_MAX_AGE_DAYS` (default 7): one the provider never
   * answers stays REQUESTED until an operator voids it, so an unbounded
   * oldest-first list would let ≥ {@link BATCH_SIZE} stuck ones starve every
   * newer refund. The ones left out are counted and logged for the operator.
   */
  private async pollRequestedRefunds(): Promise<number> {
    if (!this.provider.isConfigured()) {
      return 0;
    }

    const now = this.clock.now().getTime();
    const cutoff = new Date(now - POLL_GRACE_MINUTES * 60_000);
    const oldest = new Date(now - this.refundPollMaxAgeDays * MS_PER_DAY);

    const stale = await this.paymentRepository.countRequestedRefundsOlderThan(oldest);
    if (stale > 0) {
      this.logger.warn(
        {
          event: 'payment.reconcile.refunds_stale',
          count: stale,
          maxAgeDays: this.refundPollMaxAgeDays,
        },
        'LiqPay refunds still REQUESTED past the poll window; an operator must void or confirm them',
      );
    }

    const waiting = await this.paymentRepository.findWithRequestedRefunds({
      requestedBefore: cutoff,
      requestedAfter: oldest,
      limit: BATCH_SIZE,
    });
    let applied = 0;

    for (const payment of waiting) {
      try {
        const event = await this.provider.fetchStatus(payment.id);
        if (
          !event ||
          (event.outcome !== PaymentOutcome.REFUNDED &&
            event.outcome !== PaymentOutcome.PARTIALLY_REFUNDED)
        ) {
          continue;
        }

        const result = await this.paymentService.applyEvent(event);
        if (result.applied) {
          applied += 1;
          this.logger.warn(
            {
              event: 'payment.reconcile.refund_recovered',
              paymentId: payment.id,
              orderId: payment.orderId,
            },
            'Reconcile confirmed a refund the callback never delivered',
          );
        }
      } catch (err) {
        this.logger.error(
          { event: 'payment.reconcile.refund_poll_failed', paymentId: payment.id, err },
          'Could not reconcile a requested refund',
        );
      }
    }

    return applied;
  }

  /**
   * Cancel orders whose stock reservation expired unpaid and release the stock.
   *
   * The cancellation goes through {@link OrderService.updateStatus} — never a
   * direct write — so the status history, the stock restock and the state
   * machine all stay consistent (docs §4 rule 2). `changedBy: null` marks it as
   * a system action, which the schema already provides for.
   */
  private async expireStaleReservations(): Promise<number> {
    if (!this.autoCancelEnabled) {
      return 0;
    }

    const now = this.clock.now();
    const due = await this.paymentRepository.findExpiredReservations(now, BATCH_SIZE);

    if (this.expiryMode === 'release') {
      return this.releaseReservations(due, now);
    }

    let cancelled = 0;

    for (const order of due) {
      try {
        // Attempts first, then the order. This order is self-healing: marking
        // attempts EXPIRED is idempotent, so if the cancel below fails the next
        // tick finds the same order (still unpaid and pre-shipment) and retries.
        await this.paymentRepository.markExpiredByOrderId(order.id);
        // TASK-2083: only the version read above. A customer's switch to pay on
        // delivery that committed since then wins; this cancel answers stale and
        // the next tick no longer selects the order.
        const cancelledOrder = await this.orderService.updateStatus(
          order.id,
          OrderStatus.CANCELLED,
          null,
          { expectedUpdatedAt: order.updatedAt },
        );
        // TASK-352 (b): one «оплату не отримано» letter — reached only when the
        // cancel above resolved; a cancel that threw skips it with the rest.
        await this.orderService.notifyPaymentExpired(cancelledOrder);

        cancelled += 1;
        this.logger.info(
          {
            event: 'payment.reconcile.reservation_expired',
            orderId: order.id,
            reservationExpiresAt: order.reservationExpiresAt,
          },
          'Unpaid order cancelled after its reservation deadline; stock returned',
        );
      } catch (err) {
        this.logger.error(
          { event: 'payment.reconcile.expire_failed', orderId: order.id, err },
          'Could not cancel an order whose reservation expired',
        );
      }
    }

    return cancelled;
  }

  /**
   * `ORDER_RESERVATION_EXPIRY=release` (TASK-627): give each overdue order's
   * stock back WITHOUT cancelling it.
   *
   * Goes through {@link OrderService.releaseExpiredReservation}, never a direct
   * write, for the same reason the cancel does. Deliberately NOT done here,
   * compared with the cancel branch:
   *  - attempts are not marked EXPIRED — the order is still payable, and a
   *    success that arrives later re-reserves the stock (or, if it is gone,
   *    leaves the order in «Позиція недоступна» for the operator);
   *  - no «оплату не отримано» letter — nothing was cancelled, so it would be
   *    untrue.
   *
   * `false` from the service means the order was paid (or released) between the
   * read above and the conditional write — nothing to do, and not an error.
   */
  private async releaseReservations(
    due: { id: string; reservationExpiresAt: Date | null }[],
    now: Date,
  ): Promise<number> {
    let released = 0;

    for (const order of due) {
      try {
        const done = await this.orderService.releaseExpiredReservation(order.id, now);
        if (!done) continue;

        released += 1;
        this.logger.info(
          {
            event: 'payment.reconcile.reservation_released',
            orderId: order.id,
            reservationExpiresAt: order.reservationExpiresAt,
          },
          'Unpaid order kept open after its reservation deadline; stock returned',
        );
      } catch (err) {
        this.logger.error(
          { event: 'payment.reconcile.release_failed', orderId: order.id, err },
          'Could not release the stock of an order whose reservation expired',
        );
      }
    }

    return released;
  }
}
