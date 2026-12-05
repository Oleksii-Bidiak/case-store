import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { ThrottlerModuleOptions, ThrottlerOptions } from '@nestjs/throttler';
import {
  authorFromAccessToken,
  buildThrottlerOptions,
  createOrderNumberTracker,
  createOrderPhoneTracker,
  createReviewAuthorTracker,
  orderNumberFingerprint,
  orderPhoneFingerprint,
  verifyThrottlerRedis,
  type PingableRedis,
} from './throttler.config';
import { REVIEW_SUBMISSION_THROTTLE_KEY } from './review-submission-throttle.decorator';
import { ORDER_LOOKUP_THROTTLE_KEY } from './order-lookup-throttle.decorator';
import { CHECKOUT_SIGNUP_THROTTLE_KEY } from './checkout-signup-throttle.decorator';
import type { ThrottlerRedisHealth } from './throttler-redis-health';

function makeHealth() {
  return {
    markDisabled: jest.fn(),
    markReachable: jest.fn(),
    markUnreachable: jest.fn(),
  } as unknown as ThrottlerRedisHealth & {
    markDisabled: jest.Mock;
    markReachable: jest.Mock;
    markUnreachable: jest.Mock;
  };
}

const reachable = (): PingableRedis => ({
  connect: jest.fn().mockResolvedValue(undefined),
  ping: jest.fn().mockResolvedValue('PONG'),
});

const refusing = (message = 'connect ECONNREFUSED 10.0.0.5:6379'): PingableRedis => ({
  connect: jest.fn().mockRejectedValue(new Error(message)),
  ping: jest.fn(),
});

/**
 * TASK-401 — the boot-time PING.
 *
 * Before this, the throttler's Redis client was lazy: it first tried to speak to
 * Redis from inside a request, where the failure was swallowed. A wrong
 * `REDIS_PASSWORD` on the demo stand therefore produced one `warn` line and a
 * completely unprotected API, and every other signal — `/health`, the container
 * status, the dashboards — stayed green for the whole run.
 */
describe('verifyThrottlerRedis', () => {
  it('marks the store reachable when Redis answers PING', async () => {
    const health = makeHealth();
    const redis = reachable();

    await verifyThrottlerRedis(redis, { health, target: 'redis:6379', isProduction: false });

    expect(redis.connect).toHaveBeenCalledTimes(1);
    expect(redis.ping).toHaveBeenCalledTimes(1);
    expect(health.markReachable).toHaveBeenCalledTimes(1);
    expect(health.markUnreachable).not.toHaveBeenCalled();
  });

  // Outside production a developer without Redis running must still get a
  // working app — the in-memory limits keep counting, and the error line says so.
  it('records the failure but still boots outside production', async () => {
    const health = makeHealth();

    await expect(
      verifyThrottlerRedis(refusing(), { health, target: 'redis:6379', isProduction: false }),
    ).resolves.toBeUndefined();

    expect(health.markUnreachable).toHaveBeenCalledWith('connect ECONNREFUSED 10.0.0.5:6379');
  });

  // In production this is a failed deploy, not a warning: an API that cannot
  // enforce its auth limits is not ready for traffic, and a restart loop is
  // visible where a log line demonstrably was not.
  it('refuses to start in production, naming the target and the reason', async () => {
    const health = makeHealth();

    await expect(
      verifyThrottlerRedis(refusing('NOAUTH Authentication required'), {
        health,
        target: 'redis:6379',
        isProduction: true,
      }),
    ).rejects.toThrow(/redis:6379.*NOAUTH Authentication required/s);

    expect(health.markUnreachable).toHaveBeenCalledWith('NOAUTH Authentication required');
  });

  it('treats a PING that fails after a successful connect as unreachable', async () => {
    const health = makeHealth();
    const redis: PingableRedis = {
      connect: jest.fn().mockResolvedValue(undefined),
      ping: jest.fn().mockRejectedValue(new Error('READONLY')),
    };

    await verifyThrottlerRedis(redis, { health, target: 'redis:6379', isProduction: false });

    expect(health.markUnreachable).toHaveBeenCalledWith('READONLY');
    expect(health.markReachable).not.toHaveBeenCalled();
  });
});

