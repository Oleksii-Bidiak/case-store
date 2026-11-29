import 'reflect-metadata';
import { validateEnv } from './env.validation';

/**
 * The ISR-revalidation pair became mandatory in production (TASK-383), so every
 * fixture that expects a production config to VALIDATE has to carry it. Kept in
 * one place: each describe below is about one variable, and repeating unrelated
 * production requirements inline would bury what each test is actually asserting.
 */
const PROD_REVALIDATION = {
  REVALIDATE_SECRET: 'r'.repeat(32),
  STOREFRONT_REVALIDATE_URL: 'http://store-client:3000/api/revalidate',
};

/** Same idea for the admin-panel origin, required in production since TASK-674. */
const PROD_ADMIN_ORIGIN = { STORE_ADMIN_URL: 'https://admin.example.com' };

/**
 * Guards TASK-048 acceptance: the Sentry env vars are ALL optional, so the API
 * must boot (validation must pass) with no SENTRY_* configured, and must accept
 * them when present.
 */
describe('validateEnv — Sentry config is optional', () => {
  const baseConfig = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
  };

  it('validates successfully with no SENTRY_* variables set', () => {
    expect(() => validateEnv({ ...baseConfig })).not.toThrow();

    const result = validateEnv({ ...baseConfig });
    expect(result.SENTRY_DSN).toBeUndefined();
    expect(result.SENTRY_ENVIRONMENT).toBeUndefined();
    expect(result.SENTRY_TRACES_SAMPLE_RATE).toBeUndefined();
  });

  it('accepts a full valid Sentry configuration', () => {
    const result = validateEnv({
      ...baseConfig,
      SENTRY_DSN: 'https://examplePublicKey@o0.ingest.sentry.io/0',
      SENTRY_ENVIRONMENT: 'production',
      SENTRY_TRACES_SAMPLE_RATE: '0.2',
    });

    expect(result.SENTRY_DSN).toBe('https://examplePublicKey@o0.ingest.sentry.io/0');
    expect(result.SENTRY_ENVIRONMENT).toBe('production');
    expect(result.SENTRY_TRACES_SAMPLE_RATE).toBe(0.2);
  });

  it('rejects a traces sample rate outside the 0..1 range', () => {
    expect(() => validateEnv({ ...baseConfig, SENTRY_TRACES_SAMPLE_RATE: '5' })).toThrow(
      /environment configuration/i,
    );
  });
});

/**
 * The two JWT signing secrets must be DIFFERENT: an access token would otherwise
 * verify as a refresh token (and vice versa), so a leaked short-lived access
 * token could be replayed against `POST /api/auth/refresh` to mint new sessions.
 * `.env.production.example` already demands distinct values — validation now
 * enforces it at boot.
 */
describe('validateEnv — JWT secrets must differ', () => {
  const secret = 'a'.repeat(32);

  const config = (overrides: Record<string, unknown> = {}) => ({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: secret,
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    ...overrides,
  });

  it('accepts distinct JWT secrets', () => {
    expect(() => validateEnv(config())).not.toThrow();
  });

  it('rejects identical JWT_SECRET and JWT_REFRESH_SECRET', () => {
    expect(() => validateEnv(config({ JWT_REFRESH_SECRET: secret }))).toThrow(
      /JWT_SECRET and JWT_REFRESH_SECRET must be different/i,
    );
  });
});

/**
 * CSRF_SECRET is the HMAC key signing the double-submit token. It stays optional
 * in development (CsrfService falls back to a weak built-in secret) but is
 * REQUIRED — and at least 32 characters — in production, where a known signing
 * key lets an attacker forge a valid CSRF token.
 */
