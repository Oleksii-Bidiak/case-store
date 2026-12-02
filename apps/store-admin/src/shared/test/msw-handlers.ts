import { http, HttpResponse } from "msw";
import {
  brandReport,
  categoryReport,
  funnelReport,
  moneyFlowReport,
  productsReport,
  registrationsReport,
  salesReport,
} from "./analytics-report-fixtures";

/** The launch checklist steps (TASK-2528), as the API names them. */
export interface LaunchChecklistStepsFixture {
  contacts: boolean;
  storeIdentity: boolean;
  legalPages: boolean;
  delivery: boolean;
  category: boolean;
  product: boolean;
  firstOrder: boolean;
  secondStaff: boolean;
}

/** Default: shown, contacts / delivery / category done, the rest still open. */
export function makeLaunchChecklist(
  overrides: {
    hidden?: boolean;
    steps?: Partial<LaunchChecklistStepsFixture>;
  } = {},
) {
  return {
    hidden: overrides.hidden ?? false,
    steps: {
      contacts: true,
      storeIdentity: false,
      legalPages: false,
      delivery: true,
      category: true,
      product: false,
      firstOrder: false,
      secondStaff: false,
      ...overrides.steps,
    },
  };
}

/**
 * Default MSW handlers for store-admin component tests. Patterns use a leading
 * `*` so the origin (NEXT_PUBLIC_API_URL, default http://localhost:3001) is
 * absorbed. Return the `{ data, meta? }` envelope shape the real API emits;
 * override per-test with `server.use(...)`.
 */