/** The same secret the access-token strategy would be given. */
const TEST_JWT_SECRET = 'throttler-spec-secret';

const configWithout = (): ConfigService =>
  ({
    get: (key: string, fallback?: unknown) => (key === 'REDIS_HOST' ? undefined : fallback),
    getOrThrow: (key: string) => {
      if (key === 'JWT_SECRET') {
        return TEST_JWT_SECRET;
      }
      throw new Error(`Unexpected getOrThrow(${key})`);
    },
  }) as unknown as ConfigService;

describe('buildThrottlerOptions without REDIS_HOST', () => {
  it('uses the in-memory store and does not report a degraded limiter', async () => {
    const health = makeHealth();

    const options = await buildThrottlerOptions(configWithout(), health);

    expect(namedThrottlers(options).default).toMatchObject({ ttl: 60000, limit: 100 });
    expect(health.markDisabled).toHaveBeenCalledTimes(1);
    expect(health.markUnreachable).not.toHaveBeenCalled();
  });
});

// ─── TASK-588: the two review-submission buckets ─────────────────────────────

/** The configured throttlers keyed by name — `default` for the unnamed one. */
function namedThrottlers(options: ThrottlerModuleOptions): Record<string, ThrottlerOptions> {
  const list = Array.isArray(options) ? options : options.throttlers;
  return Object.fromEntries(list.map((entry) => [entry.name ?? 'default', entry]));
}

/** A minimal ExecutionContext — `skipIf` only ever asks it for the two targets. */
const contextFor = (handler: object, cls: object = class {}): ExecutionContext =>
  ({ getHandler: () => handler, getClass: () => cls }) as unknown as ExecutionContext;

describe('review submission is capped per ACCOUNT and per ADDRESS (TASK-588)', () => {
  let options: ThrottlerModuleOptions;

  beforeEach(async () => {
    options = await buildThrottlerOptions(configWithout(), makeHealth());
  });

  it('registers two SEPARATE named buckets, not one combined cap', async () => {
    // The owner's decision 7: an account limit and an address limit answer
    // different questions, and TASK-386 is on record for what a single shared
    // bucket costs. Two NAMES mean two keys — the guard folds the throttler name
    // into `generateKey` — so neither can spend the other's quota.
    const throttlers = namedThrottlers(options);

    expect(Object.keys(throttlers).sort()).toEqual([
      // TASK-2010: account creation at checkout.
      'checkoutSignup',
      'default',
      'orderLookupNumber',
      // TASK-2051: the per-phone side of the lookup form.
      'orderLookupPhone',
      'reviewsAccount',
      'reviewsIp',
    ]);
    expect(throttlers.reviewsAccount).toMatchObject({ limit: 5, ttl: 60 * 60 * 1000 });
    expect(throttlers.reviewsIp).toMatchObject({ limit: 20, ttl: 24 * 60 * 60 * 1000 });
  });

  it('tracks the account bucket by the author and leaves the address bucket per IP', () => {
    const throttlers = namedThrottlers(options);

    // Its own tracker, which the guard resolves AHEAD of
    // `ClientIpThrottlerGuard.getTracker`.
    expect(typeof throttlers.reviewsAccount.getTracker).toBe('function');
    // And none of its own, so it inherits the guard's per-IP tracker. Giving it
    // one here would quietly make both buckets count the same thing.
    expect(throttlers.reviewsIp.getTracker).toBeUndefined();
  });

  it('applies ONLY to routes that opt in — a named throttler otherwise runs on every route', () => {
    // The trap: @nestjs/throttler applies EVERY configured throttler to EVERY
    // route unless it is skipped. Registered without this, `reviewsAccount` would
    // cap the whole storefront at five requests an hour — catalogue reads
    // included — and the first sign of it would be a shop that 429s after five
    // clicks.
    const throttlers = namedThrottlers(options);
    const plain = () => undefined;
    const optedIn = () => undefined;
    Reflect.defineMetadata(REVIEW_SUBMISSION_THROTTLE_KEY, true, optedIn);

    for (const name of ['reviewsAccount', 'reviewsIp']) {
      expect(throttlers[name].skipIf?.(contextFor(plain))).toBe(true);
      expect(throttlers[name].skipIf?.(contextFor(optedIn))).toBe(false);
    }

    // The global default keeps covering everything, opted in or not.
    expect(throttlers.default.skipIf).toBeUndefined();
  });
});

