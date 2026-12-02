/**
 * The catalogue of every permission that exists (TASK-334, plan 164).
 *
 * WHY THIS IS CODE AND NOT DATA: a permission exists because an endpoint exists.
 * `products:write` is meaningful only because `PATCH /admin/products/:id` is
 * there — it is a property of the code, so it belongs with the code, where
 * TypeScript can check it (`@RequirePermission('produtcs:write')` does not
 * compile) and where a reviewer sees it in the diff. A catalogue kept only in the
 * database drifts the moment someone ships an endpoint without adding a row, and
 * that drift is silent in the dangerous direction.
 *
 * WHAT IS DATA: which PERSON holds which of these. That lives in `UserPermission`
 * (TASK-475) and the owner edits it without a release. It used to live on the
 * ROLE; two managers in a real shop are never the same job, so it does not.
 *
 * ZONES are a display grouping, carried as a field on each permission rather than
 * kept as a separate list. The granting screen groups by `zone` dynamically, so a
 * new admin section appears there simply by being declared here — no UI change, no
 * migration. A zone that grows too coarse is split by editing one field, and the
 * screen follows.
 *
 * DEFAULT IS DENIED. A permission with no `UserPermission` row is granted to
 * nobody below admin level. So shipping a new admin section never silently hands
 * it to an existing MANAGER.
 *
 * THREE LEVELS READ THIS CATALOGUE DIFFERENTLY (plan 178, decision 1):
 *   - the OWNER (`User.isOwner`, exactly one) holds everything, plus the reserve
 *     `@OwnerOnly()` marks (listed on `PERMISSIONS` below);
 *   - an ADMIN holds every permission in here without a single row of their own,
 *     but never the reserve;
 *   - a MANAGER holds exactly their own rows.
 */

/** Display grouping for the granting screen. */
export const PERMISSION_ZONES = {
  ORDERS: 'orders',
  CATALOG: 'catalog',
  CONTENT: 'content',
  MARKETING: 'marketing',
  CUSTOMERS: 'customers',
  SUPPORT: 'support',
  SETTINGS: 'settings',
  ANALYTICS: 'analytics',
  /** Non-grantable by construction — see {@link GRANTABLE_PERMISSIONS}. */
  STAFF: 'staff',
} as const;

export type PermissionZone = (typeof PERMISSION_ZONES)[keyof typeof PERMISSION_ZONES];

/** Ukrainian zone labels for the admin UI, in the order they should be shown. */
export const PERMISSION_ZONE_LABELS: ReadonlyArray<{ zone: PermissionZone; label: string }> = [
  { zone: PERMISSION_ZONES.ORDERS, label: 'Замовлення' },
  { zone: PERMISSION_ZONES.CATALOG, label: 'Каталог і ціни' },
  { zone: PERMISSION_ZONES.CONTENT, label: 'Контент і блог' },
  { zone: PERMISSION_ZONES.MARKETING, label: 'Знижки та маркетинг' },
  { zone: PERMISSION_ZONES.CUSTOMERS, label: 'Клієнти (персональні дані)' },
  { zone: PERMISSION_ZONES.SUPPORT, label: 'Звернення' },
  { zone: PERMISSION_ZONES.SETTINGS, label: 'Налаштування сайту' },
  { zone: PERMISSION_ZONES.ANALYTICS, label: 'Аналітика' },
  { zone: PERMISSION_ZONES.STAFF, label: 'Персонал і журнал дій' },
];

export interface PermissionDefinition {
  /** Stable key stored in UserPermission.permission. Never renamed casually — a
   *  rename orphans every granted row and silently revokes access. */
  readonly key: string;
  readonly zone: PermissionZone;
  /** Ukrainian label shown on the granting screen. */
  readonly label: string;
  /**
   * `false` = a real, enforced key that is never OFFERED to anybody
   * (TASK-475). See {@link GRANTABLE_PERMISSIONS}. Omitted means grantable —
   * the default, so a new permission is an ordinary one unless its author says
   * otherwise.
   */
  readonly grantable?: false;
}

/**
 * Every permission in the system.
 *
 * Note what is NOT here: the owner's reserve — the routes marked `@OwnerOnly()`,
 * today changing a customer's sign-in email, deleting a customer and
 * transferring ownership. Those have no key at all, because a key is something
 * that can be handed over and those cannot. (Changing a staff member's role or
 * password, deactivating and deleting them are NOT in the reserve since
 * TASK-476: they are `staff:write` plus the level rule on `/api/admin/staff`.)
 */
