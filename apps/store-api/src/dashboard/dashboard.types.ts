/**
 * Internal TypeScript shapes for the dashboard metrics.
 *
 * These mirror the Swagger DTO classes in `dto/dashboard-summary.dto.ts` but
 * carry no decorator metadata — they are the plain return types used inside the
 * repository. The service hands the assembled object straight back to the
 * controller, where it is typed as `DashboardSummaryResponse` (the structurally
 * identical decorated class Swagger/Orval consume).
 */

export interface DailyDataPoint {
  /** Day bucket formatted as `YYYY-MM-DD`. */
  date: string;
  value: number;
}

export interface OrderStatusCount {
  status: string;
  count: number;
}

export interface RevenueMetrics {
  totalRevenue: number;
  revenueLast30Days: number;
  /** Sum of Order.total for active orders not yet marked PAID (TASK-137). */
  unrealizedRevenue: number;
  /** Unrealized revenue created in the rolling window (TASK-137). */
  unrealizedRevenueLast30Days: number;
  /**
   * Average order value over the last 30 days: earned revenue in the window
   * divided by the number of PAID orders in the window, `0` if none (TASK-249).
   */
  averageOrderValueLast30Days: number;
  revenueByDay: DailyDataPoint[];
}

/**
 * Customer-relationship metrics (TASK-249). `repeatBuyerRate` is the share
 * (0..1) of customers with 2+ non-CANCELLED orders; the 90-day variant windows
 * both numerator and denominator to orders created in the last 90 days.
 */
export interface CustomerMetrics {
  /** All-time share (0..1) of customers with 2+ non-CANCELLED orders. */
  repeatBuyerRate: number;
  /** Same share, restricted to orders created in the last 90 days. */
  repeatBuyerRateLast90Days: number;
}

export interface OrderMetrics {
  totalOrders: number;
  ordersByStatus: OrderStatusCount[];
  ordersByDay: DailyDataPoint[];
}

export interface UserMetrics {
  totalUsers: number;
  newUsersByDay: DailyDataPoint[];
}

export interface TopProduct {
  productId: string;
  name: string;
  /**
   * Revenue earned by this product. MONEY (TASK-684): present only for callers
   * holding `analytics:revenue`; `DashboardService` deletes it for everybody
   * else, so the key is absent from their JSON rather than null.
   */
  totalRevenue?: number;
  /** Units sold (sum of line quantities) — operational, always present (TASK-684). */
  unitsSold: number;
}

/**
 * How the top-products list is ranked (TASK-684). By revenue only for a caller
 * allowed to see revenue: an order by money is itself a statement about money,
 * so everybody else gets the list ranked — and SELECTED — by units sold.
 */
export type TopProductsRanking = 'revenue' | 'units';

export interface ProductMetrics {
  totalProducts: number;
  activeProducts: number;
  topProducts: TopProduct[];
}

export interface LowStockProduct {
  productId: string;
  productName: string;
  stock: number;
}

export interface InventoryMetrics {
  lowStockProducts: LowStockProduct[];
}

/**
 * Operational-efficiency metrics (TASK-251). A distinct slice from `orders`
 * (which counts orders) — this measures fulfilment speed.
 */
export interface OperationsMetrics {
  /**
   * Average hours from order creation to its first SHIPPED transition, for
   * orders created in the last 30 days that have shipped at least once. `0` when
   * none have shipped yet.
   */
  averageProcessingHoursLast30Days: number;
}

/**
 * The dashboard payload. `revenue` is optional because it is MONEY (TASK-684,
 * plan 188): it is present only for callers holding `analytics:revenue`, and for
 * everybody else the key is absent — not null — so the response body carries
 * no trace of it.
 */
export interface DashboardSummary {
  revenue?: RevenueMetrics;
  orders: OrderMetrics;
  users: UserMetrics;
  customers: CustomerMetrics;
  products: ProductMetrics;
  inventory: InventoryMetrics;
  operations: OperationsMetrics;
}

/**
 * Everything the repository's `getSummary` returns: the dashboard minus its
 * money, which `getRevenueMetrics` computes separately and only on request
 * (TASK-684). Top products still carry `totalRevenue` at this layer — the
 * service decides whether it survives.
 */
export type DashboardSummaryBase = Omit<DashboardSummary, 'revenue'>;