// ─── TASK-2010: account creation at checkout ──────────────────────────────────

describe('checkout sign-up is capped at five accounts an hour per client IP (TASK-2010)', () => {
  let checkoutSignup: ThrottlerOptions;

  /** A context whose request carries `body` — `skipIf` reads it raw (guards run before pipes). */
  const contextWith = (handler: object, body: unknown): ExecutionContext =>
    ({
      getHandler: () => handler,
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => ({ body }) }),
    }) as unknown as ExecutionContext;

  beforeEach(async () => {
    checkoutSignup = namedThrottlers(
      await buildThrottlerOptions(configWithout(), makeHealth()),
    ).checkoutSignup;
  });

  it('allows five an hour, counted per client IP (no tracker of its own)', () => {
    expect(checkoutSignup).toMatchObject({ limit: 5, ttl: 60 * 60 * 1000 });
    expect(checkoutSignup.getTracker).toBeUndefined();
  });

  it('skips every route that did not opt in', () => {
    expect(checkoutSignup.skipIf?.(contextWith(() => undefined, {}))).toBe(true);
  });

  it('counts an "always" route on every request (the one-click account)', () => {
    const route = () => undefined;
    Reflect.defineMetadata(CHECKOUT_SIGNUP_THROTTLE_KEY, 'always', route);

    expect(checkoutSignup.skipIf?.(contextWith(route, {}))).toBe(false);
  });

  it('counts POST /orders only when the body asks for an account', () => {
    const route = () => undefined;
    Reflect.defineMetadata(CHECKOUT_SIGNUP_THROTTLE_KEY, 'createAccount', route);

    // Counted for ANY value that is not plainly absent or `false`. The guard
    // sees the raw body (guards run before pipes), so it must not try to
    // predict what validation will make of `"true"` or `1` — a value it
    // skipped and the pipe then accepted would be an uncounted account
    // (review of S5-API: `enableImplicitConversion` turns "true" into true).
    for (const createAccount of [true, 'true', 1, 'yes', 'false', 0, {}]) {
      expect(checkoutSignup.skipIf?.(contextWith(route, { contact: { createAccount } }))).toBe(
        false,
      );
    }
    // Only an absent or explicitly-false box creates no account; the order
    // route keeps its own 3/min guest limit for those.
    for (const body of [
      {},
      { contact: {} },
      { contact: { createAccount: false } },
      { contact: { createAccount: null } },
      null,
    ]) {
      expect(checkoutSignup.skipIf?.(contextWith(route, body))).toBe(true);
    }
  });
});

/**
 * The account tracker (TASK-588, corrected by TASK-598).
 *
 * These used to hand the tracker a `req.user`, which is the one shape the real
 * request never has: the throttler is a global guard and `JwtAuthGuard` is a route
 * guard, and Nest runs global guards first. So the cases below are written around
 * the AUTHORIZATION HEADER, which is what is actually present when this runs.
 */