export const PERMISSIONS = [
  // ── Замовлення ────────────────────────────────────────────────────────────
  { key: 'orders:read', zone: PERMISSION_ZONES.ORDERS, label: 'Переглядати замовлення' },
  { key: 'orders:write', zone: PERMISSION_ZONES.ORDERS, label: 'Змінювати статуси та ТТН' },
  { key: 'payments:read', zone: PERMISSION_ZONES.ORDERS, label: 'Бачити платежі' },
  { key: 'payments:refund', zone: PERMISSION_ZONES.ORDERS, label: 'Повертати гроші' },
  // TASK-620 introduced the key for lifting a mistaken «Кошти повернено» label.
  // Since R2 there is no label to lift: the key guards the ledger corrections —
  // a reversal (сторно) of a receipt or payout and the void of a stuck LiqPay
  // refund request (`admin-order-money.controller.ts`). NO BACKFILL on purpose:
  // on deploy only the owner and admins (who hold every key by level) can do it,
  // until the owner grants it to someone on the permissions screen.
  {
    key: 'payments:correct',
    zone: PERMISSION_ZONES.ORDERS,
    label: 'Сторнувати й анулювати записи оплати',
  },
  { key: 'returns:read', zone: PERMISSION_ZONES.ORDERS, label: 'Переглядати повернення' },
  { key: 'returns:write', zone: PERMISSION_ZONES.ORDERS, label: 'Опрацьовувати повернення' },

  // ── Каталог і ціни ────────────────────────────────────────────────────────
  { key: 'products:read', zone: PERMISSION_ZONES.CATALOG, label: 'Переглядати товари' },
  { key: 'products:write', zone: PERMISSION_ZONES.CATALOG, label: 'Редагувати товари й ціни' },
  { key: 'products:delete', zone: PERMISSION_ZONES.CATALOG, label: 'Видаляти товари' },
  // NOTE: there is deliberately no `stock:write`. Stock is edited through the
  // ordinary product update, so it is not a separable capability — and a
  // permission that cannot be enforced is worse than a missing one: the owner
  // ticks a box believing stock is separately controlled while anyone holding
  // `products:write` can still change it. Splitting stock into its own endpoint
  // would make the permission real; until someone does, it must not be offered.
  { key: 'categories:write', zone: PERMISSION_ZONES.CATALOG, label: 'Категорії' },
  // `DELETE /admin/categories/:id` (TASK-654, decision B-2 of plan 178 from
  // 2026-09-15). Deleting a category tombstones its WHOLE branch and moves every
  // product filed in it to another category — a different blast radius from
  // renaming a category, so it is its own key rather than a fold into
  // `categories:write`. The dialog's «create a new target» mode ALSO needs
  // `categories:write`: that check depends on the request body, so it lives in
  // `CategoryService.delete`, not on the route.
  //
  // NO BACKFILL, and do NOT add a backfill migration. A backfill is right only for
  // a key that splits an existing grant one-to-one, so a silent migration preserves
  // what an operator could do yesterday (the MEDIA_ / CUSTOMERS_ / RETURNS_ sets
  // below). This key ADDS reach: nobody could delete a category yesterday. On
  // deploy only the owner and admins hold it — by level, without a row
  // (`PermissionService.actorHasPermission`) — and a manager gets it only when the
  // owner ticks it deliberately on the permissions screen.
  { key: 'categories:delete', zone: PERMISSION_ZONES.CATALOG, label: 'Видаляти категорії' },
  // The `:read` keys of the reference and content sections (TASK-666, plan 186,
  // decision B-9 №5). Until now each of these sections had ONE key, and the admin
  // nav rendered on it — so a role either EDITED banners or did not see the
  // section at all. A `:read` key lets the owner give «look, do not touch».
  // Every one ships backfilled from its `:write` (READ_BACKFILL_PAIRS below): the
  // write key has always implied the right to look, and a default-denied `:read`
  // would make the section vanish for everybody the day the nav switches to it.
  { key: 'categories:read', zone: PERMISSION_ZONES.CATALOG, label: 'Переглядати категорії' },
  { key: 'brands:write', zone: PERMISSION_ZONES.CATALOG, label: 'Бренди' },
  { key: 'brands:read', zone: PERMISSION_ZONES.CATALOG, label: 'Переглядати бренди' },
  { key: 'devices:write', zone: PERMISSION_ZONES.CATALOG, label: 'Пристрої та сумісність' },
  {
    key: 'devices:read',
    zone: PERMISSION_ZONES.CATALOG,
    label: 'Переглядати пристрої та сумісність',
  },
  { key: 'attributes:write', zone: PERMISSION_ZONES.CATALOG, label: 'Характеристики' },
  { key: 'attributes:read', zone: PERMISSION_ZONES.CATALOG, label: 'Переглядати характеристики' },
  { key: 'addons:write', zone: PERMISSION_ZONES.CATALOG, label: 'Додаткові послуги' },
  { key: 'addons:read', zone: PERMISSION_ZONES.CATALOG, label: 'Переглядати додаткові послуги' },
  // Its own permission rather than a fold into `products:write` (TASK-360): one
  // confirmed import rewrites the whole catalogue and creates categories,
  // brands, devices and characteristics along the way. That is a different
  // blast radius from editing one product, and it deserves a separate tick.
  {
    key: 'catalog:import',
    zone: PERMISSION_ZONES.CATALOG,
    label: 'Імпорт каталогу з файлу',
  },

  // ── Контент і блог ────────────────────────────────────────────────────────
  { key: 'blog:write', zone: PERMISSION_ZONES.CONTENT, label: 'Блог' },
  { key: 'blog:read', zone: PERMISSION_ZONES.CONTENT, label: 'Переглядати блог' },
  { key: 'pages:write', zone: PERMISSION_ZONES.CONTENT, label: 'Сторінки' },
  { key: 'pages:read', zone: PERMISSION_ZONES.CONTENT, label: 'Переглядати сторінки' },
  { key: 'banners:write', zone: PERMISSION_ZONES.CONTENT, label: 'Банери' },
  { key: 'banners:read', zone: PERMISSION_ZONES.CONTENT, label: 'Переглядати банери' },
  { key: 'carousels:write', zone: PERMISSION_ZONES.CONTENT, label: 'Каруселі головної' },
  { key: 'carousels:read', zone: PERMISSION_ZONES.CONTENT, label: 'Переглядати каруселі' },
  // The homepage as a list of blocks (TASK-665, plan 186): which sections stand on
  // `/`, in what order, shown or hidden. Until this wave that WAS «Банери» +
  // «Каруселі» — the order was code and the content was theirs — so the key ships
  // backfilled to everyone holding either (HOME_BACKFILL_SOURCE_PERMISSIONS):
  // whoever could change the homepage yesterday still can.
  { key: 'home:write', zone: PERMISSION_ZONES.CONTENT, label: 'Головна: блоки та їх порядок' },
  { key: 'home:read', zone: PERMISSION_ZONES.CONTENT, label: 'Переглядати блоки головної' },
  { key: 'faq:write', zone: PERMISSION_ZONES.CONTENT, label: 'FAQ' },
  { key: 'faq:read', zone: PERMISSION_ZONES.CONTENT, label: 'Переглядати FAQ' },
  { key: 'reviews:moderate', zone: PERMISSION_ZONES.CONTENT, label: 'Модерувати відгуки' },
  // Deliberately NOT folded into `reviews:moderate` (TASK-591). Moderating is a
  // judgement about somebody ELSE's sentence — publish it or do not. Replying is
  // the shop SPEAKING, under its own name, on a public page, in an answer no
  // second person reads before a customer does. Those are different amounts of
  // trust, and an owner who hands out the first should not silently be handing
  // out the second. Denied by default like every new key, so ticking it is a
  // deliberate act.
  //
  // And deliberately WITHOUT the data migration `media:read`/`media:write` carry
  // below: those two backfill because they carved an capability out of keys
  // people already held, so a silent backfill preserves what an operator could
  // do yesterday. Replying to a customer in public is something nobody could do
  // yesterday. There is nothing to preserve, so granting it is the owner's call
  // (TASK-597).
  { key: 'reviews:write', zone: PERMISSION_ZONES.CONTENT, label: 'Відповідати на відгуки' },
  // The media library (TASK-441). Two keys, because reading and writing really
  // are different capabilities here: the picker embedded in every content form
  // needs to LIST assets, while uploading, retagging and deleting them is the
  // librarian's job. See MEDIA_BACKFILL_SOURCE_PERMISSIONS below for why these
  // two — uniquely in this catalogue — ship with a data migration attached.
  { key: 'media:read', zone: PERMISSION_ZONES.CONTENT, label: 'Переглядати медіатеку' },
  { key: 'media:write', zone: PERMISSION_ZONES.CONTENT, label: 'Завантажувати та видаляти медіа' },

  // ── Знижки та маркетинг ───────────────────────────────────────────────────
  { key: 'discounts:write', zone: PERMISSION_ZONES.MARKETING, label: 'Промокоди та знижки' },
  {
    key: 'discounts:read',
    zone: PERMISSION_ZONES.MARKETING,
    label: 'Переглядати промокоди та знижки',
  },
  { key: 'newsletter:read', zone: PERMISSION_ZONES.MARKETING, label: 'Підписники розсилки' },

  // ── Клієнти ───────────────────────────────────────────────────────────────
  { key: 'customers:read', zone: PERMISSION_ZONES.CUSTOMERS, label: 'Картки клієнтів' },
  // One key, two capabilities — and the label has to say so (TASK-430).
  // `customers:write` gates BOTH account deactivation (`user.controller.ts:356`,
  // `:387`) AND the customer-notes journal (`POST /admin/users/:userId/notes`).
  // A label that mentions only blocking makes the screen dishonest in the
  // dangerous direction: an owner who just wants an order operator to file call
  // notes ticks this box and also hands them the power to deactivate accounts,
  // with nothing on screen saying so.
  //
  // Deliberately NOT split into a separate `customers:notes` key. A new key is
  // denied by default (see the DEFAULT IS DENIED note at the top of this file),
  // so the split would silently strip the notes textarea from every manager who
  // can write notes today, and it would stay stripped until the owner noticed
  // the «Нове» badge and ticked it. Widening the label costs nothing and lies
  // about nothing.
  {
    key: 'customers:write',
    zone: PERMISSION_ZONES.CUSTOMERS,
    label: 'Блокувати / розблоковувати, нотатки',
  },
  // The full customer card, carved out of `customers:read` (TASK-479, plan 178
  // decision 4). `customers:read` was buying two purchases at once: the list and
  // the contact details an operator needs in order to phone somebody back, AND
  // `GET /api/users/:id/admin-card` — lifetime value, every order with its total,
  // the text of every product review, every redeemed coupon and the full text of
  // every support message (`user-admin-card.entity.ts`). That second one is the
  // richest pile of personal data in the system, and returning a call does not
  // need it.
  //
  // WHY THIS ONE SHIPS WITH A BACKFILL WHILE `reviews:write` DELIBERATELY DID NOT
  // (see its note above). The test is not "is the key important" — it is what the
  // grant does to the person who already works here. `reviews:write` let somebody
  // speak in public, under the shop's name, in an answer nobody reviews first:
  // nobody could do that yesterday, so there was nothing to preserve and the
  // first tick had to be the owner's own decision. This key is the opposite
  // shape: it carves a capability OUT of a key people already hold, so the
  // backfill hands every current `customers:read` holder exactly what they could
  // already do and not one screen more. Default-deny would not be caution here —
  // it would silently 403 an operator on a page that worked for them yesterday,
  // and the owner would learn about it from a phone call rather than from a
  // decision. See CUSTOMERS_CARD_BACKFILL_SOURCE_PERMISSIONS below.
  //
  // MASKING WAS THE REJECTED ALTERNATIVE, and it is worth naming because it is
  // the obvious one: show `+380 ** *** 12 34` and put a «показати» button next to
  // it. It protects nothing while the same operator opens the same customer's
  // order and reads the same number in the clear (`order.entity.ts`) — and orders
  // are what they were hired for. The "mask + reveal" variant only means
  // something alongside an audit of READS, which does not exist here: the
  // interceptor records mutations only (`audit.interceptor.ts`). A smaller key is
  // the version of that idea which is actually enforceable.
  {
    key: 'customers:card',
    zone: PERMISSION_ZONES.CUSTOMERS,
    label: 'Повна картка: сума покупок, замовлення, відгуки, звернення',
  },

  // ── Звернення ─────────────────────────────────────────────────────────────
  { key: 'messages:read', zone: PERMISSION_ZONES.SUPPORT, label: 'Читати звернення' },
  { key: 'messages:write', zone: PERMISSION_ZONES.SUPPORT, label: 'Опрацьовувати звернення' },

  // ── Налаштування сайту ────────────────────────────────────────────────────
  { key: 'settings:seo', zone: PERMISSION_ZONES.SETTINGS, label: 'SEO' },
  { key: 'settings:contacts', zone: PERMISSION_ZONES.SETTINGS, label: 'Контакти' },
  { key: 'settings:delivery', zone: PERMISSION_ZONES.SETTINGS, label: 'Доставка' },
  { key: 'settings:search', zone: PERMISSION_ZONES.SETTINGS, label: 'Переіндексація пошуку' },
  // TASK-675 (owner's decision 2026-10-01): the «Сповіщення» screen — the
  // Telegram channel state, connecting and disconnecting the shop's chats and the
  // test message (`/admin/notifications/*`). Plan 187 asked for `settings:write`,
  // which never existed: settings rights are per screen, and borrowing one of the
  // four above would make an unrelated tick open this one.
  //
  // NO BACKFILL. Like `categories:delete`, it adds reach nobody had yesterday:
  // whoever holds it chooses which chats receive every order, message and return
  // the shop gets. On deploy only the owner and admins hold it — by level — and a
  // manager gets it when the owner ticks it.
  { key: 'settings:notifications', zone: PERMISSION_ZONES.SETTINGS, label: 'Сповіщення' },

  // ── Аналітика ─────────────────────────────────────────────────────────────
  { key: 'analytics:read', zone: PERMISSION_ZONES.ANALYTICS, label: 'Дашборд і показники' },
  // TASK-684 (plan 188, owner's decision B-8 №9): the money, carved out of
  // `analytics:read`. That key keeps the operational dashboard — order counts,
  // registrations, top products in units, stock; this one adds revenue and every
  // sum. The API cuts the figures out of the response for anyone without it (the
  // admin is a public bundle, so hiding a tile would hide nothing). Backfilled
  // from `analytics:read` — see ANALYTICS_REVENUE_BACKFILL_SOURCE_PERMISSIONS.
  {
    key: 'analytics:revenue',
    zone: PERMISSION_ZONES.ANALYTICS,
    label: 'Виторг і фінансові показники',
  },

  // ── Персонал і журнал дій (NON-GRANTABLE) ─────────────────────────────────
  // See GRANTABLE_PERMISSIONS below for the whole argument. In short: these are
  // the deputy's job, not the owner's alone and never an operator's.
  {
    key: 'staff:read',
    zone: PERMISSION_ZONES.STAFF,
    label: 'Переглядати службові акаунти',
    grantable: false,
  },
  {
    key: 'staff:write',
    zone: PERMISSION_ZONES.STAFF,
    label: 'Створювати службові акаунти та видавати права',
    grantable: false,
  },
  {
    key: 'audit:read',
    zone: PERMISSION_ZONES.STAFF,
    label: 'Читати журнал дій',
    grantable: false,
  },
  // TASK-2528: the dashboard's «Запуск магазину» card and its hide switch. The owner's
  // and the deputy's job, never an operator's — so not grantable, and held by level.
  {
    key: 'onboarding:launch',
    zone: PERMISSION_ZONES.STAFF,
    label: 'Список «Запуск магазину»',
    grantable: false,
  },
] as const satisfies ReadonlyArray<PermissionDefinition>;