describe('validateEnv — CSRF_SECRET is required in production', () => {
  const base = {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
  };

  it('boots in development without CSRF_SECRET', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'development' })).not.toThrow();
  });

  it('fails fast in production when CSRF_SECRET is missing', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(/CSRF_SECRET/i);
  });

  it('fails fast in production when CSRF_SECRET is too short', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', CSRF_SECRET: 'short' })).toThrow(
      /CSRF_SECRET/i,
    );
  });

  it('accepts a 32+ character CSRF_SECRET in production', () => {
    expect(() =>
      validateEnv({
        ...base,
        ...PROD_REVALIDATION,
        ...PROD_ADMIN_ORIGIN,
        NODE_ENV: 'production',
        CSRF_SECRET: 'c'.repeat(32),
        CORS_ORIGINS: 'https://shop.example.com',
        STORE_CLIENT_URL: 'https://shop.example.com',
      }),
    ).not.toThrow();
  });

  it('still rejects a too-short CSRF_SECRET outside production', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'development', CSRF_SECRET: 'short' })).toThrow(
      /CSRF_SECRET/i,
    );
  });
});

describe('validateEnv — CORS_ORIGINS must be a well-formed origin list', () => {
  const prod = {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    CSRF_SECRET: 'c'.repeat(32),
    STORE_CLIENT_URL: 'https://shop.example.com',
    ...PROD_REVALIDATION,
    ...PROD_ADMIN_ORIGIN,
    NODE_ENV: 'production',
  };

  it('boots in development without CORS_ORIGINS', () => {
    expect(() => validateEnv({ ...prod, NODE_ENV: 'development' })).not.toThrow();
  });

  // Unset in production used to fall back to http://localhost:3000 in main.ts —
  // the API booted "healthy" and every request from the real storefront failed in
  // the customer's browser with an opaque CORS error.
  it('fails fast in production when CORS_ORIGINS is missing', () => {
    expect(() => validateEnv(prod)).toThrow(/CORS_ORIGINS/i);
  });

  it('accepts a comma-separated list of exact origins', () => {
    expect(() =>
      validateEnv({
        ...prod,
        CORS_ORIGINS: 'https://shop.example.com,https://admin.shop.example.com',
      }),
    ).not.toThrow();
  });

  it('accepts an origin with an explicit port', () => {
    expect(() => validateEnv({ ...prod, CORS_ORIGINS: 'http://localhost:3000' })).not.toThrow();
  });

  // A browser matches the Origin header byte-for-byte, so a single trailing
  // slash makes the entry match nothing at all — and it does so silently.
  it.each([
    ['a trailing slash', 'https://shop.example.com/'],
    ['a path', 'https://shop.example.com/store'],
    ['a missing scheme', 'shop.example.com'],
    ['an empty list', ''],
    ['one bad entry among good ones', 'https://shop.example.com,https://admin.example.com/'],
  ])('rejects %s', (_label, value) => {
    expect(() => validateEnv({ ...prod, CORS_ORIGINS: value })).toThrow(/CORS_ORIGINS/i);
  });

  it('rejects a malformed value outside production too', () => {
    expect(() =>
      validateEnv({
        ...prod,
        NODE_ENV: 'development',
        CORS_ORIGINS: 'https://shop.example.com/',
      }),
    ).toThrow(/CORS_ORIGINS/i);
  });
});

/**
 * STORE_CLIENT_URL is the storefront origin the API redirects people back to:
 * the Google-OAuth callback, and the "reset your password" link in the email.
 *
 * It was read with a `http://localhost:3000` default and set by NOTHING — not
 * docker-compose.prod.yml, not `.env.production.example`, not this class. In
 * production that meant both journeys pointed at a machine that does not exist,
 * while the API booted, answered /health and looked entirely healthy. A default
 * is what makes that invisible; requiring the value in production is what makes
 * it impossible (TASK-324).
 */