describe('createReviewAuthorTracker (TASK-598)', () => {
  const jwt = new JwtService({ secret: TEST_JWT_SECRET });
  const track = createReviewAuthorTracker(authorFromAccessToken(jwt, TEST_JWT_SECRET));
  const bearer = (sub: string, secret = TEST_JWT_SECRET) => ({
    authorization: `Bearer ${jwt.sign({ sub, role: 'CUSTOMER' }, { secret })}`,
  });

  it('counts the token’s author, so a fresh address buys no fresh quota', async () => {
    // The failure this pins: both buckets keyed on the address, so one office
    // shared five an hour and a phone changing networks got five more each time.
    await expect(track({ headers: bearer('author-1'), ip: '203.0.113.7' })).resolves.toBe(
      'user:author-1',
    );
    await expect(track({ headers: bearer('author-1'), ip: '198.51.100.4' })).resolves.toBe(
      'user:author-1',
    );
  });

  it('never collapses two authors on one address into one bucket', async () => {
    const ip = '203.0.113.7';
    const first = await track({ headers: bearer('author-1'), ip });
    const second = await track({ headers: bearer('author-2'), ip });

    expect(first).toBe('user:author-1');
    expect(second).toBe('user:author-2');
  });

  it('still prefers req.user when some other guard has already set it', async () => {
    // Costs nothing and keeps this correct if the guard order ever changes.
    await expect(
      track({ user: { id: 'author-1' }, headers: bearer('author-2'), ip: '203.0.113.7' }),
    ).resolves.toBe('user:author-1');
  });

  it('VERIFIES the signature rather than trusting the payload', async () => {
    // Decoding without verifying would let a submitter mint a fresh `sub` — and a
    // fresh five an hour — per request: a worse limiter than the address one.
    await expect(
      track({ headers: bearer('forged', 'not-the-real-secret'), ip: '203.0.113.7' }),
    ).resolves.toBe('ip:203.0.113.7');
  });

  it('falls back to the address for a missing or malformed token — never to a constant', async () => {
    // A constant would put EVERY submitter into one five-an-hour bucket: the
    // shared-bucket bug of TASK-386, reintroduced at the single route this task
    // exists to protect. Degrading to per-IP keeps the cap honest, and the route's
    // own JwtAuthGuard turns these into 401 a moment later.
    const alice = await track({ ip: '203.0.113.7' });
    const bob = await track({
      headers: { authorization: 'Basic nope' },
      socket: { remoteAddress: '198.51.100.4' },
    });

    expect(alice).toBe('ip:203.0.113.7');
    expect(bob).toBe('ip:198.51.100.4');
  });

  it('refuses to invent a tracker when neither an author nor an address is known', async () => {
    await expect(track({})).rejects.toThrow(/tracker/i);
  });
});

// ─── TASK-624: the per-order-number lookup bucket ────────────────────────────

describe('order lookup is capped per ORDER NUMBER as well as per address (TASK-624)', () => {
  let options: ThrottlerModuleOptions;

  beforeEach(async () => {
    options = await buildThrottlerOptions(configWithout(), makeHealth());
  });

  it('registers a named bucket of ten an hour with a tracker of its own', () => {
    const throttlers = namedThrottlers(options);

    expect(throttlers.orderLookupNumber).toMatchObject({ limit: 10, ttl: 60 * 60 * 1000 });
    // Its own tracker: inheriting the guard's per-IP one would make it a second
    // copy of the per-IP cap, which is exactly what a botnet steps around.
    expect(typeof throttlers.orderLookupNumber.getTracker).toBe('function');
  });

  it('applies ONLY to the lookup route, and the review buckets stay off it', () => {
    const throttlers = namedThrottlers(options);
    const plain = () => undefined;
    const lookup = () => undefined;
    Reflect.defineMetadata(ORDER_LOOKUP_THROTTLE_KEY, true, lookup);

    // Without the gate, ten requests an hour would cap every route in the shop.
    expect(throttlers.orderLookupNumber.skipIf?.(contextFor(plain))).toBe(true);
    expect(throttlers.orderLookupNumber.skipIf?.(contextFor(lookup))).toBe(false);

    for (const name of ['reviewsAccount', 'reviewsIp']) {
      expect(throttlers[name].skipIf?.(contextFor(lookup))).toBe(true);
    }
  });
});