/** Every valid permission key, as a union type. */
export type Permission = (typeof PERMISSIONS)[number]['key'];

/**
 * The permissions the owner may actually hand to somebody (TASK-475, plan 181).
 *
 * WHY A THIRD CATEGORY EXISTS AT ALL. Until now there were two: a key in the
 * catalogue (grantable to a manager) or `@OwnerOnly` (nobody but the owner,
 * ever). The access model adds a level between them — the deputy admin, who
 * exists so the shop runs while the owner is on holiday — and staff management
 * and the action log fall exactly in that gap:
 *
 *   - they cannot be `@OwnerOnly`, because a deputy who cannot see who works
 *     here, cannot hire, and cannot read the log is not a deputy; the owner is
 *     back on the phone the first day they are away;
 *   - they cannot be an ordinary grantable key either. An operator holding
 *     `audit:read` can check whether their own actions were noticed, which is
 *     the one reader the log is kept from. An operator holding `staff:write`
 *     can grant themselves everything else in this file, which makes every
 *     other tick on the screen decorative.
 *
 * So they are real keys that `@RequirePermission` enforces, and they are never
 * OFFERED. An admin passes them by level (see `PermissionService`); a manager
 * cannot be given them because the granting UI does not list them and the grant
 * API refuses them (TASK-477). "By construction" rather than "by policy": there
 * is no screen on which the wrong tick can be made.
 *
 * Adding `grantable: false` to a key is therefore a decision about DELEGATION,
 * not about danger. `payments:refund` moves real money and is grantable — an
 * owner may well want their order operator issuing refunds. The test is narrower:
 * would holding this let someone change who runs the shop, or hide that they did?
 */
