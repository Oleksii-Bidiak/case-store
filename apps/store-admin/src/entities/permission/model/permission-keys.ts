/**
 * Permission keys the ADMIN UI itself references (TASK-334).
 *
 * This is deliberately NOT a copy of the backend catalogue. The catalogue is
 * owned by `apps/store-api/src/auth/permissions/permission.catalog.ts` and the
 * granting screen renders whatever that endpoint returns — a new admin section
 * appears there with no change here. These constants exist only because the nav
 * list, the dashboard tiles and a handful of row actions have to name a specific
 * permission in code, and a bare string typo'd in one of those places would
 * silently hide a menu item forever.
 *
 * A key that disappears from the backend catalogue simply stops being granted to
 * anyone, so the corresponding UI hides for managers and stays visible for an
 * admin — the safe direction.
 */
export const PERM = {
  ordersRead: "orders:read",
  ordersWrite: "orders:write",
  returnsRead: "returns:read",
  // TASK-469: opening a return FOR a customer. Deliberately the write key and not
  // `returnsRead` — the read gates looking at the queue, this one creates a claim
  // on stock and on money. Both are backfilled onto the roles that already hold
  // `orders:write` by the migration that ships with plan 180; see
  // RETURNS_BACKFILL_SOURCE_PERMISSIONS in the API's `permission.catalog.ts`.
  returnsWrite: "returns:write",
  // TASK-620 (рішення B-11 №7): lifting an operator's mistaken «Кошти
  // повернено» back to PAID / PARTIALLY_REFUNDED. NO BACKFILL: on deploy only the
  // owner and admins hold it (by level) — the correction action stays hidden for
  // every manager until the owner ticks the box.
  paymentsCorrect: "payments:correct",
  // TASK-371 — the payment card on the order: the attempt history
  // (`GET /admin/payments/orders/:orderId`) and the refund button
  // (`POST /admin/payments/:id/refund`, the first admin control that moves real
  // money). Two keys because reading what happened and sending money back are
  // different jobs — the class-level guard of `AdminPaymentController` asks for
  // `payments:read`, the refund route for `payments:refund` on top of it.
  paymentsRead: "payments:read",
  paymentsRefund: "payments:refund",

  productsRead: "products:read",
  productsWrite: "products:write",
  // TASK-427: the delete action in the product row / edit page / card. Its own
  // key in the backend catalogue since TASK-140 — a manager who may edit prices
  // is not automatically a manager who may retire a position.
  productsDelete: "products:delete",
  // TASK-666 (plan 186, decision B-9 №5): each reference / content section has a
  // :read key next to its :write — «look, do not touch». The nav shows a section
  // with EITHER key; every write control inside keeps asking for the :write one.
  // All of them arrived backfilled from their :write (READ_BACKFILL_PAIRS in the
  // API's permission.catalog.ts), so nobody lost a section on deploy.
  categoriesRead: "categories:read",
  categoriesWrite: "categories:write",
  // TASK-655 — «Видалити…» in the category tree «⋯» and on the category card
  // (`DELETE /api/admin/categories/:id`, TASK-654). Its own key and NOT folded
  // into `categories:write`: a delete tombstones a whole branch and moves every
  // product in it, which is more reach than renaming a category.
  //
  // NO BACKFILL, on purpose (see the comment beside the key in the API's
  // `permission.catalog.ts`): on deploy only the owner and admins hold it, and
  // the menu item and the card button stay hidden for every manager until the
  // owner ticks the box. Creating the move target inside the dialog asks for
  // `categoriesWrite` on top of this one.
  categoriesDelete: "categories:delete",
  brandsRead: "brands:read",
  brandsWrite: "brands:write",
  devicesRead: "devices:read",
  devicesWrite: "devices:write",
  attributesRead: "attributes:read",
  attributesWrite: "attributes:write",
  addonsRead: "addons:read",
  addonsWrite: "addons:write",
  catalogImport: "catalog:import",

  blogRead: "blog:read",
  blogWrite: "blog:write",
  pagesRead: "pages:read",
  pagesWrite: "pages:write",
  bannersRead: "banners:read",
  bannersWrite: "banners:write",
  carouselsRead: "carousels:read",
  carouselsWrite: "carousels:write",
  faqRead: "faq:read",
  faqWrite: "faq:write",
  reviewsModerate: "reviews:moderate",
  // TASK-446: answering a review PUBLICLY, as the shop, is its own capability and
  // deliberately not folded into `reviews:moderate` — deciding what stays on the
  // site and speaking on the shop's behalf to every visitor are different jobs.
  //
  // BRAND NEW, AND WITH NO BACKFILL ON PURPOSE. No existing MANAGER holds it, so
  // the reply button is invisible for every manager on a fresh deploy until the
  // owner ticks the box on the permissions screen. That is the intended state,
  // not a gap to paper over: granting it client-side would hand out a button
  // whose only possible outcome is a 403 from `@RequirePermission('reviews:write')`.
  reviewsWrite: "reviews:write",

  // TASK-441 — the media library. Two keys, not one: `media:read` gates the
  // library screen AND the picker that will sit inside every content form, so it
  // cannot be the write permission of any one entity; `media:write` gates the
  // destructive half (upload, retag, delete) a picker does not need. Both are
  // backfilled onto existing roles by the migration that introduced them — see
  // MEDIA_BACKFILL_SOURCE_PERMISSIONS in the API's `permission.catalog.ts`.
  mediaRead: "media:read",
  mediaWrite: "media:write",

  discountsRead: "discounts:read",
  discountsWrite: "discounts:write",
  newsletterRead: "newsletter:read",

  customersRead: "customers:read",
  // TASK-430: gates the customer-notes textarea on `/users/[id]`. The same key
  // also governs account deactivation server-side (`user.controller.ts:356`,
  // `:387`), which is why the backend catalogue label names both capabilities.
  //
  // Named here rather than inlined at the call site for the reason this whole
  // file exists: `can()` takes a plain `string`, so `customer:write` or
  // `customers:Write` compiles and runs — and the owner never sees the breakage,
  // because `can()` answers true for ADMIN whatever it is asked. Only MANAGERs
  // lose the control, silently, while the API goes on accepting the request they
  // can no longer send.
  customersWrite: "customers:write",
  // TASK-479 — the FULL customer card: lifetime value, every order with its
  // total, review text, redeemed coupons and the text of every support message.
  // Carved out of `customers:read`, which now buys only the list and the contact
  // details an operator needs in order to phone somebody back.
  //
  // BACKFILLED, unlike `reviewsWrite` above: every current `customers:read`
  // holder was granted this by migration, so nobody arrives at a screen that
  // worked yesterday and finds it 403. See
  // CUSTOMERS_CARD_BACKFILL_SOURCE_PERMISSIONS in the API's
  // `permission.catalog.ts` for why that is right here and was wrong there.
  customersCard: "customers:card",

  messagesRead: "messages:read",
  // TASK-1011 (wave 198, TASK-1060): every write on an inbox message — a
  // status change (one or many) and the internal note. The API has guarded
  // `PATCH /contact/admin/:id` and `PATCH /contact/admin/status` with it since
  // plan 181; the UI asked for nothing, so a read-only manager saw the buttons
  // and got a 403.
  messagesWrite: "messages:write",

  settingsSeo: "settings:seo",
  settingsContacts: "settings:contacts",
  settingsSearch: "settings:search",
  // TASK-644 — /settings/delivery: the four checkout methods, the courier price
  // and the pickup points. One key for the whole screen, as on the API
  // (`AdminDeliveryController` and `AdminPickupPointsController`).
  settingsDelivery: "settings:delivery",
  // TASK-676 — /settings/notifications: the shop's Telegram bot state, the
  // connected chats, connect / test / disconnect. One key for the whole screen,
  // as on the API (`AdminNotificationController`). Also decides whether the
  // dashboard's «Telegram не доставив» tile links there (TASK-1090).
  settingsNotifications: "settings:notifications",

  analyticsRead: "analytics:read",
  // TASK-684: the money on the dashboard and in the reports. The API cuts the
  // sums for a caller without it and the UI follows the data; the key is named
  // here only so the dashboard's loading skeleton (TASK-1037) can draw the same
  // number of cards the page will.
  analyticsRevenue: "analytics:revenue",

  // TASK-475 — the staff register and the action log. Real, enforced keys that
  // are NEVER OFFERED on any granting screen (`grantable: false` in the backend
  // catalogue), so by construction only the owner and their deputy admins hold
  // them. Named here because the nav and the /staff screens have to ask for them
  // by key like any other.
  //
  // They replaced `@OwnerOnly` on those routes, and that is not a relaxation:
  // `@OwnerOnly` now means the single owner account, which would have locked a
  // deputy out of exactly the jobs a deputy exists to do while the owner is away.
  staffRead: "staff:read",
  staffWrite: "staff:write",
  auditRead: "audit:read",
  // TASK-2528 — the dashboard's «Запуск магазину» card. Non-grantable like the three
  // above: only the owner and deputy admins hold it, by level.
  onboardingLaunch: "onboarding:launch",

  // Plan 186 (TASK-665): the homepage as a list of blocks. home:write arrived
  // backfilled from carousels:write / banners:write, home:read from home:write.
  homeRead: "home:read",
  homeWrite: "home:write",
} as const;

export type PermissionKey = (typeof PERM)[keyof typeof PERM];