describe('createOrderNumberTracker (TASK-624)', () => {
  const fingerprint = orderNumberFingerprint(TEST_JWT_SECRET);
  const track = createOrderNumberTracker(fingerprint);

  it('counts the ORDER, so a fresh address buys no fresh quota', async () => {
    const first = await track({ body: { number: '94f5f971' }, ip: '203.0.113.7' });
    const second = await track({ body: { number: '94f5f971' }, ip: '198.51.100.4' });

    expect(first).toBe(second);
    expect(first).toMatch(/^order:[0-9a-f]{16}$/);
  });

  it('normalises the way the DTO does — guards run before pipes', async () => {
    // Three spellings of one order must be one bucket, or an attacker gets three.
    const spellings = ['#94F5F971', '94f5 f971', '№94F5F971 '];
    const trackers = await Promise.all(
      spellings.map((number) => track({ body: { number }, ip: '203.0.113.7' })),
    );

    expect(new Set(trackers).size).toBe(1);
    expect(trackers[0]).toBe(`order:${fingerprint('94f5f971')}`);
  });

  // TASK-2051: a sequential number can be walked, so it needs the per-target cap most.
  it('counts the human number as a target too, in every spelling', async () => {
    const spellings = ['10045', '#10045', '№ 10 045 '];
    const trackers = await Promise.all(
      spellings.map((number, index) => track({ body: { number }, ip: `203.0.113.${index}` })),
    );

    expect(new Set(trackers).size).toBe(1);
    expect(trackers[0]).toBe(`order:${fingerprint('10045')}`);
    expect(trackers[0]).not.toContain('10045');
  });

  it('gives a leading-zero spelling no bucket of its own for the same order', async () => {
    // It names no order (the service 404s it), so it must not be a second target key.
    await expect(track({ body: { number: '010045' }, ip: '203.0.113.7' })).resolves.toBe(
      'ip:203.0.113.7',
    );
  });

  it('gives two orders two buckets', async () => {
    const first = await track({ body: { number: '94f5f971' }, ip: '203.0.113.7' });
    const second = await track({ body: { number: '00000001' }, ip: '203.0.113.7' });

    expect(first).not.toBe(second);
  });

  it('never carries the raw number, and depends on the server secret', async () => {
    // The tracker IS what gets logged on a lockout. An unkeyed hash of a 2^32
    // input space would be reversible in minutes, so it is keyed.
    const tracker = await track({ body: { number: '94f5f971' }, ip: '203.0.113.7' });

    expect(tracker).not.toContain('94f5f971');
    expect(orderNumberFingerprint('another-secret')('94f5f971')).not.toBe(fingerprint('94f5f971'));
  });

  it('falls back to the address for a body that names no order — never to a constant', async () => {
    // A constant would let one garbage request from anyone lock the form for all.
    await expect(track({ body: { number: '94f' }, ip: '203.0.113.7' })).resolves.toBe(
      'ip:203.0.113.7',
    );
    await expect(track({ body: { number: 42 }, ip: '203.0.113.8' })).resolves.toBe(
      'ip:203.0.113.8',
    );
    await expect(track({ socket: { remoteAddress: '198.51.100.9' } })).resolves.toBe(
      'ip:198.51.100.9',
    );
  });

  it('refuses to invent a tracker when neither a number nor an address is known', async () => {
    await expect(track({ body: {} })).rejects.toThrow(/tracker/i);
  });
});

// ─── TASK-2051: the per-phone lookup bucket ──────────────────────────────────

describe('order lookup is capped per PHONE as well (TASK-2051)', () => {
  let throttlers: Record<string, ThrottlerOptions>;

  beforeEach(async () => {
    throttlers = namedThrottlers(await buildThrottlerOptions(configWithout(), makeHealth()));
  });

  it('registers a named bucket of ten an hour with a tracker of its own', () => {
    expect(throttlers.orderLookupPhone).toMatchObject({ limit: 10, ttl: 60 * 60 * 1000 });
    expect(typeof throttlers.orderLookupPhone.getTracker).toBe('function');
    // A tracker of its own, not the per-number one under a second name.
    expect(throttlers.orderLookupPhone.getTracker).not.toBe(
      throttlers.orderLookupNumber.getTracker,
    );
  });

  it('applies ONLY to the lookup route', () => {
    const plain = () => undefined;
    const lookup = () => undefined;
    Reflect.defineMetadata(ORDER_LOOKUP_THROTTLE_KEY, true, lookup);

    expect(throttlers.orderLookupPhone.skipIf?.(contextFor(plain))).toBe(true);
    expect(throttlers.orderLookupPhone.skipIf?.(contextFor(lookup))).toBe(false);
  });

  it('leaves the per-number bucket as it was', () => {
    expect(throttlers.orderLookupNumber).toMatchObject({ limit: 10, ttl: 60 * 60 * 1000 });
  });
});