describe('validateEnv — STORE_CLIENT_URL is required in production', () => {
  const base = {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    CSRF_SECRET: 'c'.repeat(32),
    CORS_ORIGINS: 'https://shop.example.com',
    ...PROD_REVALIDATION,
    ...PROD_ADMIN_ORIGIN,
  };

  it('boots in development without STORE_CLIENT_URL', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'development' })).not.toThrow();
  });

  it('fails fast in production when STORE_CLIENT_URL is missing', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(/STORE_CLIENT_URL/i);
  });

  it('accepts an exact origin in production', () => {
    const result = validateEnv({
      ...base,
      NODE_ENV: 'production',
      STORE_CLIENT_URL: 'https://shop.example.com',
    });
    expect(result.STORE_CLIENT_URL).toBe('https://shop.example.com');
  });

  it('accepts an origin with an explicit port', () => {
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'development', STORE_CLIENT_URL: 'http://localhost:3000' }),
    ).not.toThrow();
  });

  // The value is concatenated with a path (`${origin}/login?oauthError=1`), so a
  // trailing slash yields `//login` and a path prefix yields a URL nobody serves.
  it.each([
    ['a trailing slash', 'https://shop.example.com/'],
    ['a path', 'https://shop.example.com/store'],
    ['a missing scheme', 'shop.example.com'],
    ['a comma-separated list', 'https://shop.example.com,https://admin.example.com'],
  ])('rejects %s', (_label, value) => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', STORE_CLIENT_URL: value })).toThrow(
      /STORE_CLIENT_URL/i,
    );
  });

  // Outside production it stays optional, but a value that IS set must be valid —
  // otherwise a typo would only be discovered on the production deploy.
  it('rejects a malformed value outside production too', () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: 'development',
        STORE_CLIENT_URL: 'https://shop.example.com/',
      }),
    ).toThrow(/STORE_CLIENT_URL/i);
  });
});

/**
 * STORE_ADMIN_URL is the admin-panel origin a notification links into (TASK-674,
 * first reader TASK-677). Same contract as STORE_CLIENT_URL, for the same reason:
 * a link built from a missing or mistyped origin points nowhere and nothing at
 * start-up would notice.
 */
describe('validateEnv — STORE_ADMIN_URL is required in production', () => {
  const base = {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    CSRF_SECRET: 'c'.repeat(32),
    CORS_ORIGINS: 'https://shop.example.com',
    STORE_CLIENT_URL: 'https://shop.example.com',
    ...PROD_REVALIDATION,
  };

  it('boots in development without STORE_ADMIN_URL', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'development' })).not.toThrow();
  });

  it('fails fast in production when STORE_ADMIN_URL is missing', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(/STORE_ADMIN_URL/i);
  });

  it('accepts an exact origin in production', () => {
    const result = validateEnv({
      ...base,
      NODE_ENV: 'production',
      STORE_ADMIN_URL: 'https://admin.example.com',
    });
    expect(result.STORE_ADMIN_URL).toBe('https://admin.example.com');
  });

  it.each([
    ['a trailing slash', 'https://admin.example.com/'],
    ['a path', 'https://example.com/admin'],
    ['a missing scheme', 'admin.example.com'],
  ])('rejects %s', (_label, value) => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', STORE_ADMIN_URL: value })).toThrow(
      /STORE_ADMIN_URL/i,
    );
  });

  it('rejects a malformed value outside production too', () => {
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'development', STORE_ADMIN_URL: 'http://localhost:3002/' }),
    ).toThrow(/STORE_ADMIN_URL/i);
  });
});

describe('validateEnv — TELEGRAM_BOT_TOKEN is optional', () => {
  const base = {
    NODE_ENV: 'development',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
  };

  it('boots without it — the channel then reports itself unconfigured', () => {
    expect(() => validateEnv({ ...base })).not.toThrow();
  });

  it('accepts the empty string compose produces for an unset `${TELEGRAM_BOT_TOKEN:-}`', () => {
    expect(() => validateEnv({ ...base, TELEGRAM_BOT_TOKEN: '' })).not.toThrow();
  });

  it('accepts a token', () => {
    const result = validateEnv({ ...base, TELEGRAM_BOT_TOKEN: '123456:ABC-test' });
    expect(result.TELEGRAM_BOT_TOKEN).toBe('123456:ABC-test');
  });
});