export const handlers = [
  // Admin product list — empty page by default.
  http.get("*/api/admin/products", () =>
    HttpResponse.json({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    }),
  ),

  // Storefront traffic (TASK-380) — "not configured" by default, which is the
  // state of any deployment that has not wired up analytics yet.
  http.get("*/api/admin/analytics/traffic", () =>
    HttpResponse.json({
      data: {
        configured: false,
        available: false,
        rangeDays: 7,
        pageviews: null,
        visitors: null,
        visits: null,
        bounceRate: null,
        avgVisitSeconds: null,
        previousVisitors: null,
      },
    }),
  ),

  // The /analytics reports (TASK-692) — the owner's view of a 30-day period
  // (money included). /analytics reads the period bar's label off the
  // registrations report. Categories honour `parentId`, products `limit`, like
  // the API. Override per-test (the fixtures have no-revenue variants).
  http.get("*/api/admin/analytics/reports/sales", () =>
    HttpResponse.json({ data: salesReport() }),
  ),
  http.get("*/api/admin/analytics/reports/categories", ({ request }) =>
    HttpResponse.json({
      data: categoryReport(new URL(request.url).searchParams.get("parentId")),
    }),
  ),
  http.get("*/api/admin/analytics/reports/brands", () =>
    HttpResponse.json({ data: brandReport() }),
  ),
  http.get("*/api/admin/analytics/reports/products", ({ request }) =>
    HttpResponse.json({
      data: productsReport(
        Number(new URL(request.url).searchParams.get("limit") ?? 10),
      ),
    }),
  ),
  http.get("*/api/admin/analytics/reports/funnel", () =>
    HttpResponse.json({ data: funnelReport() }),
  ),
  http.get("*/api/admin/analytics/reports/registrations", () =>
    HttpResponse.json({ data: registrationsReport() }),
  ),
  // TASK-2395: «Рух коштів» — the summary, and an empty register.
  http.get("*/api/admin/analytics/reports/money-flow", () =>
    HttpResponse.json({ data: moneyFlowReport() }),
  ),
  http.get("*/api/admin/analytics/reports/money-flow/entries", () =>
    HttpResponse.json({
      data: [],
      meta: { total: 0, page: 1, limit: 50, totalPages: 0 },
    }),
  ),

  // Needs-action counters (TASK-248, +pendingOver48h TASK-251) — all-clear by
  // default; override per-test.
  http.get("*/api/admin/dashboard/needs-action", () =>
    HttpResponse.json({
      data: {
        newOrders: 0,
        pendingReviews: 0,
        unpaidInTransit: 0,
        failedMails: 0,
        // TASK-1090: FAILED Telegram rows, counted apart from mail.
        failedTelegram: 0,
        pendingOver48h: 0,
        // TASK-446: the 6th counter. It has to be in the DEFAULT payload — MSW
        // runs with `onUnhandledRequest: "error"` and several suites mount
        // NeedsActionWidget incidentally, so a counter missing here renders as
        // `undefined` in every one of them instead of failing in just this one.
        ratingAbuse: 0,
        // TASK-601: what `ratingAbuse` counted, by name — empty when it is 0.
        ratingAbuseSignals: { productIds: [], createdIps: [] },
        // TASK-470: the 7th counter, in the default payload for the same reason.
        unavailableItems: 0,
        // TASK-352: «Оплачено після скасування».
        paidAfterCancel: 0,
      },
    }),
  ),

  // Order status-history timeline (TASK-251) — empty by default so any test that
  // mounts OrderDetailView (which self-fetches the timeline) stays off
  // onUnhandledRequest. The order-timeline test overrides this per-case.
  http.get("*/api/admin/orders/:orderId/history", () =>
    HttpResponse.json({ data: [] }),
  ),

  // Legal next statuses + the optimistic-lock token (TASK-332). The status
  // picker is now server-driven, so ANY test that mounts OrderDetailView needs
  // this. The default is the real PENDING row of `order-state-machine.ts` rather
  // than "every status": a fixture that offers illegal moves would let a
  // regression to the old guess-everything behaviour pass unnoticed. Override
  // per-test for other source statuses.
  http.get("*/api/admin/orders/:orderId/allowed-transitions", () =>
    HttpResponse.json({
      data: {
        current: "PENDING",
        allowed: [
          "CONFIRMED",
          "PROCESSING",
          "SHIPPED",
          "DELIVERED",
          "CANCELLED",
        ],
        updatedAt: "2026-06-01T10:00:00.000Z",
      },
    }),
  ),

  // The order's money (R2, TASK-2047) — the «Оплата» block reads it, so every
  // test that mounts OrderDetailView needs an answer here. Default: an unpaid
  // 29,99 ₴ cash-on-delivery Nova Poshta order, nothing in the journal — the
  // `makeOrder` fixtures of the card tests. Override per-test.
  http.get("*/api/admin/orders/:orderId/money", ({ params }) =>
    HttpResponse.json({
      data: {
        orderId: params.orderId,
        orderStatus: "PENDING",
        paymentStatus: "PENDING",
        paymentMethod: "ON_DELIVERY",
        deliveryMethod: "NOVA_POSHTA",
        updatedAt: "2026-06-01T10:00:00.000Z",
        totals: {
          totalKop: 2999,
          paidKop: 0,
          refundedKop: 0,
          returnCreditKop: 0,
          balanceKop: 2999,
        },
        entries: [],
        allowedInKinds: ["COD_NOVA_POSHTA", "BANK_TRANSFER"],
        refundablePayments: null,
        outWithoutReturnMaxKop: 0,
        returns: [],
      },
    }),
  ),

  // Unread (NEW) contact-message count for the nav «Повідомлення» badge — none
  // by default; both AdminNavList mount points (sidebar + drawer) read it, so a
  // shared stub keeps every shell test off onUnhandledRequest. Override per-test.
  http.get("*/api/contact/admin/unread-count", () =>
    HttpResponse.json({ data: { unread: 0 } }),
  ),

  // Admin order list — empty page by default; tolerates any `status` CSV so the
  // lifecycle tabs (TASK-250) never hit onUnhandledRequest. Override per-test.
  http.get("*/api/admin/orders", () =>
    HttpResponse.json({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    }),
  ),

  // Per-method counts for the order registry's «Спосіб доставки» filter
  // (TASK-648) — asked whenever «Фільтри» opens, so every suite that opens the
  // sheet stays off onUnhandledRequest. Zeros by default; override per-test.
  http.get("*/api/admin/orders/facets", () =>
    HttpResponse.json({
      data: {
        deliveryMethod: { NOVA_POSHTA: 0, PICKUP: 0, COURIER: 0, OTHER: 0 },
      },
    }),
  ),

  // Delivery settings (TASK-648) — the order registry and the order card read
  // the courier's free-from threshold from here for any session with
  // `settings:delivery`. Courier off and no threshold by default, so a cost-0
  // courier row reads plain «безкоштовно»; override per-test.
  http.get("*/api/admin/delivery-settings", () =>
    HttpResponse.json({
      data: {
        senderCityRef: null,
        senderCityName: null,
        senderWarehouseRef: null,
        defaultWeightKg: 1,
        npEnabled: true,
        pickupEnabled: false,
        courierEnabled: false,
        otherEnabled: true,
        courierCityName: null,
        courierPrice: "0",
        courierFreeFrom: null,
        updatedAt: "2026-10-01T00:00:00.000Z",
      },
    }),
  ),

  // What the shop offers (public; TASK-1973) — the phone order and the order
  // card's delivery edit read the enabled methods, the active points and the
  // payment matrix from here. NP, pickup (one point) and OTHER on, the courier
  // off — as in production. Override per-test.
  http.get("*/api/delivery/methods", () =>
    HttpResponse.json({
      data: {
        methods: ["NOVA_POSHTA", "PICKUP", "OTHER"],
        courier: { price: "0.00", freeFrom: null, cityName: null },
        pickupPoints: [
          {
            id: "6f1c1f4e-6d8c-4c86-9d57-2a3f5f0c9a11",
            name: "Магазин на Хрещатику",
            city: "Київ",
            address: "вул. Хрещатик, 1",
            phone: "+380441234567",
            workingHours: "Пн–Пт 10:00–19:00",
            mapUrl: "https://maps.example.com/p/1",
          },
        ],
        paymentMatrix: {
          NOVA_POSHTA: ["ON_DELIVERY", "ONLINE", "INSTALLMENTS"],
          PICKUP: ["ON_DELIVERY", "ONLINE", "INSTALLMENTS"],
          COURIER: ["ON_DELIVERY", "ONLINE", "INSTALLMENTS"],
          OTHER: ["ON_DELIVERY"],
        },
      },
    }),
  ),

  // Admin returns queue — empty by default. Since TASK-613 the dashboard's
  // «Нові заявки на повернення» tile reads `meta.total` of
  // `?status=REQUESTED&limit=1` from here for any session with `returns:read`,
  // and the widget is mounted incidentally by dashboard suites. Override per-test.
  http.get("*/api/admin/returns", () =>
    HttpResponse.json({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    }),
  ),

  // Admin review moderation queue — empty by default. Since TASK-722 the nav's
  // «Відгуки» badge reads `meta.total` of `?status=pending&limit=1` from here
  // (instead of the analytics-only needs-action endpoint), and the nav is
  // mounted by every shell test. Override per-test.
  http.get("*/api/admin/reviews", () =>
    HttpResponse.json({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    }),
  ),

  // Content-map count sources (TASK-264) — each of the four list endpoints the
  // /content-map widget fetches returns an empty collection by default so any
  // shell/nav test that mounts near it stays off onUnhandledRequest. The
  // content-map view test overrides these per-case with real counts.
  http.get("*/api/admin/banners", () => HttpResponse.json({ data: [] })),
  http.get("*/api/admin/faq", () => HttpResponse.json({ data: [] })),
  http.get("*/api/admin/pages", () =>
    HttpResponse.json({
      data: [],
      meta: { total: 0, page: 1, limit: 1, totalPages: 0 },
    }),
  ),
  http.get("*/api/admin/blog/posts", () =>
    HttpResponse.json({
      data: [],
      meta: { total: 0, page: 1, limit: 1, totalPages: 0 },
    }),
  ),

  // Global SEO settings singleton (plan 116) — the SERP-preview under the
  // product/category/page meta fields (TASK-268) fetches it for tier-2 defaults
  // + the title template. Zero-config defaults by default; override per-test.
  http.get("*/api/seo-settings", () =>
    HttpResponse.json({
      data: {
        id: "00000000-0000-0000-0000-000000000002",
        defaultMetaTitle: null,
        defaultMetaDescription: null,
        titleTemplate: null,
        defaultOgImage: null,
        // TASK-299: the admin shell's brand mark reads this on every page.
        logoUrl: null,
        noindexSite: false,
        llmsTxtSummary: null,
        additionalSameAsLinks: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    }),
  ),

  // SEO-health checklist counts (TASK-269) — all-zero by default so any test
  // that mounts SeoSettingsView stays off onUnhandledRequest; the health-section
  // test overrides this per-case with real counts.
  http.get("*/api/admin/seo-settings/health", () =>
    HttpResponse.json({
      data: {
        productsMissingMetaTitle: 0,
        productsTotal: 0,
        categoriesMissingMetaTitle: 0,
        categoriesTotal: 0,
        pagesMissingMetaTitle: 0,
        pagesTotal: 0,
        pagesMissingMetaDescription: 0,
        pagesThinContent: 0,
      },
    }),
  ),

  // Admin category tree (TASK-291) — the complete, uncapped tree that feeds the
  // treegrid, the category form's parent <Select> and the "Перемістити до…"
  // dialog. Empty by default so any incidental mount stays off
  // onUnhandledRequest; the category suites override it per-case.
  http.get("*/api/categories/admin/tree", () =>
    HttpResponse.json({ data: [] }),
  ),
  // Public category tree + product list — the banner LinkPicker's sources
  // (wave 198, TASK-1073). Empty by default; the picker suites override them.
  http.get("*/api/categories/tree", () => HttpResponse.json({ data: [] })),
  // Public carousels — the carousel form's «Зараз на сайті» (TASK-1074).
  http.get("*/api/carousels", () => HttpResponse.json({ data: [] })),
  http.get("*/api/products", () =>
    HttpResponse.json({
      data: [],
      meta: { total: 0, page: 1, limit: 8, totalPages: 0 },
    }),
  ),

  // Auth — admin session bootstrap.
  http.post("*/api/auth/login", () =>
    HttpResponse.json({ data: { accessToken: "test.access.token" } }),
  ),
  http.post("*/api/auth/refresh", () =>
    HttpResponse.json({ data: {} }, { status: 401 }),
  ),

  // Signed-in admin profile (TASK-255) — AuthProvider fetches it whenever an
  // access token appears, so every suite that renders the real provider to an
  // authenticated state stays off onUnhandledRequest. Override per-test.
  http.get("*/api/users/me", () =>
    HttpResponse.json({
      data: {
        id: "admin-1",
        email: "admin@example.com",
        firstName: "Admin",
        lastName: "User",
        phone: null,
        role: "ADMIN",
        isActive: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    }),
  ),

  // Effective permissions (TASK-334, extended in TASK-475) — AuthProvider fetches
  // this whenever an access token appears, so every suite that renders the real
  // provider to an authenticated state stays off onUnhandledRequest. Owner by
  // default (it matches the admin@example.com profile above), and `isAdmin` is
  // what short-circuits `can()`, so pre-existing suites keep seeing the full
  // panel. Override per-test to simulate a MANAGER with a narrow grant set — or a
  // DEPUTY admin, which is `isOwner: false` with `isAdmin: true`.
  http.get("*/api/auth/me/permissions", () =>
    HttpResponse.json({
      data: {
        role: "ADMIN",
        isOwner: true,
        isAdmin: true,
        permissions: [],
        entries: [],
      },
    }),
  ),

  // CSRF token fetched lazily by the axios instance before mutations.
  http.get("*/api/csrf-token", () =>
    HttpResponse.json({ data: { csrfToken: "test-csrf" } }),
  ),

  // «Запуск магазину» (TASK-2528) — shown, three of eight steps done. In the
  // default payload because every dashboard and dashboard-help suite with an
  // admin session asks for it. The PUT echoes the flag onto the same steps.
  http.get("*/api/admin/dashboard/launch", () =>
    HttpResponse.json({ data: makeLaunchChecklist() }),
  ),
  http.put("*/api/admin/dashboard/launch/hidden", async ({ request }) => {
    const body = (await request.json()) as { hidden: boolean };
    return HttpResponse.json({
      data: makeLaunchChecklist({ hidden: body.hidden }),
    });
  }),

  // Applying a permission template (TASK-638): the hiring wizard now calls this
  // after creating the account, so a suite that walks the wizard to the end
  // stays off onUnhandledRequest. Echoes an empty template onto the requested
  // person; suites that care about the result override it.
  http.post(
    "*/api/admin/permission-templates/:id/apply",
    async ({ params, request }) => {
      const body = (await request.json()) as { userId: string };
      return HttpResponse.json({
        data: {
          template: {
            id: String(params.id),
            name: "Template",
            description: null,
            permissions: [],
            createdAt: "2026-09-01T00:00:00.000Z",
            updatedAt: "2026-09-01T00:00:00.000Z",
          },
          userId: body.userId,
          before: [],
          after: [],
          // The person's set version now (TASK-2537); shape only.
          version: "0".repeat(64),
        },
      });
    },
  ),

  // The shop's Telegram channel (TASK-676) — what the e2e stand has: no bot
  // token, so `unconfigured` and no chats. Suites that need a working bot or
  // connected chats override it.
  http.get("*/api/admin/notifications/telegram", () =>
    HttpResponse.json({ data: { state: "unconfigured", bindings: [] } }),
  ),
];