export const GRANTABLE_PERMISSIONS: ReadonlyArray<PermissionDefinition> = (
  PERMISSIONS as ReadonlyArray<PermissionDefinition>
).filter((permission) => permission.grantable !== false);

/** The complement of {@link GRANTABLE_PERMISSIONS} — the staff/audit keys. */
export const NON_GRANTABLE_PERMISSIONS: ReadonlyArray<PermissionDefinition> = (
  PERMISSIONS as ReadonlyArray<PermissionDefinition>
).filter((permission) => permission.grantable === false);

/** Fast membership test for the granting API and its UI. */
export const GRANTABLE_PERMISSION_KEYS: ReadonlySet<string> = new Set(
  GRANTABLE_PERMISSIONS.map((permission) => permission.key),
);

/**
 * May this key be written into somebody's `UserPermission` rows?
 *
 * An unknown key answers false, like a non-grantable one: both mean "not
 * something to write", and collapsing them here means a caller cannot forget the
 * second check after remembering the first.
 */
export function isGrantablePermission(value: string): value is Permission {
  return GRANTABLE_PERMISSION_KEYS.has(value);
}

/**
 * The permissions whose holders were granted `media:read` + `media:write` by the
 * TASK-441 backfill migration (`…_backfill_media_permissions`).
 *
 * WHY A BACKFILL AT ALL, WHEN THE RULE AT THE TOP OF THIS FILE SAYS DEFAULT IS
 * DENIED. Because these two keys are not a new admin SECTION — they are a
 * capability every one of these roles already exercises today, through a
 * different door. A manager who may edit banners already uploads banner artwork
 * (`POST /admin/uploads/banners`); the media library only gives that same upload
 * a place to live afterwards. Shipping the keys denied-by-default would take the
 * picker out of every content form the moment it appears there, and the symptom
 * — an empty "Обрати з медіатеки" panel, no error, no 403 visible to the
 * operator — reads as a broken screen rather than as a missing permission.
 *
 * That is the narrow case where a backfill is right, and it is narrow on purpose:
 * the grant follows an EXISTING grant one-for-one and adds no reach. It is not a
 * licence to backfill the next new key. Compare `customers:write`, where the
 * opposite call was made (see its note above): splitting a key would have
 * silently REMOVED something, so the label was widened instead.
 *
 * This list is the code half of the contract; the SQL is the other half, and
 * `permission.catalog.spec.ts` asserts the two say the same thing — including
 * that the migration only counts a row as a grant where `allowed = true`, which
 * is how a deliberate revocation was written down. That predicate was pinned
 * against the runtime query which read it, until TASK-475 removed both the query
 * and the `role_permissions` table; the statement still replays in migration
 * order on a fresh database, so the SQL half of the assertion stays.
 *
 * PER PERSON SINCE TASK-614. That role-based statement inserted zero rows on
 * every database measured — the matrix held one row for the whole shop — and
 * after plan 181 every content-write grant is a `user_permissions` row nothing
 * looked at. `…_backfill_media_permissions_per_user` is the same eligibility,
 * unchanged and still conditional (owner's decision 2026-09-15), read and written
 * on the person and on templates. Both files are pinned against this list.
 */
