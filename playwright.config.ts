import { defineConfig, devices } from "@playwright/test";
// Shared with the warm-up globalSetup, which must hit the same servers.
import { ADMIN_PORT, API_PORT, CLIENT_PORT } from "./e2e/fixtures/ports";

/**
 * Playwright E2E config (TASK-105-D). Scaffolds the full-stack smoke suite:
 * boots the API (3001), the storefront (3000) and the admin panel (3002) via
 * `webServer`, then drives Chromium against them. A seeded test DB is required —
 * see `e2e/fixtures/seed-e2e.ts` (run as `globalSetup`).
 *
 * Two surfaces, two projects, because they have different origins and different
 * session requirements (TASK-405):
 *   - `chromium` — the storefront on 3000, anonymous by default.
 *   - `admin`    — the admin panel on 3002, each spec signing in for itself via
 *                  `loginAsAdmin` (see e2e/fixtures/admin-session.ts for why a
 *                  shared storageState cannot work here).
 *
 * Local run:
 *   1. Start Postgres (docker compose) and set DATABASE_URL.
 *   2. `npx prisma migrate deploy --config apps/store-api/prisma.config.ts`
 *   3. `npm run test:e2e:pw`
 *
 * CI runs this as a non-blocking job until the harness is proven stable.
 */
const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5432/store_test";

export default defineConfig({
  testDir: "./e2e",
  // One tsconfig for every loaded file (TASK-2527): its `paths` resolve the
  // `@/…` imports of the admin code admin-scenarios.spec.ts reads.
  tsconfig: "./e2e/tsconfig.json",
  fullyParallel: true,
  // Serial locally: parallel workers stampede the dev server's on-demand
  // compilation (page.goto times out cold) and share one Redis rate-limit
  // counter on auth endpoints (spurious 429s). CI builds decide themselves.
  workers: process.env.CI ? undefined : 1,
  // Dev-mode compiles can push a first navigation past the 30s default.
  timeout: 60_000,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  // Both run after `webServer` is up. The warm-up compiles every route a test
  // lands on right after a login, so a cold `next dev` compile cannot outlast a
  // 5-second expect (TASK-753 — the measurement is in warm-up.ts).
  globalSetup: ["./e2e/fixtures/seed-e2e.ts", "./e2e/fixtures/warm-up.ts"],

  use: {
    baseURL: `http://localhost:${CLIENT_PORT}`,
    trace: "on-first-retry",
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      // Storefront project: everything except the admin suite, which needs the
      // other origin and a staff session.
      testIgnore: ["admin-*.spec.ts"],
    },
    {
      // No `dependencies` / `storageState` setup project: the refresh cookie
      // this API issues is single-use (rotation + reuse detection), so a saved
      // session file is spent by the first context that opens it. Each admin
      // spec signs in for itself — `loginAsAdmin`, and the long comment on it.
      name: "admin",
      testMatch: "admin-*.spec.ts",
      use: {
        ...devices["Desktop Chrome"],
        baseURL: `http://localhost:${ADMIN_PORT}`,
      },
    },
  ],

  // Boot the API, storefront and admin panel before the suite.
  // `reuseExistingServer` lets a developer keep their own dev servers running
  // locally.
  webServer: [
    {
      // `start`, not `start:dev`: no file watcher under a running suite
      // (TASK-753). With `nest start --watch`, tsc's watcher sometimes fires
      // mid-run with no source change ("File change detected" → "Found 0
      // errors", nothing emitted). The Nest CLI treats every successful
      // compile as a reason to kill and respawn the app, so :3001 went
      // unanswered for ~12 s. A login landing in that window got
      // ERR_CONNECTION_REFUSED and stayed on /login. Seen in 2 of 5 cold runs.
      command: "npm run start -w apps/store-api",
      port: API_PORT,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        DATABASE_URL,
        NODE_ENV: "test",
        PORT: String(API_PORT),
        // The API defaults to allowing localhost:3000 alone, so without this the
        // admin panel's every XHR dies in CORS preflight and the admin specs
        // fail with an empty table rather than a useful error.
        CORS_ORIGINS: `http://localhost:${CLIENT_PORT},http://localhost:${ADMIN_PORT}`,
      },
    },
    {
      // `-p` is passed explicitly so `E2E_*_PORT` can move the stand; for the
      // admin it lands after the script's own `-p 3002`, and next takes the last.
      command: `npm run dev -w apps/store-client -- -p ${CLIENT_PORT}`,
      port: CLIENT_PORT,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: { NEXT_PUBLIC_API_URL: `http://localhost:${API_PORT}` },
    },
    {
      command: `npm run dev -w apps/store-admin -- -p ${ADMIN_PORT}`,
      port: ADMIN_PORT,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: { NEXT_PUBLIC_API_URL: `http://localhost:${API_PORT}` },
    },
  ],
});