/**
 * REVALIDATE_SECRET / STOREFRONT_REVALIDATE_URL are how an admin edit reaches the
 * storefront's ISR cache. Missing them does not break anything visibly: the stack
 * boots, every container is healthy, and content just surfaces 0–60 minutes late
 * when the ISR timer happens to expire. That is precisely how a demo server ran
 * with revalidation dead while it read as "the feature does not work" (TASK-383).
 *
 * docker-compose.prod.yml has promised ">=32 chars, identical for store-api and
 * store-client" in its error text since TASK-270 while nothing checked it, and
 * the throwaway-demo runbook never listed the variable at all. Refusing to boot
 * is the only signal this class of bug produces.
 */
describe('validateEnv — ISR revalidation is required in production', () => {
  const base = {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    CSRF_SECRET: 'c'.repeat(32),
    CORS_ORIGINS: 'https://shop.example.com',
    STORE_CLIENT_URL: 'https://shop.example.com',
    ...PROD_ADMIN_ORIGIN,
  };

  it('boots in development with neither variable set', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'development' })).not.toThrow();
  });

  it('fails fast in production when REVALIDATE_SECRET is missing', () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: 'production',
        STOREFRONT_REVALIDATE_URL: PROD_REVALIDATION.STOREFRONT_REVALIDATE_URL,
      }),
    ).toThrow(/REVALIDATE_SECRET/i);
  });

  it('fails fast in production when STOREFRONT_REVALIDATE_URL is missing', () => {
    expect(() =>
      validateEnv({
        ...base,
        NODE_ENV: 'production',
        REVALIDATE_SECRET: PROD_REVALIDATION.REVALIDATE_SECRET,
      }),
    ).toThrow(/STOREFRONT_REVALIDATE_URL/i);
  });

  it('rejects a secret shorter than 32 characters', () => {
    expect(() =>
      validateEnv({
        ...base,
        ...PROD_REVALIDATION,
        NODE_ENV: 'production',
        REVALIDATE_SECRET: 'short',
      }),
    ).toThrow(/REVALIDATE_SECRET/i);
  });

  it('accepts the compose defaults in production', () => {
    const result = validateEnv({ ...base, ...PROD_REVALIDATION, NODE_ENV: 'production' });
    expect(result.STOREFRONT_REVALIDATE_URL).toBe('http://store-client:3000/api/revalidate');
  });

  // A bare hostname or a path-only value reaches `fetch` and throws at the first
  // admin write — long after the deploy that introduced it.
  it.each([
    ['a bare host', 'store-client:3000/api/revalidate'],
    ['a path only', '/api/revalidate'],
  ])('rejects %s as the storefront URL', (_label, value) => {
    expect(() =>
      validateEnv({
        ...base,
        ...PROD_REVALIDATION,
        NODE_ENV: 'production',
        STOREFRONT_REVALIDATE_URL: value,
      }),
    ).toThrow(/STOREFRONT_REVALIDATE_URL/i);
  });

  // Outside production both stay optional, but a value that IS set must be valid —
  // otherwise a staging typo is only discovered on the production deploy.
  it('rejects a too-short secret outside production too', () => {
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'development', REVALIDATE_SECRET: 'short' }),
    ).toThrow(/REVALIDATE_SECRET/i);
  });
});

/**
 * TASK-395. `docker-compose.prod.yml` passes `${TOTP_ENCRYPTION_KEY:-}`, so the
 * container never sees this variable as absent — it sees an empty string. Under
 * `@IsOptional()` (which skips only null/undefined) that empty value reached
 * `@MinLength(32)` and took the API down on boot, in a restart loop, for a
 * feature nothing reads yet. These tests pin the distinction the fix rests on:
 * empty means "not configured", a short non-empty value is still a real mistake.
 */