/**
 * "Needs action" counters for the admin dashboard widget + sidebar badges
 * (TASK-248). Independent reads over existing columns — no writes, no migration.
 * Plain mirror of {@link NeedsActionDto} (the decorated Swagger class the
 * controller returns), carrying no decorator metadata.
 */
export interface NeedsAction {
  /** Orders awaiting confirmation (`status = PENDING`). */
  newOrders: number;
  /** Review texts awaiting a moderation verdict (`textStatus = PENDING`). */
  pendingReviews: number;
  /** Active orders not yet paid (`paymentStatus != PAID` AND `status NOT IN (CANCELLED, REFUNDED)`). */
  unpaidInTransit: number;
  /**
   * Outbound EMAILS permanently failed (`NotificationOutbox.status = FAILED AND
   * channel = EMAIL`). EMAIL only since TASK-1090 — Telegram rows share the outbox.
   */
  failedMails: number;
  /**
   * Telegram notifications to the SHOP's own chats permanently failed
   * (`NotificationOutbox.status = FAILED AND channel = TELEGRAM AND type IN
   * SHOP_NOTIFICATION_TYPES`, TASK-1090). The card links to the «Сповіщення» screen,
   * where the bot state and the connected shop chats are. A buyer's Telegram rows
   * (`order-confirmation`, `order-shipped`, TASK-680) are not counted: they fail when
   * the buyer disconnects or blocks the bot, which the owner can neither see nor fix.
   */
  failedTelegram: number;
  /**
   * Orders sitting in PENDING for more than {@link PENDING_STALE_HOURS} hours
   * (TASK-251). A subset of `newOrders` (not mutually exclusive) — of the new
   * orders, how many have been waiting too long.
   */
  pendingOver48h: number;
  /**
   * How many things currently look like rating abuse (TASK-589): flagged products
   * plus flagged addresses. See {@link RATING_BURST_THRESHOLD} and
   * {@link ONE_STAR_RUN_THRESHOLD} for what "flagged" means, and why the second
   * number is 3.
   */
  ratingAbuse: number;
  /**
   * WHAT is flagged (TASK-601) — `ratingAbuse` is the sum of these two lists'
   * lengths, and each situation appears once: an address is listed only for 1★
   * rows outside the products already flagged for a burst.
   */
  ratingAbuseSignals: RatingAbuseSignals;
  /**
   * Open orders holding at least one line that can no longer be supplied
   * (TASK-470): the product is deleted, unpublished or oversold, or the TTL
   * worker released the order's reservation. The aggregate of the
   * «Позиція недоступна» mark of owner decision B-1 §3.
   *
   * Counts ORDERS, not lines — the tile's job is to say how many customers may
   * need a phone call, and an order missing three positions is still one call.
   * CANCELLED and REFUNDED orders are excluded: their stock came back because
   * they ended.
   */
  unavailableItems: number;
  /**
   * Orders paid AFTER they were cancelled (TASK-352): still CANCELLED, payment
   * PAID, history note PAID_AFTER_CANCEL. The operator revives or refunds.
   */
  paidAfterCancel: number;
}

/**
 * Rating-abuse thresholds for the «Потребує дії» widget (TASK-589), from the
 * owner's decision 7: «>10 оцінок на один товар за годину, або серія 1★ з однієї
 * IP».
 *
 * ## The numbers, and which one was ours to choose
 *
 * The burst is the owner's, verbatim: MORE than ten ratings on one product
 * within an hour. Ten is the number that is still fine.
 *
 * The run length was never specified — «серія» has no number in it — so 3 is our
 * choice, and this is where a reader will find it. Two is a coincidence: any
 * household, office or mobile carrier NAT puts unrelated customers behind one
 * address, and two unhappy people among them is an ordinary Tuesday. Three
 * one-star ratings from one address inside a day is the point where the cheapest
 * explanation stops being chance. The signal only opens a screen for a human to
 * look at, so the cost of being wrong is one glance — which is the argument for
 * erring low rather than high.
 *
 * `createdIp` is null for every review written before TASK-588, and null must
 * NEVER group as a value: those rows all share it, so an unfiltered query reads
 * the entire seeded catalogue as one address that left ~2 200 reviews.
 */
export const RATING_BURST_WINDOW_HOURS = 1;
export const RATING_BURST_THRESHOLD = 10;
export const ONE_STAR_RUN_WINDOW_HOURS = 24;
export const ONE_STAR_RUN_THRESHOLD = 3;

