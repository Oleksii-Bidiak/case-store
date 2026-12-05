import { createHmac } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { ThrottlerModuleOptions, ThrottlerOptions } from '@nestjs/throttler';
import Redis from 'ioredis';
// eslint-disable-next-line local/no-deep-module-import -- cycle: order barrel > order.controller > throttler barrel > this file
import { normalizeOrderNumber, parseOrderNumber } from '../order/dto/order-lookup.dto';
import { PHONE_MAX_DIGITS, PHONE_MIN_DIGITS, normalizeUaPhone } from '../common/validators';
import {
  ORDER_LOOKUP_NUMBER_THROTTLER,
  ORDER_LOOKUP_PHONE_THROTTLER,
  ORDER_TRACKER_PREFIX,
  PHONE_TRACKER_PREFIX,
  isOrderLookupRoute,
} from './order-lookup-throttle.decorator';
import { RedisThrottlerStorage } from './redis-throttler-storage';
import { isReviewSubmissionRoute } from './review-submission-throttle.decorator';
import {
  CHECKOUT_SIGNUP_THROTTLER,
  isCheckoutSignupRequest,
} from './checkout-signup-throttle.decorator';
import type { ThrottlerRedisHealth } from './throttler-redis-health';

/** Default global window: 100 requests per 60 seconds. */
const DEFAULT_TTL_MS = 60000;
const DEFAULT_LIMIT = 100;
const DEFAULT_REDIS_PORT = 6379;

const ONE_HOUR_MS = 60 * 60 * 1000;
const ONE_DAY_MS = 24 * ONE_HOUR_MS;

/** Ratings one ACCOUNT may submit per hour (the owner's decision 7). */
const REVIEWS_PER_ACCOUNT_PER_HOUR = 5;
/** Ratings one ADDRESS may submit per day, however many accounts it uses. */
const REVIEWS_PER_IP_PER_DAY = 20;

/** Reads an access token and answers who signed it, or null if nobody did. */
export type ReviewAuthorFromToken = (token: string) => string | null;