export const MEDIA_BACKFILL_SOURCE_PERMISSIONS = [
  'products:write',
  'categories:write',
  'brands:write',
  'banners:write',
  'blog:write',
] as const satisfies ReadonlyArray<Permission>;

/** The keys that backfill grants. */
export const MEDIA_PERMISSIONS = [
  'media:read',
  'media:write',
] as const satisfies ReadonlyArray<Permission>;

/**
 * The permissions whose holders were granted `customers:card` by the TASK-479
 * backfill migration (`…_backfill_customers_card_permission`).
 *
 * THE NARROWEST KIND OF BACKFILL THIS FILE CARRIES. The card
 * key is not a new admin section — it is a screen every one of these holders
 * opens today, through the key named below. Splitting it off default-denied
 * would 403 an operator on `/users/:id` on the morning after the deploy, on a
 * page that worked for them the evening before, and neither they nor the owner
 * would have been told. So the migration follows the existing grant one-for-one:
 * everyone who holds the source key gets the card key, and nobody else does. It
 * preserves exactly yesterday's reach and adds none.
 *
 * That is the same narrow argument MEDIA_BACKFILL_SOURCE_PERMISSIONS makes above,
 * and it is deliberately NOT the argument `reviews:write` makes (see its note):
 * that key let somebody do something nobody could do before, so there was nothing
 * to preserve and the first tick belonged to the owner.
 *
 * WHAT CHANGED IN THE SHAPE. Grants are rows on the PERSON now
 * (`user_permissions(user_id, permission)`); TASK-475 moved them off the role and
 * TASK-476 dropped `role_permissions`. So this migration inserts per person, and
 * there is no `allowed` column to reason about — the row IS the grant, and a
 * revocation is its absence, which makes the predicate the media backfill had to
 * spell out simply disappear.
 *
 * Deliberately NOT filtered to active accounts: if a deactivated operator holds
 * `customers:read`, they hold the card today, and dropping the copy would quietly
 * narrow them on re-activation rather than keep them where they were. A
 * deactivated account is refused at the guard either way.
 *
 * This was originally written as the one place this migration differed from the
 * TASK-474 backfill next door, which did filter on `is_active = true`. The
 * 2026-09-15 review pointed out that two migrations in one wave answering the
 * same question opposite ways is a defect in whichever one is wrong, and it was
 * that one — `StaffService.setStatus(false)` deletes nobody's rows, so "switched
 * off" always keeps its permissions. Both now use `deleted_at IS NULL` as the
 * only liveness test, which is what the two flags mean: the tombstone is
 * permanent, the toggle is not. Rights are dropped when somebody LEAVES the
 * staff, explicitly, in `StaffService.updateRole`.
 *
 * This list is the code half of the contract; the SQL is the other half, and
 * `permission.catalog.spec.ts` asserts the two say the same thing.
 */