describe('validateEnv — TOTP_ENCRYPTION_KEY treats empty as unset', () => {
  // A config that is otherwise VALID in production, so a failure here can only
  // be about TOTP_ENCRYPTION_KEY and never about a missing neighbour.
  const base = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    CSRF_SECRET: 'c'.repeat(32),
    CORS_ORIGINS: 'https://shop.example.com',
    STORE_CLIENT_URL: 'https://shop.example.com',
    ...PROD_REVALIDATION,
    ...PROD_ADMIN_ORIGIN,
  };

  it('is a valid production config to begin with', () => {
    expect(() => validateEnv({ ...base })).not.toThrow();
  });

  // The exact shape compose produces for an operator who never set it:
  // `${TOTP_ENCRYPTION_KEY:-}` yields an empty string, not an absent key.
  it('accepts an empty string in production', () => {
    expect(() => validateEnv({ ...base, TOTP_ENCRYPTION_KEY: '' })).not.toThrow();
  });

  it('still rejects a value that was set but is too short', () => {
    expect(() => validateEnv({ ...base, TOTP_ENCRYPTION_KEY: 'short' })).toThrow(
      /TOTP_ENCRYPTION_KEY/i,
    );
  });

  it('accepts a proper 32-character key', () => {
    const key = 't'.repeat(32);
    expect(validateEnv({ ...base, TOTP_ENCRYPTION_KEY: key }).TOTP_ENCRYPTION_KEY).toBe(key);
  });
});

/**
 * TASK-2647. Same compose shape as TOTP_ENCRYPTION_KEY above (`${MAIL_REPLY_TO:-}`
 * → ""), so empty must mean "no Reply-To" rather than a boot failure; a value
 * someone did set must be an address, or every reply would go nowhere.
 */
describe('validateEnv — MAIL_REPLY_TO', () => {
  const base = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
    CSRF_SECRET: 'c'.repeat(32),
    CORS_ORIGINS: 'https://shop.example.com',
    STORE_CLIENT_URL: 'https://shop.example.com',
    ...PROD_REVALIDATION,
    ...PROD_ADMIN_ORIGIN,
  };

  it.each([
    ['absent', undefined],
    ['empty', ''],
    ['blank', '  '],
  ])('accepts it %s', (_label, value) => {
    expect(() => validateEnv({ ...base, MAIL_REPLY_TO: value })).not.toThrow();
  });

  it('accepts an address', () => {
    expect(validateEnv({ ...base, MAIL_REPLY_TO: 'orders@client.example' }).MAIL_REPLY_TO).toBe(
      'orders@client.example',
    );
  });

  it('rejects a value that is not an address', () => {
    expect(() => validateEnv({ ...base, MAIL_REPLY_TO: 'orders.client.example' })).toThrow(
      /MAIL_REPLY_TO/,
    );
  });

  // The value goes into a mail header: exactly one bare address, nothing that
  // could add a recipient or a header line. Pinned so an `@IsEmail` option
  // change (e.g. allowing display names) cannot loosen it silently.
  it.each([
    ['a list of addresses', 'orders@client.example, boss@client.example'],
    ['a header injection', 'orders@client.example\r\nBcc: x@evil.example'],
    ['a display name', 'Shop <orders@client.example>'],
    ['surrounding spaces', ' orders@client.example '],
  ])('rejects %s', (_label, value) => {
    expect(() => validateEnv({ ...base, MAIL_REPLY_TO: value })).toThrow(/MAIL_REPLY_TO/);
  });
});

/**
 * TASK-758 — the API image-host allow-list for rich text. It mirrors the
 * storefront's NEXT_PUBLIC_IMAGE_HOSTS (compose passes that same value), so it
 * takes the same shape: bare hostnames, comma-separated. A scheme or a wildcard
 * is refused at start-up rather than silently matching nothing.
 */