/** `Authorization: Bearer <token>` → the token, or null for anything else. */
function bearerToken(header: unknown): string | null {
  if (typeof header !== 'string') {
    return null;
  }
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

/**
 * Who the per-account review bucket counts (TASK-588, corrected by TASK-598).
 *
 * ## Why the route needs a tracker of its own
 *
 * The guard's tracker is the client IP, which is the right answer for almost
 * everything and the wrong one here: an account limit that counts addresses is
 * not an account limit. One person on a phone changing networks would get a
 * fresh five every time, and five people in an office would share one.
 * `ThrottlerGuard` resolves `namedThrottler.getTracker` ahead of its own, so
 * naming this on the throttler is what makes the account bucket count accounts.
 *
 * ## Why it reads the TOKEN and not `req.user`
 *
 * It used to read `req.user`, on the stated grounds that "the route is behind
 * `JwtAuthGuard`, so it is always there". It is never there. `ClientIpThrottlerGuard`
 * is a global `APP_GUARD` and `JwtAuthGuard` is declared on the route, and Nest
 * builds the chain as `[...global, ...class, ...method]`
 * (`@nestjs/core/helpers/context-creator.js`) — so THIS runs first, before passport
 * has assigned anything. Every submission fell through to the address branch, and
 * the two buckets both counted addresses: five an hour shared by an office, and a
 * cap an attacker stepped around by changing networks. The e2e did not see it
 * because it faked the author with express middleware, which runs ahead of all
 * guards and so produced a request shape production never makes.
 *
 * So the tracker verifies the bearer token itself, with the same secret the
 * strategy uses. `req.user` is still consulted first: it costs nothing, and it
 * keeps this correct if the guard order ever changes.
 *
 * ## Why it must never return a constant
 *
 * A constant tracker puts every submitter on earth into ONE five-an-hour bucket.
 * That is TASK-386's shared bucket, reintroduced at the single route this task
 * exists to protect, and it would present as "reviews are broken for everyone"
 * rather than as a limiter bug. So a request with no readable author degrades to
 * its address — a real per-client cap, merely a stricter one than intended — and
 * a request with neither is refused outright.
 *
 * `user:` / `ip:` prefixes because the two namespaces share one bucket name, and
 * an id that happened to look like an address should not be able to collide with
 * one.
 */
export function createReviewAuthorTracker(
  authorFromToken: ReviewAuthorFromToken,
): (req: Record<string, unknown>) => Promise<string> {
  return function trackReviewAuthor(req: Record<string, unknown>): Promise<string> {
    const request = req as {
      user?: { id?: string };
      headers?: Record<string, unknown>;
      ip?: string;
      socket?: { remoteAddress?: string };
    };

    const userId = request.user?.id;
    if (userId) {
      return Promise.resolve(`user:${userId}`);
    }

    const token = bearerToken(request.headers?.authorization);
    const authorId = token ? authorFromToken(token) : null;
    if (authorId) {
      return Promise.resolve(`user:${authorId}`);
    }

    const address = request.ip ?? request.socket?.remoteAddress;
    if (address) {
      return Promise.resolve(`ip:${address}`);
    }

    return Promise.reject(
      new Error(
        'Cannot build a review-submission tracker: the request carries neither an ' +
          'authenticated author nor a client address. Refusing rather than counting ' +
          'every submitter in one shared bucket.',
      ),
    );
  };
}

/**
 * Verify an access token the way {@link JwtAccessStrategy} does, and answer with
 * its subject.
 *
 * The signature is checked, not merely decoded: an unverified `sub` would let a
 * submitter mint a fresh identity — and a fresh five an hour — per request, which
 * is a worse limiter than the address one this replaces. An invalid or expired
 * token yields null and the caller falls back to the address; the route's own
 * `JwtAuthGuard` is what turns that request into a 401 a moment later.
 */
export function authorFromAccessToken(jwt: JwtService, secret: string): ReviewAuthorFromToken {
  return (token) => {
    try {
      return jwt.verify<{ sub?: string }>(token, { secret }).sub ?? null;
    } catch {
      return null;
    }
  };
}

/**
 * The two buckets guarding review submission, per the owner's decision 7
 * (`docs/plans/178-brainstorms.md`): five an hour from one ACCOUNT, twenty a day
 * from one ADDRESS.
 *
 * ## Two names, not one combined cap
 *
 * They answer different questions — "is this person reviewing the whole
 * catalogue?" versus "is this address running a farm of accounts?" — and the
 * guard folds the throttler NAME into its storage key, so two names are two
 * genuinely independent counters. One bucket serving both is the TASK-386
 * mistake in miniature: whichever question is asked second gets an answer that
 * belongs to the first.
 *
 * `reviewsIp` deliberately declares NO `getTracker`, so it inherits
 * {@link ClientIpThrottlerGuard}'s per-IP one. Spelling a second tracker out here
 * is how the two buckets would quietly end up counting the same thing.
 *
 * ## Why both carry `skipIf`
 *
 * A configured throttler runs on EVERY route unless it is skipped. Without this
 * the five-an-hour bucket would apply to the catalogue, the cart and the
 * checkout, and the shop would 429 after five clicks. See
 * {@link ReviewSubmissionThrottle} for the opt-in marker these read.
 */
const onlyOnReviewSubmission: ThrottlerOptions['skipIf'] = (context) =>
  !isReviewSubmissionRoute(context);

function buildReviewSubmissionThrottlers(configService: ConfigService): ThrottlerOptions[] {
  const secret = configService.getOrThrow<string>('JWT_SECRET');
  const authorFromToken = authorFromAccessToken(new JwtService({ secret }), secret);

  return [
    {
      name: 'reviewsAccount',
      limit: REVIEWS_PER_ACCOUNT_PER_HOUR,
      ttl: ONE_HOUR_MS,
      getTracker: createReviewAuthorTracker(authorFromToken),
      skipIf: onlyOnReviewSubmission,
    },
    {
      name: 'reviewsIp',
      limit: REVIEWS_PER_IP_PER_DAY,
      ttl: ONE_DAY_MS,
      skipIf: onlyOnReviewSubmission,
    },
  ];
}

// ─── TASK-624: the per-order-number lookup bucket ─────────────────────────────

/**
 * Lookups one ORDER NUMBER may receive per hour, from every address combined.
 *
 * ## Why ten an hour
 *
 * The per-IP cap (5/min on the route) already makes guessing impractical; what
 * it cannot do is notice a guess spread over many addresses. The dangerous
 * direction is the reverse one: the number is printed on a waybill or sits in a
 * forwarded email, and the attacker walks the ~10^7 Ukrainian mobile numbers
 * against it. A botnet steps around a per-IP cap; it cannot step around a cap on
 * the TARGET. At ten an hour one number sees at most 240 guesses a day — the
 * whole phone space would take over a century — and the eleventh guess is logged.
 *
 * Ten is still well above what the owner of the order needs: checking a parcel a
 * few times a day, with the odd mistyped phone, fits comfortably.
 *
 * ## The price, stated
 *
 * Whoever knows a number can keep that one order locked out of this form for an
 * hour at a time. That is accepted: the buyer still has the link in their
 * confirmation email (`GET /orders/guest/:token`) and, with an account, their
 * order history — and a lockout that someone keeps renewing is precisely the
 * signal this bucket exists to raise.
 */
const ORDER_LOOKUPS_PER_NUMBER_PER_HOUR = 10;

/** Hex characters of the HMAC kept — 64 bits, collision-free at 2^32 numbers. */
const ORDER_NUMBER_FINGERPRINT_LENGTH = 16;

/** Maps a normalised order number to the opaque token the bucket and the log use. */
export type OrderNumberFingerprint = (orderNumber: string) => string;

/**
 * A keyed, truncated fingerprint of an order number (TASK-624).
 *
 * Keyed, not a plain SHA-256: the input space is tiny — 2^32 eight-hex-digit
 * legacy numbers, far fewer sequential ones (TASK-2051) — so an unsalted hash
 * in a log line is reversible in minutes on a laptop — "hashed" in name only. An HMAC under a server secret is stable (the
 * same number always yields the same fingerprint, which is what lets an operator
 * see one order hit from fifty addresses) and says nothing to anyone without the
 * secret. The label namespaces it so the value can never coincide with any
 * other use of the same key.
 */
export function orderNumberFingerprint(secret: string): OrderNumberFingerprint {
  return (orderNumber) =>
    createHmac('sha256', secret)
      .update(`order-lookup-throttle:${orderNumber}`)
      .digest('hex')
      .slice(0, ORDER_NUMBER_FINGERPRINT_LENGTH);
}

/**
 * Who the per-order-number bucket counts: the normalised number in the body.
 *
 * ## Why it normalises by itself
 *
 * The throttler is a global guard, and guards run BEFORE pipes — the DTO's
 * `@Transform` has not happened yet, so `req.body.number` is whatever was typed:
 * `#94F5F971`, `94f5 f971`, `№94F5F971`. Counting those as three targets would
 * hand an attacker three buckets for one order, so the tracker applies the SAME
 * `normalizeOrderNumber` the DTO and the service apply.
 *
 * ## Both number shapes are targets (TASK-2051)
 *
 * `parseOrderNumber` decides what can name an order: the human `10045` and the
 * legacy `94f5f971`. The sequential number is the one that can be walked in
 * order, so it is the one that needs this cap most. The key is the normalised
 * string itself, and each number has exactly one such spelling (no leading
 * zeros are accepted), so one number is one bucket.
 *
 * ## Why a malformed number falls back to the address
 *
 * Anything of neither shape cannot name an order (the service 404s
 * it without a query), so there is no target to protect. It must still not
 * collapse into one constant key — that would be TASK-386's shared bucket, with
 * one garbage request from anyone locking the form for everyone — so it degrades
 * to the caller's address, and a request with neither is refused.
 */
export function createOrderNumberTracker(
  fingerprint: OrderNumberFingerprint,
): (req: Record<string, unknown>) => Promise<string> {
  return function trackOrderNumber(req: Record<string, unknown>): Promise<string> {
    const request = req as {
      body?: { number?: unknown };
      ip?: string;
      socket?: { remoteAddress?: string };
    };

    const raw = request.body?.number;
    const number = typeof raw === 'string' ? normalizeOrderNumber(raw) : '';
    if (parseOrderNumber(number) !== null) {
      return Promise.resolve(`${ORDER_TRACKER_PREFIX}${fingerprint(number)}`);
    }

    const address = request.ip ?? request.socket?.remoteAddress;
    if (address) {
      return Promise.resolve(`ip:${address}`);
    }

    return Promise.reject(
      new Error(
        'Cannot build an order-lookup tracker: the request carries neither an order ' +
          'number nor a client address. Refusing rather than counting every lookup ' +
          'in one shared bucket.',
      ),
    );
  };
}

// ─── TASK-2051: the per-phone lookup bucket ───────────────────────────────────

/**
 * Lookups one PHONE may receive per hour, from every address and for every
 * order number combined (TASK-2051).
 *
 * The mirror of the per-number bucket above. Sequential numbers made the other
 * walk cheap: someone who knows a person's phone tries 10001, 10002, … — each
 * number a fresh per-number bucket, each address a fresh per-IP one. A cap on
 * the phone is the one a rotating address cannot step around; at ten an hour a
 * shop with thousands of orders takes weeks to walk, and the eleventh try is
 * logged.
 *
 * Ten, like the number bucket: a customer checking a handful of their own
 * orders, with the odd typo, fits. Every attempt counts, found or not — a cap
 * that counted only misses would itself tell a guesser which numbers exist.
 * The price is the same one, too: whoever knows a phone can keep its owner out
 * of this form for an hour; the emailed link and the account still work.
 */
const ORDER_LOOKUPS_PER_PHONE_PER_HOUR = 10;

/** Maps a normalised phone to the opaque token the bucket and the log use. */
export type OrderPhoneFingerprint = (phone: string) => string;

/**
 * A keyed, truncated fingerprint of a phone (TASK-2051). Keyed for the reason
 * {@link orderNumberFingerprint} is — a phone space is enumerable — and under
 * its own label, so the same digits as an order number never give the same token.
 */
export function orderPhoneFingerprint(secret: string): OrderPhoneFingerprint {
  return (phone) =>
    createHmac('sha256', secret)
      .update(`order-lookup-phone-throttle:${phone}`)
      .digest('hex')
      .slice(0, ORDER_NUMBER_FINGERPRINT_LENGTH);
}

/**
 * Who the per-phone bucket counts: the normalised phone in the body (TASK-2051).
 *
 * Normalises by itself for the reason {@link createOrderNumberTracker} does —
 * guards run before pipes — and with the SAME `normalizeUaPhone` that
 * `OrderService.lookupOrders` compares by, so `050 111 22 33`, `+380501112233`
 * and `0501112233` are one bucket. No shape check first: the service strips a
 * non-phone-shaped value to its digits too, so it would still find the order.
 *
 * Anything outside 9–15 digits is no phone an order can be stored under
 * (`IsInternationalPhone`), so there is no target to protect; it falls back to
 * the caller's address, never to a constant (TASK-386), and a request with
 * neither is refused.
 */
export function createOrderPhoneTracker(
  fingerprint: OrderPhoneFingerprint,
): (req: Record<string, unknown>) => Promise<string> {
  return function trackOrderPhone(req: Record<string, unknown>): Promise<string> {
    const request = req as {
      body?: { phone?: unknown };
      ip?: string;
      socket?: { remoteAddress?: string };
    };

    const raw = request.body?.phone;
    const phone = typeof raw === 'string' ? normalizeUaPhone(raw) : '';
    if (phone.length >= PHONE_MIN_DIGITS && phone.length <= PHONE_MAX_DIGITS) {
      return Promise.resolve(`${PHONE_TRACKER_PREFIX}${fingerprint(phone)}`);
    }

    const address = request.ip ?? request.socket?.remoteAddress;
    if (address) {
      return Promise.resolve(`ip:${address}`);
    }

    return Promise.reject(
      new Error(
        'Cannot build an order-lookup phone tracker: the request carries neither a ' +
          'phone nor a client address. Refusing rather than counting every lookup ' +
          'in one shared bucket.',
      ),
    );
  };
}

// ─── TASK-2010: accounts created at checkout ──────────────────────────────────

/**
 * Accounts one CLIENT IP may create at checkout per hour (B-12 тема 2 (е)).
 * Counted per IP, not per e-mail: the e-mail side is capped elsewhere — one
 * account per address (409 ACCOUNT_EXISTS) and one «Задайте пароль» letter per
 * account per hour (`EmailVerificationService.issueAccountSetupLink`).
 *
 * Five matches the per-account review bucket and is far above what one
 * household checking out needs, while a script creating accounts on scraped
 * addresses — each one a real «Задайте пароль» letter to a stranger — stops at
 * five an hour per IP. `/auth/register` has its own 5/min; this bucket is
 * deliberately tighter, because here no password is typed, so nothing slows a
 * script down. No `getTracker`: it inherits `ClientIpThrottlerGuard`'s per-IP one.
 */
const CHECKOUT_SIGNUPS_PER_IP_PER_HOUR = 5;

function buildCheckoutSignupThrottler(): ThrottlerOptions {
  return {
    name: CHECKOUT_SIGNUP_THROTTLER,
    limit: CHECKOUT_SIGNUPS_PER_IP_PER_HOUR,
    ttl: ONE_HOUR_MS,
    // Opt-in per route AND, on POST /orders, per request — see
    // `isCheckoutSignupRequest`. Without it the bucket would cap every route.
    skipIf: (context) => !isCheckoutSignupRequest(context),
  };
}

const onlyOnOrderLookup: ThrottlerOptions['skipIf'] = (context) => !isOrderLookupRoute(context);

function buildOrderLookupThrottlers(configService: ConfigService): ThrottlerOptions[] {
  const secret = configService.getOrThrow<string>('JWT_SECRET');

  return [
    {
      name: ORDER_LOOKUP_NUMBER_THROTTLER,
      limit: ORDER_LOOKUPS_PER_NUMBER_PER_HOUR,
      ttl: ONE_HOUR_MS,
      getTracker: createOrderNumberTracker(orderNumberFingerprint(secret)),
      skipIf: onlyOnOrderLookup,
    },
    {
      name: ORDER_LOOKUP_PHONE_THROTTLER,
      limit: ORDER_LOOKUPS_PER_PHONE_PER_HOUR,
      ttl: ONE_HOUR_MS,
      getTracker: createOrderPhoneTracker(orderPhoneFingerprint(secret)),
      skipIf: onlyOnOrderLookup,
    },
  ];
}

/**
 * How long the boot-time PING may take before Redis is called unreachable.
 *
 * Deliberately short: this runs inside module initialisation, so it is added to
 * every container start and to every `app.init()` in the test suites. Long
 * enough for a Redis container on the same compose network that is still
 * starting, short enough that a wrong `REDIS_HOST` fails fast instead of hanging
 * the boot.
 */
const PING_TIMEOUT_MS = 3000;

/**
 * The two calls {@link verifyThrottlerRedis} makes — narrower than `Redis` so
 * the check can be unit-tested without an ioredis instance or a socket.
 */
export interface PingableRedis {
  connect(): Promise<void>;
  ping(): Promise<string>;
}

export interface VerifyThrottlerRedisOptions {
  health: ThrottlerRedisHealth;
  /** `host:port`, for the log line and the boot error. */
  target: string;
  /** In production an unreachable limiter is a failed deploy, not a warning. */
  isProduction: boolean;
}

/**
 * Build ThrottlerModule options from configuration.
 *
 * When `REDIS_HOST` is set, rate-limit counters are stored in Redis (shared
 * across instances) under a `throttle:` key prefix — kept separate from the
 * product cache keys (`product:*`) that share the same Redis. Otherwise the
 * module falls back to the default in-memory store, so the app boots and
 * throttles correctly without a Redis dependency in local development.
 *
 * Since TASK-401 it also PINGS Redis before handing the storage over — see
 * {@link verifyThrottlerRedis} for why a lazily-connected client was not enough.
 */
export async function buildThrottlerOptions(
  configService: ConfigService,
  health: ThrottlerRedisHealth,
): Promise<ThrottlerModuleOptions> {
  const throttlers: ThrottlerOptions[] = [
    { ttl: DEFAULT_TTL_MS, limit: DEFAULT_LIMIT },
    ...buildReviewSubmissionThrottlers(configService),
    ...buildOrderLookupThrottlers(configService),
    buildCheckoutSignupThrottler(),
  ];
  const redisHost = configService.get<string>('REDIS_HOST');

  if (!redisHost) {
    health.markDisabled();
    return { throttlers };
  }

  const redisPort = configService.get<number>('REDIS_PORT', DEFAULT_REDIS_PORT);
  const redis = new Redis({
    host: redisHost,
    port: redisPort,
    password: configService.get<string>('REDIS_PASSWORD'),
    keyPrefix: 'throttle:',
    // One retry was a hair-trigger for a store whose failure now costs a 503 on
    // public writes: a single dropped packet during a Redis restart would refuse
    // a checkout. Two keeps the failure fast without flapping on a blip.
    maxRetriesPerRequest: 2,
    // Fail the command instead of queueing it while disconnected — an increment
    // that resolves after its response was sent counts nothing.
    enableOfflineQueue: false,
    connectTimeout: PING_TIMEOUT_MS,
    lazyConnect: true,
  });

  redis.on('error', (err) => {
    new Logger('ThrottlerRedis').warn(`Redis connection error: ${err.message}`);
  });

  await verifyThrottlerRedis(redis, {
    health,
    target: `${redisHost}:${redisPort}`,
    isProduction: configService.get<string>('NODE_ENV') === 'production',
  });

  return {
    throttlers,
    storage: new RedisThrottlerStorage(redis, health),
  };
}

/**
 * Ask Redis, at boot, whether it is actually there (TASK-401).
 *
 * ## Why a PING and not just `lazyConnect`
 *
 * The client was created lazily and only ever spoke to Redis from inside a
 * request — where the failure was swallowed. A wrong `REDIS_PASSWORD` therefore
 * produced one `warn` line in a log nobody was reading, on a stand that looked
 * healthy, and the rate limiter was off for the entire demo run. One explicit
 * round-trip at startup turns "silently unprotected" into something the operator
 * is told, and in production into a deploy that does not come up.
 *
 * Failing the boot in production follows the rule the required-env validation
 * already applies: a service that cannot enforce its auth rate limits is not
 * ready for traffic, and a restart loop is visible where a warning is not.
 */
export async function verifyThrottlerRedis(
  redis: PingableRedis,
  { health, target, isProduction }: VerifyThrottlerRedisOptions,
): Promise<void> {
  try {
    await redis.connect();
    await redis.ping();
    health.markReachable();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    // Logs `throttler.redis.unreachable` at error level — the event to grep for.
    health.markUnreachable(reason);

    if (isProduction) {
      // Names the class of routes instead of listing them: the old enumeration
      // was already wrong (it omitted reviews, then newsletter) and any list
      // here rots the next time a public write is added (TASK-464).
      throw new Error(
        `Rate-limit store unreachable at ${target}: ${reason}. ` +
          'Refusing to start: with no counter store every rate-limited route — the ' +
          'unauthenticated public writes above all — would accept unlimited requests.',
      );
    }
  }
}