export const CUSTOMERS_CARD_BACKFILL_SOURCE_PERMISSIONS = [
  'customers:read',
] as const satisfies ReadonlyArray<Permission>;

/** The key that backfill grants. */
export const CUSTOMERS_CARD_PERMISSIONS = [
  'customers:card',
] as const satisfies ReadonlyArray<Permission>;

/**
 * The permissions whose holders were granted `analytics:revenue` by the TASK-684
 * backfill migration (`…_backfill_analytics_revenue_permission`, plan 188).
 *
 * THE SAME NARROW SHAPE AS THE CUSTOMER CARD ABOVE: the key carves a capability
 * OUT of one people already hold. Until the split, `analytics:read` WAS the
 * revenue — the dashboard sent the till to everybody who could open it. Shipping
 * the new key default-denied would not be caution; it would make the revenue
 * tiles silently vanish for every manager who read them the evening before, with
 * no 403 and no message, on a screen that then reads as "the shop sold nothing".
 * The owner's decision B-8 №9 makes the backfill mandatory for exactly that
 * reason. So the migration follows the existing grant one-for-one: everyone who
 * holds `analytics:read` gets `analytics:revenue`, nobody else does, and from the
 * deploy on the owner can take the money away from anyone by unticking one box.
 *
 * PER PERSON, NOT PER ROLE. Wave 180 shipped a conditional backfill written
 * against the role matrix, which held one row for the whole shop, and it granted
 * nothing on every database measured. Grants are rows on the PERSON
 * (`user_permissions`) since plan 181, plus templates — a template is what the
 * next hire is set up from, so one that offered the dashboard must keep offering
 * the numbers it used to show. An admin holds the key by level and needs no row.
 *
 * Like the card and per-person media backfills, no liveness filter: the row IS
 * the grant, whoever holds it. A deactivated operator who reads the dashboard
 * today comes back to the same dashboard on re-activation rather than a quietly
 * narrower one, and is refused at the guard in the meantime either way.
 *
 * This list is the code half of the contract; the SQL is the other half, and
 * `permission.catalog.spec.ts` asserts the two say the same thing.
 */