describe('validateEnv — IMAGE_HOSTS is a bare hostname list', () => {
  const base = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
  };

  it('is optional', () => {
    expect(validateEnv({ ...base }).IMAGE_HOSTS).toBeUndefined();
  });

  // compose writes `${NEXT_PUBLIC_IMAGE_HOSTS:-}`: an empty string, not an absent key.
  it('accepts an empty string', () => {
    expect(() => validateEnv({ ...base, IMAGE_HOSTS: '' })).not.toThrow();
  });

  it('accepts a comma-separated list of bare hostnames', () => {
    const hosts = 'cdn.mystore.ua, images.brand.com';
    expect(validateEnv({ ...base, IMAGE_HOSTS: hosts }).IMAGE_HOSTS).toBe(hosts);
  });

  it.each([
    ['a scheme', 'https://cdn.mystore.ua'],
    ['a path', 'cdn.mystore.ua/images'],
    ['a port', 'cdn.mystore.ua:8443'],
    ['a wildcard', '*.mystore.ua'],
  ])('rejects %s', (_what, value) => {
    expect(() => validateEnv({ ...base, IMAGE_HOSTS: value })).toThrow(/IMAGE_HOSTS/);
  });
});

/**
 * TASK-790: every *_EXPIRATION is `<integer><s|m|h|d>` or the API refuses to
 * start. A bare "60" used to boot and was silently read as seven days.
 */
describe('validateEnv — durations must carry a unit', () => {
  const baseConfig = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
  };

  const names = [
    'JWT_EXPIRATION',
    'JWT_REFRESH_EXPIRATION',
    'PASSWORD_RESET_TOKEN_EXPIRATION',
    'EMAIL_VERIFICATION_TOKEN_EXPIRATION',
  ];

  it.each(names)('accepts "15m" for %s', (name) => {
    expect(() => validateEnv({ ...baseConfig, [name]: '15m' })).not.toThrow();
  });

  it.each(names)('accepts %s left unset (the service default applies)', (name) => {
    const result = validateEnv({ ...baseConfig });
    expect((result as unknown as Record<string, unknown>)[name]).toBeUndefined();
  });

  it.each(names)('refuses a bare "60" for %s, naming the variable', (name) => {
    expect(() => validateEnv({ ...baseConfig, [name]: '60' })).toThrow(
      new RegExp(`${name} must be a whole number followed by a unit`),
    );
  });

  it.each(['1w', '15 m', '1.5h', 'h', '', '-1d', '7days'])(
    'refuses %p for JWT_REFRESH_EXPIRATION',
    (value) => {
      expect(() => validateEnv({ ...baseConfig, JWT_REFRESH_EXPIRATION: value })).toThrow(
        /JWT_REFRESH_EXPIRATION must be a whole number/,
      );
    },
  );
});

/**
 * TASK-627: what the reservation deadline does. Two values and only two — a typo
 * must fail the boot, not quietly fall back to one behaviour or the other.
 */
describe('validateEnv — ORDER_RESERVATION_EXPIRY', () => {
  const baseConfig = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    JWT_SECRET: 'a'.repeat(32),
    JWT_REFRESH_SECRET: 'b'.repeat(32),
  };

  it('is optional — unset keeps the cancel behaviour', () => {
    expect(() => validateEnv({ ...baseConfig })).not.toThrow();
  });

  it.each(['cancel', 'release'])('accepts %p', (value) => {
    expect(() => validateEnv({ ...baseConfig, ORDER_RESERVATION_EXPIRY: value })).not.toThrow();
  });

  it.each(['Release', 'keep', 'true'])('refuses %p, naming the variable', (value) => {
    expect(() => validateEnv({ ...baseConfig, ORDER_RESERVATION_EXPIRY: value })).toThrow(
      /ORDER_RESERVATION_EXPIRY/,
    );
  });
});