/**
 * The flagged rating-abuse situations by name (TASK-601), sorted for a stable
 * wire order. Plain mirror of `RatingAbuseSignalsDto`.
 */
export interface RatingAbuseSignals {
  /** Products with a burst — more than {@link RATING_BURST_THRESHOLD} ratings in the window. */
  productIds: string[];
  /** Addresses with a run of 1★ outside the burst products above. */
  createdIps: string[];
}

/**
 * The launch checklist «Запуск магазину» (TASK-2528): eight things a new shop has to do
 * before it opens. Booleans only — the owner sees «done / not yet», never how many.
 * Plain mirror of `LaunchChecklistStepsDto`.
 */
export interface LaunchChecklistSteps {
  /** Email, phone and working hours filled, and not the seed's dummy email or phone. */
  contacts: boolean;
  /** A store name and a logo of the owner's own (not the seed monogram). */
  storeIdentity: boolean;
  /** The offer and the privacy policy published, and no published legal page holds a `[placeholder]`. */
  legalPages: boolean;
  /** At least one delivery method a customer can actually use. */
  delivery: boolean;
  /** At least one category visible on the storefront. */
  category: boolean;
  /** At least one product a customer can buy: visible, priced, in stock, with a photo. */
  product: boolean;
  /** At least one order, in any status. */
  firstOrder: boolean;
  /** At least one active staff account besides the owner. */
  secondStaff: boolean;
}

/** The checklist as the admin reads it: the steps, and whether the owner hid the card. */
export interface LaunchChecklist {
  hidden: boolean;
  steps: LaunchChecklistSteps;
}

/** The four delivery switches of the `DeliverySetting` singleton. */
export interface DeliveryMethodFlags {
  npEnabled: boolean;
  pickupEnabled: boolean;
  courierEnabled: boolean;
  otherEnabled: boolean;
}

/**
 * What the repository counts for the launch checklist (TASK-2528). Raw numbers; the
 * service decides what «done» means for each.
 */
export interface LaunchChecklistCounts {
  /** 1 when the contacts singleton passes the contacts rule, else 0. */
  contactsFilled: number;
  /** 1 when the SEO singleton has a store name and a non-seed logo, else 0. */
  storeIdentityFilled: number;
  /** Published LEGAL pages among {@link REQUIRED_LEGAL_PAGE_SLUGS}. */
  requiredLegalPagesPublished: number;
  /** Published LEGAL pages whose content or excerpt holds an unfilled placeholder. */
  legalPagesWithPlaceholders: number;
  /** The delivery switches; null while the singleton was never written. */
  deliveryMethods: DeliveryMethodFlags | null;
  activePickupPoints: number;
  /** Categories visible on the storefront (active, ancestors active, not deleted). */
  liveCategories: number;
  /** Public products with a price, stock and at least one photo. */
  sellableProducts: number;
  /** Orders that are not tombstoned, any status. */
  orders: number;
  /** Active, non-deleted staff accounts other than the owner. */
  activeNonOwnerStaff: number;
}

/** The legal pages a shop may not open without (TASK-2528). */
export const REQUIRED_LEGAL_PAGE_SLUGS = ['offer', 'privacy-policy'] as const;

/** Rolling window (in days) used for all time-series metrics. */
export const DASHBOARD_WINDOW_DAYS = 30;

/**
 * How many hours a PENDING order may sit before the dashboard flags it as stale
 * in the "needs action" widget (TASK-251).
 */
export const PENDING_STALE_HOURS = 48;

/**
 * Fixed window (in days) for the recent repeat-buyer rate (TASK-249). This is a
 * metric-specific window, not a global dashboard period selector (see plan 120
 * Design Decision 2 — the whole-dashboard 7/30/90 selector stays out of scope).
 */
export const REPEAT_BUYER_WINDOW_DAYS = 90;

/**
 * Low-stock threshold for the dashboard restock query. Re-exported from the
 * product module (`product.constants.ts`) — its canonical home — so the public
 * product contract and the dashboard share a single source of truth. Existing
 * dashboard imports of `LOW_STOCK_THRESHOLD` from this module keep working.
 */
export { LOW_STOCK_THRESHOLD } from '../product';

/** Maximum number of low-stock positions returned. */
export const LOW_STOCK_LIMIT = 10;

/** Number of top-selling products returned. */
export const TOP_PRODUCTS_LIMIT = 5;