export const ANALYTICS_REVENUE_BACKFILL_SOURCE_PERMISSIONS = [
  'analytics:read',
] as const satisfies ReadonlyArray<Permission>;

/** The key that backfill grants. */
export const ANALYTICS_REVENUE_PERMISSIONS = [
  'analytics:revenue',
] as const satisfies ReadonlyArray<Permission>;

/**
 * The template the access-model migration leaves behind (TASK-474, plan 181).
 *
 * That migration moves permissions off the ROLE and onto the PERSON: every live
 * MANAGER is handed their own copy of whatever `role_permissions` granted the
 * MANAGER role, and this template records the same set under a name. Two
 * different jobs, which is why both exist:
 *
 *   - the per-person rows keep today's employees working after the guard stops
 *     reading `role_permissions` (TASK-475);
 *   - this template keeps the SHAPE of "a manager, as the shop had it" available
 *     for the next hire, because once the rows are per-person there is otherwise
 *     nothing left that remembers what a manager used to be.
 *
 * It is an ordinary, editable template with no special status — applying one
 * COPIES its permissions onto a person (plan 178, decision 2), so editing it
 * later cannot silently change anyone's access, and the owner may rename or
 * delete it. The constant exists only so the migration's SQL and the code that
 * looks the template up spell the name identically; `permission.catalog.spec.ts`
 * asserts the migration uses exactly this literal.
 *
 * ONLY WHERE THERE WAS SOMETHING TO KEEP (TASK-635). The migration creates the
 * template unconditionally, so wherever the role matrix was never filled — every
 * fresh install, and every database measured — it came out EMPTY, and applying
 * it (which REPLACES a person's set) stripped them bare. A later migration,
 * `…_drop_empty_manager_as_was_template`, removes it when it holds no items; a
 * shop whose MANAGER role actually had grants keeps its template with them. So
 * on a fresh install this template does not exist, and code must not assume it.
 */
export const MANAGER_BACKFILL_TEMPLATE_NAME = 'Менеджер (як було)';

/**
 * The returns queue, and, as with media, a deliberately narrow backfill
 * (TASK-370 / TASK-469, plan 180, owner's decision 2026-09-14).
 *
 * WHY THESE TWO KEYS NEEDED ONE AT ALL. `returns:read` and `returns:write` have
 * been in this catalogue since TASK-334 and have never had a single
 * `role_permissions` row. The screens behind them were built in TASK-340 and have
 * worked ever since — a queue, a card, a decision form with an explicit restock —
 * reachable by precisely one person in the shop. Nothing surfaced that, because
 * until TASK-370 there was no menu entry to be missing from.
 *
 * WHY IT IS DEFENSIBLE. Same test the media backfill had to pass: the grant
 * follows an existing grant one-for-one and adds no reach. A role holding
 * `orders:write` can already move an order to REFUNDED — the money half of a
 * return — and `orders:read` already shows it every line, price and address a
 * return names. The queue adds the RECORD of that decision, not the power to make
 * it. The source key is `orders:write` rather than `orders:read` on purpose:
 * resolving a return moves stock and money, so it belongs with the roles trusted
 * to write orders, not merely to read them.
 *
 * As with media, this is not a licence to backfill the next new key. Compare
 * `reviews:write` a few lines above, where the opposite call was made and the key
 * ships denied to everyone.
 *
 * PER PERSON, AND IN A MIGRATION THIS WAVE HAD TO ADD. Plan 180 shipped the
 * grant as an INSERT into `role_permissions`, stamped `20260914183500`. Plan 181
 * drops that table at `20260914160000` — which sorts EARLIER — so on a develop
 * carrying both waves the deploy replays them in that order and plan 180's
 * statement finds no table. It does not fail: it guards itself with
 * `to_regclass(...) IS NULL` and skips, which was the right call and is why the
 * deploy survives the merge. But skipping is still not granting, so on a shop
 * whose matrix actually held `MANAGER / orders:write` the operators come out
 * holding orders and never holding returns — the exact defect plan 180 wrote
 * that migration to prevent, re-created by the merge order rather than by either
 * wave. `…_backfill_returns_permissions_per_user` is the other half: same
 * source key, same eligibility, read and written on the person.
 */