describe('createOrderPhoneTracker (TASK-2051)', () => {
  const fingerprint = orderPhoneFingerprint(TEST_JWT_SECRET);
  const track = createOrderPhoneTracker(fingerprint);

  it('counts the PHONE, so a fresh address or a fresh order number buys no fresh quota', async () => {
    const first = await track({
      body: { number: '10001', phone: '0501112233' },
      ip: '203.0.113.7',
    });
    const second = await track({
      body: { number: '10002', phone: '0501112233' },
      ip: '198.51.100.4',
    });

    expect(first).toBe(second);
    expect(first).toMatch(/^phone:[0-9a-f]{16}$/);
  });

  it('normalises the way the service does — guards run before pipes', async () => {
    // Three spellings of one phone must be one bucket, or the walker gets three.
    const spellings = ['050 111 22 33', '+380501112233', '0501112233'];
    const trackers = await Promise.all(
      spellings.map((phone) => track({ body: { phone }, ip: '203.0.113.7' })),
    );

    expect(new Set(trackers).size).toBe(1);
    expect(trackers[0]).toBe(`phone:${fingerprint('380501112233')}`);
  });

  it('keeps one bucket for a spelling the DTO leaves alone but the service still matches', async () => {
    // `normalizePhone` skips a value that is not phone-shaped; `lookupOrders`
    // strips it to digits anyway, so it finds the same order.
    await expect(track({ body: { phone: 'tel:0501112233' }, ip: '203.0.113.7' })).resolves.toBe(
      `phone:${fingerprint('380501112233')}`,
    );
  });

  it('gives two phones two buckets', async () => {
    const first = await track({ body: { phone: '0501112233' }, ip: '203.0.113.7' });
    const second = await track({ body: { phone: '0501112234' }, ip: '203.0.113.7' });

    expect(first).not.toBe(second);
  });

  it('counts a foreign number too — an order may carry one', async () => {
    await expect(track({ body: { phone: '+48 123 456 789' }, ip: '203.0.113.7' })).resolves.toBe(
      `phone:${fingerprint('48123456789')}`,
    );
  });

  it('never shares a key with the per-number bucket for the same digits', async () => {
    // `380501112` is a possible human order number and the digits of a phone.
    const digits = '380501112';
    const numberFingerprint = orderNumberFingerprint(TEST_JWT_SECRET);
    const byNumber = await createOrderNumberTracker(numberFingerprint)({
      body: { number: digits },
      ip: '203.0.113.7',
    });
    const byPhone = await track({ body: { phone: digits }, ip: '203.0.113.7' });

    expect(byPhone).toMatch(/^phone:/);
    expect(byNumber).toMatch(/^order:/);
    expect(fingerprint(digits)).not.toBe(numberFingerprint(digits));
  });

  it('never carries the raw phone, and depends on the server secret', async () => {
    const tracker = await track({ body: { phone: '+380501112233' }, ip: '203.0.113.7' });

    expect(tracker).not.toContain('501112233');
    expect(orderPhoneFingerprint('another-secret')('380501112233')).not.toBe(
      fingerprint('380501112233'),
    );
  });

  it('falls back to the address for a body that names no phone — never to a constant', async () => {
    // A constant would let one garbage request from anyone lock the form for all.
    const cases: Array<[unknown, string]> = [
      ['', '203.0.113.1'],
      ['   ', '203.0.113.2'],
      ['abc', '203.0.113.3'],
      ['12345', '203.0.113.4'],
      ['1234567890123456', '203.0.113.5'],
      [380501112233, '203.0.113.6'],
      [undefined, '203.0.113.7'],
    ];
    for (const [phone, ip] of cases) {
      await expect(track({ body: { phone }, ip })).resolves.toBe(`ip:${ip}`);
    }
    await expect(track({ socket: { remoteAddress: '198.51.100.9' } })).resolves.toBe(
      'ip:198.51.100.9',
    );
  });

  it('refuses to invent a tracker when neither a phone nor an address is known', async () => {
    await expect(track({ body: {} })).rejects.toThrow(/tracker/i);
  });
});