export const RETURNS_BACKFILL_SOURCE_PERMISSIONS = [
  'orders:write',
] as const satisfies ReadonlyArray<Permission>;

/** The keys that backfill grants. */
export const RETURNS_PERMISSIONS = [
  'returns:read',
  'returns:write',
] as const satisfies ReadonlyArray<Permission>;

/**
 * The permissions whose holders were granted `home:write` by the TASK-665 backfill
 * (`…_backfill_home_and_read_permissions`, plan 186).
 *
 * THE SAME NARROW SHAPE AS THE CARD AND REVENUE SPLITS ABOVE: the key carves a
 * capability OUT of keys people already hold. Before the homepage became data, the
 * only things an operator could change on `/` were its banners and its carousels —
 * `carousels:write` even decided which carousel was a «Популярне» tab and which a
 * rail, which is exactly what a homepage block decides now. Shipping `home:write`
 * default-denied would silently take the homepage away from every content manager
 * who arranged it yesterday. So it follows those two keys one-for-one and adds no
 * reach; the owner can take it back by unticking one box.
 *
 * PER PERSON AND PER TEMPLATE, never per role (wave 180: a conditional backfill
 * against the role matrix granted nobody). No liveness filter, like the others.
 *
 * This list is the code half of the contract; the SQL is the other half, and
 * `permission.catalog.spec.ts` asserts the two say the same thing.
 */
export const HOME_BACKFILL_SOURCE_PERMISSIONS = [
  'carousels:write',
  'banners:write',
] as const satisfies ReadonlyArray<Permission>;

/** The key that backfill grants. */
export const HOME_PERMISSIONS = ['home:write'] as const satisfies ReadonlyArray<Permission>;

/**
 * `x:write → x:read` — every `:read` key added by TASK-666 (plan 186, decision B-9 №5),
 * paired with the `:write` it is backfilled from, in the SAME migration as the
 * `home:write` backfill above (`…_backfill_home_and_read_permissions`).
 *
 * WHY EVERY ONE IS BACKFILLED. Until now the `:write` key was also the right to LOOK:
 * the admin nav rendered the section on it and its GET routes required it. The wave
 * that switches both to `:read` (cluster H2) would, without these rows, make every
 * one of these sections disappear for every manager on the morning after the deploy.
 * The copy preserves exactly yesterday's reach — the right to look was always part of
 * the right to edit — and adds none.
 *
 * `home:write → home:read` is LAST on purpose and the migration runs this step AFTER
 * the `home:write` backfill: somebody who gets `home:write` from `carousels:write`
 * must come out holding `home:read` as well, in the same deploy.
 *
 * ONE MIGRATION FOR BOTH BACKFILLS (plan 186 §«Порядок і гілки»): in waves 180/181
 * two migrations of one wave answered the same question in opposite ways. One file,
 * ordered statements, one answer.
 */
export const READ_BACKFILL_PAIRS = [
  ['categories:write', 'categories:read'],
  ['brands:write', 'brands:read'],
  ['devices:write', 'devices:read'],
  ['attributes:write', 'attributes:read'],
  ['addons:write', 'addons:read'],
  ['discounts:write', 'discounts:read'],
  ['pages:write', 'pages:read'],
  ['blog:write', 'blog:read'],
  ['banners:write', 'banners:read'],
  ['carousels:write', 'carousels:read'],
  ['faq:write', 'faq:read'],
  ['home:write', 'home:read'],
] as const satisfies ReadonlyArray<readonly [Permission, Permission]>;

/** Fast membership test for validating rows read out of the database. */
export const PERMISSION_KEYS: ReadonlySet<string> = new Set(PERMISSIONS.map((p) => p.key));

export function isKnownPermission(value: string): value is Permission {
  return PERMISSION_KEYS.has(value);
}
