import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  Prisma,
  DeliveryMethod,
  MoneyEntryKind,
  MoneyProviderState,
  OrderStatus,
  PaymentStatus,
  PaymentMethod,
  PaymentAttemptStatus,
  OrderHistoryChangeType,
  OrderHistoryNote,
  OrderRefusalReason,
  ReturnStatus,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma';
import { OrderMoneyRepository } from './order-money.repository';
import {
  deriveBalance,
  offsetAmountKop,
  providerRefundAvailableKop,
  providerRefundMatches,
  replacementOffsetKop,
} from './order-money';
import {
  replacementCheaperError,
  replacementExistsError,
  returnNotFoundError,
  returnNotReplaceableError,
} from './returns/return.errors';
import { isReturnReplaceable } from './returns/return-state-machine';
import { computeReturnCredit } from './return-credit.query';
import { normalizeUaPhone, phoneDigits } from '../common/validators';
import {
  CacheService,
  productDetailIdKey,
  productDetailSlugKey,
  PRODUCT_LIST_PREFIX,
} from '../cache';
// The narrow seam SearchModule exports — this file never learns what the search
// engine is, exactly as `ProductService` does not.
import { ProductIndexer } from '../search';
import type {
  CreateOrderParams,
  OrderWithItems,
  OrderItemRow,
  OrderStatusHistoryRow,
  OrderAddonSnapshot,
  PaymentWithOrderRow,
  PaymentApplyPlan,
  ManualOrderParams,
  OrderCopySource,
  ReplacementSource,
  ProviderRefundRequest,
  ProviderRefundRequestInput,
  ShippingAddressData,
} from './order.types';
import type { OrderListQueryDto, AdminOrderListQueryDto, AddressDto } from './dto';
// The export query is declared beside the list query it narrows, and is not part
// of the module's public DTO barrel — only this repository and the controller
// that hands it over ever name the type.
import type { AdminOrderExportQueryDto } from './dto/admin-order-list-query.dto';
import { parseOrderNumber } from './dto/order-lookup.dto';
// TASK-425: the "waiting too long" threshold is the DASHBOARD's, imported rather
// than re-typed. A 48 copied into this module is a 72 the day someone changes
// the other one, and the chip would then quietly disagree with the tile.
import { PENDING_STALE_HOURS } from '../dashboard';
import {
  cartAlreadyOrderedError,
  copyOriginalNotCancellableError,
  OrderBalanceChangeUnconfirmedException,
  orderPaymentInProgressError,
  orderPriceChangeForbiddenError,
  ParcelReturnRefusedError,
  PayOnDeliveryRefusedError,
  staleOrderError,
  stockTakenByRaceError,
} from './order.errors';
import { parcelReturnRefusal, type ParcelReturnFacts } from './parcel-return';
import { payOnDeliveryRefusal } from './pay-on-delivery';
import { centsToString, sumLineCents, toCents } from '../addon-service';
import { kyivDayRange } from '../common/time';
import { PRE_SHIPMENT_STATUSES } from './order.constants';
import { confirmsPaymentOfLiveOrder, shopPingOnPaymentConfirmed } from './shop-order-ping';
import { returnStock, takeStock } from './stock-counter';
// TASK-771: a revive that cannot re-claim its promo slot fails with the same
// stable codes the checkout uses, so the admin sees the reason it already knows.
import {
  DiscountErrorCode,
  claimRedemptionSlot,
  conflictDiscount,
  releaseRedemptionSlots,
} from '../discount';

/**
 * Shared Prisma include clause for order queries. Always fetches the order
 * lines (ordered by creation) with the minimal product/variant reference data
 * needed to render an order, mirroring the `CART_ITEMS_INCLUDE` pattern. The
 * product select includes `slug` plus the primary `images` entry (isPrimary-first,
 * then sortOrder; `take: 1`) so each order line can render a thumbnail and link
 * to the PDP.
 */
const ORDERS_INCLUDE = {
  items: {
    orderBy: { createdAt: 'asc' as const },
    select: {
      id: true,
      orderId: true,
      productId: true,
      quantity: true,
      price: true,
      createdAt: true,
      // Frozen add-on snapshots (TASK-174) — a pure snapshot read: `name`/`price`
      // live on the row itself, so no live join back to the catalog is needed
      // (and a later reprice can never leak into order history).
      addons: {
        orderBy: { createdAt: 'asc' as const },
        select: { id: true, addonServiceId: true, name: true, price: true },
      },
      product: {
        select: {
          id: true,
          name: true,
          slug: true,
          images: {
            orderBy: [{ isPrimary: 'desc' as const }, { sortOrder: 'asc' as const }],
            take: 1,
            select: { url: true },
          },
        },
      },
    },
  },
} satisfies Prisma.OrderInclude;

/**
 * A line's product as the catalogue has it NOW — what `planCopyLines` decides
 * from. Shared by the copy source (TASK-2048) and the replacement source
 * (TASK-2049) so the two drafts judge a product by the same facts.
 */
const COPY_SOURCE_PRODUCT_SELECT = {
  id: true,
  name: true,
  sku: true,
  price: true,
  stock: true,
  isActive: true,
  deletedAt: true,
  category: { select: { isActive: true, ancestorsActive: true } },
} satisfies Prisma.ProductSelect;

/**
 * Admin-only include: the lean order include plus the owning user's account
 * fields (id, email, name). Used exclusively by the admin read paths
 * (`findAll`, `findByIdForAdmin`) so an admin can see who placed each order.
 * Customer-facing and mutation queries keep {@link ORDERS_INCLUDE} (no user
 * join), so customer email never reaches non-admin responses (TASK-125).
 */
const ADMIN_ORDERS_INCLUDE = {
  ...ORDERS_INCLUDE,
  /**
   * The same lines as {@link ORDERS_INCLUDE}, plus the three catalogue columns
   * that decide whether a line is still orderable (TASK-470): `deletedAt`,
   * `isActive`, `stock`.
   *
   * Spread from the shared include rather than restated, so a column added to an
   * order line is carried here by construction. Admin-only on purpose: "this
   * position is no longer available" is a message for the operator who has to
   * ring the customer and offer a choice, and the owner's decision (B-1 §3) is
   * explicitly that NOTHING is sent to the buyer automatically. A customer-facing
   * read therefore never joins these, and the entity reports nothing rather than
   * reporting "all fine".
   */
  items: {
    ...ORDERS_INCLUDE.items,
    select: {
      ...ORDERS_INCLUDE.items.select,
      product: {
        select: {
          ...ORDERS_INCLUDE.items.select.product.select,
          deletedAt: true,
          isActive: true,
          stock: true,
        },
      },
    },
  },
  user: {
    select: { id: true, email: true, firstName: true, lastName: true },
  },
  /**
   * Just the ids (TASK-472, R2 A4) — the marker that this read is an admin one,
   * so the entity reports `refundedTotal`. The amount is the ledger total
   * `orders.refunded_kop` since R2 A4 (TASK-2047): the legacy
   * `Return.refundedAmount` it used to sum is no longer written.
   *
   * Admin include only. The label belongs to the admin list and order card.
   */
  returns: { select: { id: true } },
  /** TASK-2048: «Замінено на #нове» / «Копії» on the card; printed by number (TASK-2051). */
  copies: {
    where: { deletedAt: null },
    orderBy: { createdAt: 'asc' as const },
    select: { id: true, number: true, createdAt: true },
  },
  /** TASK-2051: «Копія #старе» prints the original's number. */
  copiedFrom: { select: { number: true } },
  /**
   * TASK-2048: the cancel row a «Створити копію» wrote, if one cancelled this
   * order — `OrderEntity.replacedById` picks the copy created with it. Only
   * that row: the timeline itself is `findHistoryByOrderId`.
   */
  statusHistory: {
    where: {
      note: OrderHistoryNote.COPIED_TO_ORDER,
      toStatus: OrderStatus.CANCELLED,
      fromStatus: { not: OrderStatus.CANCELLED },
    },
    orderBy: { changedAt: 'asc' as const },
    take: 1,
    select: { changedAt: true },
  },
} satisfies Prisma.OrderInclude;

/**
 * Orders holding at least one line that can no longer be supplied (TASK-470).
 *
 * The WHERE behind the `hasUnavailableItems` list filter, and the exact
 * predicate `DashboardRepository`'s «Недоступні позиції» tile counts — written
 * independently there rather than imported, for the same reason
 * `unpaidInTransit` is: the dashboard must not depend on the order module. The
 * two are kept in step by both restating the owner's four conditions (B-1 §3),
 * which is also what `OrderEntity.findUnavailableItemIds` evaluates per line.
 *
 * CANCELLED and REFUNDED orders are excluded here exactly as they are in the
 * entity: their stock came back because they ENDED, and counting them would bury
 * the handful of orders an operator must actually ring about under every
 * cancelled order the shop ever had.
 */
function unavailableItemsWhere(): Prisma.OrderWhereInput {
  return {
    status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
    OR: [
      {
        items: {
          some: {
            product: {
              OR: [{ deletedAt: { not: null } }, { isActive: false }, { stock: { lt: 0 } }],
            },
          },
        },
      },
      // The fourth condition: the TTL worker released this order's hold while the
      // order itself is still expected to be fulfilled — reachable only with
      // ORDER_RESERVATION_EXPIRY=release (TASK-627); see OrderEntity.
      { restockedAt: { not: null } },
    ],
  };
}

/**
 * Column set for the admin CSV export (TASK-425).
 *
 * A `select`, emphatically not {@link ADMIN_ORDERS_INCLUDE}: the export reads
 * thousands of orders at once, and the admin include drags every line, every
 * add-on snapshot, every product row and a product image with each order. The
 * CSV needs none of that — one row per ORDER — so the only thing taken from the
 * lines is `_count`, which Postgres answers without materialising them.
 */
const ORDER_EXPORT_SELECT = {
  id: true,
  // TASK-2051: the `orderNumber` column.
  number: true,
  createdAt: true,
  status: true,
  paymentStatus: true,
  paymentMethod: true,
  // TASK-648: the «Спосіб доставки» column.
  deliveryMethod: true,
  paidAt: true,
  subtotal: true,
  discount: true,
  discountCode: true,
  addonsTotal: true,
  shippingCost: true,
  tax: true,
  total: true,
  trackingNumber: true,
  guestEmail: true,
  guestPhone: true,
  guestName: true,
  shippingAddress: true,
  user: { select: { email: true, firstName: true, lastName: true, phone: true } },
  _count: { select: { items: true } },
} satisfies Prisma.OrderSelect;

/**
 * One order as the CSV export reads it (TASK-425) — the shape of
 * {@link ORDER_EXPORT_SELECT}. Declared here rather than in `order.types.ts`
 * because it describes this query and nothing else, the same way
 * `CartWithItems` belongs to the cart repository.
 */
export interface AdminOrderExportRow {
  id: string;
  number: number;
  createdAt: Date;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  paymentMethod: PaymentMethod | null;
  deliveryMethod: DeliveryMethod;
  paidAt: Date | null;
  subtotal: { toString(): string };
  discount: { toString(): string };
  discountCode: string | null;
  addonsTotal: { toString(): string } | null;
  shippingCost: { toString(): string };
  tax: { toString(): string };
  total: { toString(): string };
  trackingNumber: string | null;
  guestEmail: string | null;
  guestPhone: string | null;
  guestName: string | null;
  shippingAddress: Prisma.JsonValue | null;
  user: {
    email: string;
    firstName: string | null;
    lastName: string | null;
    phone: string | null;
  } | null;
  _count: { items: number };
}

/** The account fields a history row names its author by (TASK-1975). */
const HISTORY_ACTOR_SELECT = {
  id: true,
  email: true,
  originalEmail: true,
  firstName: true,
  lastName: true,
} satisfies Prisma.UserSelect;

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 10;

/**
 * How many digits a free-text search term must contain before it is treated as
 * a (partial) phone number at all (TASK-466).
 *
 * The guard is not a nicety: `normalizeUaPhone('ivan')` returns `''`, and
 * `{ contains: '' }` matches EVERY row — so normalising the term unconditionally
 * would turn a search for a customer's name into "show me all orders". Three is
 * low enough that an operator can narrow by an operator code (`067`) and high
 * enough that a one- or two-digit stray inside a name search does nothing.
 */
const SEARCH_PHONE_MIN_DIGITS = 3;

/**
 * The `billing_address` column value for a new order (TASK-1022).
 *
 * A billing address the buyer did not send is stored as SQL NULL, meaning "same
 * as shipping". Both order views rely on that contract: the storefront's
 * `OrderAddressSummary` and the admin card render a separate «Платіжна адреса»
 * block only for a non-null billing address that differs from shipping.
 *
 * The earlier defaults broke it. Copying the whole shipping object carried the
 * TASK-643 delivery snapshot (`deliveryMethod`, `carrier`, `pickupPoint*`,
 * `shippingCostPending`, NP refs) into a record about who pays. Copying only the
 * address fields could never equal the snapshot again, so every order showed a
 * redundant billing block. For PICKUP that block showed the pickup point's
 * address as the billing address. Nothing server-side reads the billing column
 * except the entity mapping, which already maps it to `null`.
 */
function billingAddressColumn(
  billingAddress: AddressDto | undefined,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return billingAddress ? (billingAddress as unknown as Prisma.InputJsonValue) : Prisma.DbNull;
}

/**
 * The payment methods whose stock reservation runs on a clock (review of plan
 * 180).
 *
 * Kept as one list so the two mark filters below, `resolveReservationDeadline`
 * (which gives a deadline to everything but ON_DELIVERY) and
 * `PaymentRepository.findExpiredReservations` (which cancels on this exact set)
 * cannot drift. They did: the filters were written as `= ONLINE` while the
 * worker already cancelled INSTALLMENTS too, so a BNPL order was auto-cancelled
 * without ever having shown «Очікує оплати» or «Резерв сплив» to anyone.
 */
// Mutable on purpose: Prisma's generated `in` filter takes `PaymentMethod[]`
// and refuses a `readonly` array. Copied at each use site below.
const TIMED_RESERVATION_METHODS: PaymentMethod[] = [
  PaymentMethod.ONLINE,
  PaymentMethod.INSTALLMENTS,
];

/** The provider ref of an attempt's receipt — the same key the R2 backfill used. */
const LIQPAY_RECEIPT_REF = 'success';

/**
 * What a brand-new order owes (R2 review): the ledger's own rule
 * (`deriveBalance`) for a PENDING order with no money and no returns yet — i.e.
 * its total. Written at creation because `balance_kop` defaults to 0, and a
 * fresh unpaid order at 0 is invisible to «unpaid in transit», «Борг», the
 * dashboard's unrealized revenue and the money card until a later recompute.
 * The other three money columns are correctly 0 by default.
 */
function openingBalanceKop(total: Prisma.Decimal): number {
  return deriveBalance({
    totalKop: toCents(total),
    returnCreditKop: 0,
    paidKop: 0,
    refundedKop: 0,
    orderStatus: OrderStatus.PENDING,
  });
}

/**
 * The refusal columns a status write carries («Відмова / не забрав», TASK-2050):
 * the refusal itself when the move records one; nulls when the order leaves
 * CANCELLED — a revived order is no longer a refused parcel; otherwise nothing,
 * so an ordinary move does not touch them.
 */
function refusalColumns(
  fromStatus: OrderStatus,
  refusal?: { reason: OrderRefusalReason; note: string | null },
): { refusalReason?: OrderRefusalReason | null; refusalNote?: string | null } {
  if (refusal) {
    return { refusalReason: refusal.reason, refusalNote: refusal.note };
  }
  if (fromStatus === OrderStatus.CANCELLED) {
    return { refusalReason: null, refusalNote: null };
  }
  return {};
}

@Injectable()
export class OrderRepository {
  private readonly logger = new Logger(OrderRepository.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly productIndexer: ProductIndexer,
    // TASK-1500 / TASK-2047 (R2 A2): the payment path writes money through the
    // ledger. Required since A3 — every module that provides this repository
    // provides the ledger's too.
    private readonly money: OrderMoneyRepository,
  ) {}

  /**
   * Create an order from a cart inside a single transaction:
   *   1. Snapshot each cart line's unit price and compute the subtotal.
   *   2. Clear the cart lines that were read — the at-most-once guard: if any
   *      is already gone, another request ordered them (TASK-2521).
   *   3. Create the order with its nested items.
   *   4. Atomically decrement stock for each variant line, guarding against
   *      overselling under concurrency (see below).
   * Either the whole block commits or nothing does — there is no partial state.
   *
   * @throws ConflictException `CART_ALREADY_ORDERED` when a concurrent request
   *   (double click, two tabs) already turned these cart lines into an order —
   *   see {@link cartAlreadyOrderedError}.
   * @throws OrderLinesRefusedException (409, `INSUFFICIENT_STOCK`, TASK-2442) when a
   *   variant has insufficient stock at commit
   *   time. The service performs an early best-effort check, but that read is
   *   a TOCTOU window: two concurrent orders for the last unit could both pass
   *   it. The authoritative guard is the conditional `updateMany` below
   *   (`WHERE stock >= quantity`) — if it affects zero rows the stock is gone,
   *   so we throw and the whole transaction rolls back. This is what keeps
   *   stock from ever going negative.
   */
  async createFromCart(
    params: CreateOrderParams,
    // TASK-103-F: optional in-transaction hook. Invoked with the order's `tx`
    // client and the freshly-created order so callers can perform writes that
    // must commit (or roll back) atomically with the order — e.g. enqueue the
    // confirmation email into the mail outbox. Kept generic so other in-tx
    // side-effects (e.g. coupon redemption) can reuse the same seam.
    afterCreate?: (tx: Prisma.TransactionClient, created: OrderWithItems) => Promise<void>,
  ): Promise<OrderWithItems> {
    const { userId, cartId, cartItems, shippingAddress, billingAddress, notes, shippingCost } =
      params;
    // TASK-079: optional promo-code discount, already recomputed by the service.
    const discountParam = params.discount;

    // Snapshot each line's unit price (the position's price) into the order-item
    // rows, along with the add-ons selected on that line (TASK-174 — name +
    // EFFECTIVE price, both frozen here for the same reason the unit price is).
    // These persisted rows — not the cart — are the order's source of truth from
    // here on.
    const addonsByCartItemId: Map<string, OrderAddonSnapshot[]> =
      params.addonsByCartItemId ?? new Map();
    const itemData = cartItems.map((item) => {
      const addons = addonsByCartItemId.get(item.id) ?? [];
      return {
        productId: item.productId,
        quantity: item.quantity,
        price: new Prisma.Decimal(item.product.price.toString()),
        ...(addons.length > 0
          ? {
              addons: {
                create: addons.map((addon) => ({
                  addonServiceId: addon.addonServiceId,
                  name: addon.name,
                  price: new Prisma.Decimal(addon.price),
                })),
              },
            }
          : {}),
      };
    });

    // Derive the subtotal from the persisted order-item rows themselves (single
    // source of truth) using integer-cents arithmetic to avoid float drift.
    const subtotal = new Prisma.Decimal(centsToString(sumLineCents(itemData)));

    // Shipping cost comes from the Nova Poshta estimate (TASK-080); 0 for
    // free-text/manual orders.
    const shipping = new Prisma.Decimal((shippingCost ?? 0).toString());

    // ─── TASK-174 add-on block ─────────────────────────────────────────────────
    // Derive addonsTotal from the rows about to be persisted (same
    // single-source-of-truth + integer-cents discipline as the subtotal above).
    // Flat: an add-on is charged once per line, never multiplied by quantity.
    const addonsCents = [...addonsByCartItemId.values()]
      .flat()
      .reduce((cents, addon) => cents + toCents(addon.price), 0);
    const addonsTotal = new Prisma.Decimal(centsToString(addonsCents));
    // ───────────────────────────────────────────────────────────────────────────

    // ─── TASK-079 discount block ───────────────────────────────────────────────
    // The service already recomputed the amount authoritatively (never trusting
    // a client value) and clamped it to the PRODUCT subtotal. Persist it on the
    // order and subtract from the total.
    //
    // HARD INVARIANT (plan 150, owner decision 4):
    //   total = subtotal + shipping + addonsTotal - discount
    // with `discount` computed and clamped against `subtotal` ALONE. `addonsTotal`
    // joins `shippingCost` on the "excluded from the discount base" side of the
    // ledger: a coupon can never reduce what an add-on service contributes to the
    // payable total. This is not configurable — discounts ON add-on services are
    // parked separately (TASK-286).
    const discountAmount = discountParam
      ? new Prisma.Decimal(discountParam.amount)
      : new Prisma.Decimal(0);
    const total = subtotal.plus(shipping).plus(addonsTotal).minus(discountAmount);
    // ───────────────────────────────────────────────────────────────────────────

    const order = await this.prisma.$transaction(async (tx) => {
      // TASK-2521: the at-most-once guard, deliberately the FIRST statement.
      // Delete exactly the lines that were read; a concurrent request from the
      // same cart blocks on these rows and, once the winner commits, finds fewer
      // than it read — so it fails here with one code, before creating an
      // account (TASK-2010) or redeeming a promo. A line added after the read is
      // not ordered and stays in the cart.
      const cleared = await tx.cartItem.deleteMany({
        where: { cartId, id: { in: cartItems.map((item) => item.id) } },
      });
      if (cleared.count !== cartItems.length) {
        throw cartAlreadyOrderedError();
      }

      // TASK-2010: a checkout sign-up's account is written first, through this
      // tx, and owns the order outright — so anything below that throws (stock
      // gone, a promo cap, the outbox) takes the account down with the order.
      const ownerId = params.account ? await params.account.create(tx) : userId;

      const created = await tx.order.create({
        data: {
          userId: ownerId,
          // TASK-338: exactly one of `userId` and this block is populated. The
          // contact details are a snapshot of what was typed at checkout and are
          // never rewritten, not even when an account later claims the order.
          ...(params.guest
            ? {
                guestEmail: params.guest.email,
                guestPhone: params.guest.phone,
                guestName: params.guest.name,
                accessTokenHash: params.guest.accessTokenHash,
                // Written in the same breath as the hash, exactly as
                // `createManual` and `rotateAccessToken` do (review of plan 180).
                // `rotateAccessToken`'s docblock states the invariant — a path
                // that sets one without the other yields either an eternal link
                // or a stillborn one — and this was that path. It survived only
                // because `getGuestOrder` falls back to `createdAt`, which for a
                // just-created order is the same instant; delete that fallback as
                // dead code and every confirmation mail ships an expired link.
                accessTokenIssuedAt: new Date(),
              }
            : {}),
          status: OrderStatus.PENDING,
          paymentStatus: PaymentStatus.PENDING,
          // TASK-1018: TASK-330/650 wired the payment method and the reservation
          // deadline through OrderService, but this write dropped both, so every
          // storefront order landed as ON_DELIVERY with a null deadline and
          // `findExpiredReservations` never released an abandoned card order's
          // stock. Mocked-repository tests could not see it — see
          // test/order-create-from-cart.int-spec.ts. Same shape as createManual.
          ...(params.paymentMethod ? { paymentMethod: params.paymentMethod } : {}),
          ...(params.reservationExpiresAt !== undefined
            ? { reservationExpiresAt: params.reservationExpiresAt }
            : {}),
          // TASK-643: always written. The column defaults to NOVA_POSHTA (honest
          // for pre-column orders), so leaning on it would book every pickup,
          // courier and free-text order as a Nova Poshta parcel. The point FK is
          // `onDelete: SetNull`; the address snapshot keeps its name and address.
          deliveryMethod: params.deliveryMethod,
          ...(params.pickupPointId ? { pickupPointId: params.pickupPointId } : {}),
          subtotal,
          discount: discountAmount,
          discountCode: discountParam?.code ?? null,
          shippingCost: shipping,
          tax: new Prisma.Decimal(0),
          addonsTotal,
          total,
          balanceKop: openingBalanceKop(total),
          shippingAddress: shippingAddress as unknown as Prisma.InputJsonValue,
          billingAddress: billingAddressColumn(billingAddress),
          notes: notes ?? null,
          items: { create: itemData },
        },
        include: ORDERS_INCLUDE,
      });

      // TASK-251: the order's birth record — an initial null→PENDING history row
      // written in the same transaction so the timeline always starts at
      // creation. System-authored (changedBy null): the customer places the
      // order, no admin "changes" its status.
      await tx.orderStatusHistory.create({
        data: {
          orderId: created.id,
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus: null,
          toStatus: OrderStatus.PENDING,
          changedBy: null,
        },
      });

      // TASK-079: redeem the promo code inside this same transaction — the
      // service re-checks the caps against the live row, bumps redeemedCount,
      // and inserts the (orderId-unique) redemption. A cap race or a mid-flight
      // deactivation throws here and rolls back the entire order.
      if (discountParam) {
        await discountParam.redeem(created.id, tx, ownerId);
      }

      // Authoritative inventory decrement on each ordered position. The
      // conditional `WHERE stock >= quantity` makes this safe under concurrency:
      // if a racing order already consumed the stock, `count` is 0 and we throw,
      // rolling back the whole transaction (no order, no cart clear, no partial
      // decrement). Stock can therefore never go negative. Raw SQL so a sale does not
      // move the product's edit version (TASK-2704, see stock-counter.ts).
      for (const item of cartItems) {
        const count = await takeStock(tx, item.productId, item.quantity);
        if (count === 0) {
          throw stockTakenByRaceError(item.productId, item.product.name);
        }
      }

      // TASK-103-F: run any in-transaction side-effect (e.g. enqueue the
      // order-confirmation outbox row) so it commits atomically with the order.
      // Throwing here rolls back the whole order — exactly the outbox guarantee.
      if (afterCreate) {
        await afterCreate(tx, created as unknown as OrderWithItems);
      }

      return created;
    });

    // Stock for the ordered positions just changed — evict their detail caches
    // and all list pages. Eviction errors are swallowed inside CacheService, so
    // they never affect the order.
    await this.evictProductCaches((order as OrderWithItems).items);

    return order as OrderWithItems;
  }

  /**
   * Read the catalogue facts needed to price and stock-check an operator-created
   * order (TASK-341).
   *
   * Lives here rather than reaching into ProductRepository so the order module
   * keeps one door to the database, and so this read carries exactly the four
   * facts the decision needs — price, stock, and the two "is it on sale" flags —
   * instead of a full product with its images and rollups.
   */
  findOrderableProducts(productIds: string[]): Promise<
    Array<{
      id: string;
      name: string;
      price: { toString(): string };
      stock: number;
      isActive: boolean;
      category: { isActive: boolean; ancestorsActive: boolean };
      deletedAt: Date | null;
    }>
  > {
    // Deleted products are read too (MX review of TASK-2442): one deleted while
    // the operator was building the order is refused as a named, coded line.
    return this.prisma.product.findMany({
      where: { id: { in: productIds } },
      select: {
        id: true,
        name: true,
        price: true,
        stock: true,
        isActive: true,
        deletedAt: true,
        category: { select: { isActive: true, ancestorsActive: true } },
      },
    });
  }

  /**
   * Create an order the OPERATOR placed on the customer's behalf — a phone order
   * (TASK-341).
   *
   * Deliberately NOT a variant of {@link createFromCart}. That method's whole
   * shape is "convert this cart": it empties the cart, redeems the promo code the
   * shopper typed, and freezes the add-ons they picked. A phone order has no cart
   * and none of those steps, and threading a `cartId?: null` through the existing
   * transaction would leave every one of those concerns guarded by an `if` that a
   * later edit could get wrong.
   *
   * What IS shared is the part that must never diverge: the conditional
   * `WHERE stock >= quantity` decrement, so an operator cannot oversell any more
   * than a shopper can.
   *
   * @throws OrderLinesRefusedException (409, `INSUFFICIENT_STOCK`, TASK-2442) when a
   *   line's stock is gone at commit time.
   */
  async createManual(params: ManualOrderParams, changedBy: string | null): Promise<OrderWithItems> {
    const order = await this.prisma.$transaction((tx) =>
      this.createManualTx(tx, params, changedBy),
    );

    await this.evictProductCaches(order.items);

    return order;
  }

  /**
   * The body of {@link createManual} inside a caller's transaction (TASK-2048:
   * «Створити копію» runs it after cancelling the original, in the same one).
   * `note` lands on the order's birth row.
   */
  private async createManualTx(
    tx: Prisma.TransactionClient,
    params: ManualOrderParams,
    changedBy: string | null,
    options: { copiedFromId?: string; note?: OrderHistoryNote } = {},
  ): Promise<OrderWithItems> {
    const itemData = params.items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
      price: new Prisma.Decimal(item.price),
    }));

    const subtotal = new Prisma.Decimal(centsToString(sumLineCents(itemData)));
    const shipping = new Prisma.Decimal((params.shippingCost ?? 0).toString());
    const total = subtotal.plus(shipping);

    const created = await tx.order.create({
      data: {
        userId: params.userId ?? null,
        // TASK-2048: the order this one was copied from by «Створити копію».
        ...(options.copiedFromId ? { copiedFromId: options.copiedFromId } : {}),
        ...(params.guest
          ? {
              guestEmail: params.guest.email,
              guestPhone: params.guest.phone,
              guestName: params.guest.name,
            }
          : {}),
        // TASK-484: the buyer's key to their own order, on a phone order too.
        // `accessTokenIssuedAt` is written in the same breath and is not
        // decoration: the link's TTL is counted from it, so an order whose
        // token is re-issued months later hands out a link that is alive, not
        // one that was dead before it was pasted into a chat (B-5 §4).
        ...(params.accessTokenHash
          ? {
              accessTokenHash: params.accessTokenHash,
              accessTokenIssuedAt: new Date(),
            }
          : {}),
        status: OrderStatus.PENDING,
        paymentStatus: PaymentStatus.PENDING,
        ...(params.paymentMethod ? { paymentMethod: params.paymentMethod } : {}),
        // The countdown after which an unpaid card order is auto-cancelled and
        // its stock returned. Only ONLINE/INSTALLMENTS carry one — cash on
        // delivery holds its reservation until an operator intervenes — so the
        // service passes null for those and this column stays null, which is
        // exactly what `findExpiredReservations` filters on.
        ...(params.reservationExpiresAt !== undefined
          ? { reservationExpiresAt: params.reservationExpiresAt }
          : {}),
        // TASK-643: the service classifies a phone order (NP ref → NOVA_POSHTA,
        // else OTHER); absent → the column default.
        ...(params.deliveryMethod ? { deliveryMethod: params.deliveryMethod } : {}),
        // TASK-1973: the point a PICKUP phone order is collected from.
        ...(params.pickupPointId ? { pickupPointId: params.pickupPointId } : {}),
        subtotal,
        discount: new Prisma.Decimal(0),
        shippingCost: shipping,
        tax: new Prisma.Decimal(0),
        addonsTotal: new Prisma.Decimal(0),
        total,
        balanceKop: openingBalanceKop(total),
        shippingAddress: params.shippingAddress as unknown as Prisma.InputJsonValue,
        billingAddress: billingAddressColumn(params.billingAddress),
        notes: params.notes ?? null,
        internalNotes: params.internalNotes ?? null,
        items: { create: itemData },
      },
      include: ORDERS_INCLUDE,
    });

    // The order's birth record. Unlike a self-service order this one HAS an
    // acting user — the operator who took the call — and recording them is the
    // whole point of an audit trail on manually-created orders.
    await tx.orderStatusHistory.create({
      data: {
        orderId: created.id,
        changeType: OrderHistoryChangeType.STATUS,
        fromStatus: null,
        toStatus: OrderStatus.PENDING,
        changedBy,
        ...(options.note ? { note: options.note } : {}),
      },
    });

    for (const item of params.items) {
      const count = await takeStock(tx, item.productId, item.quantity);
      if (count === 0) {
        throw stockTakenByRaceError(item.productId, item.name);
      }
    }

    return created as OrderWithItems;
  }

  /**
   * «Створити копію» (TASK-2048): optionally cancel the original, create the
   * copy, and move the money already paid — ONE transaction, so any failure
   * leaves the original exactly as it was.
   *
   * Order of operations, and why:
   * 1. Lock the original (orders before products — the money lock order). Under
   *    the lock its status is authoritative: «Скасувати» on an original that
   *    shipped or was cancelled meanwhile is a 409 before anything is written.
   * 2. Cancel it and RELEASE its stock — before the copy reserves, so the last
   *    unit on the shelf can move from the original to its copy.
   * 3. Create the copy (`copiedFromId`) and reserve its stock with the same
   *    conditional decrement as every order; a short line throws, rolling the
   *    cancel back with it.
   * 4. When the original is cancelled (now or before), «Залік»: what it still
   *    holds, capped by the copy's total ({@link offsetAmountKop}), goes OUT of
   *    it and IN to the copy; both are recomputed. The rest stays on the
   *    original as «Винні покупцю».
   * 5. `afterCopy` — the caller's writes that must commit with the copy (the
   *    «замінено» letter into the outbox). `replaced` is true only when THIS
   *    copy cancelled the original; an original cancelled long ago was not
   *    replaced by it, even though its money still moves.
   *
   * @throws NotFoundException when the original was deleted before the lock.
   * @throws ConflictException ORDER_COPY_ORIGINAL_NOT_CANCELLABLE, or a stock
   *   conflict of either half.
   */
  async createManualCopy(
    params: ManualOrderParams,
    copy: { sourceOrderId: string; cancelOriginal: boolean },
    changedBy: string | null,
    afterCopy?: (
      tx: Prisma.TransactionClient,
      created: OrderWithItems,
      outcome: { replaced: boolean },
    ) => Promise<void>,
  ): Promise<{ order: OrderWithItems; offsetKop: number; replaced: boolean }> {
    const { sourceOrderId, cancelOriginal } = copy;
    const replaced = cancelOriginal;
    const result = await this.prisma.$transaction(async (tx) => {
      const source = await this.money.lockOrder(tx, sourceOrderId);
      // The lock reads the row whatever its tombstone: one deleted after the
      // service's pre-read must not be cancelled, copied or offset.
      const live = await tx.order.findFirst({
        where: { id: sourceOrderId, deletedAt: null },
        select: { id: true },
      });
      if (!live) {
        throw new NotFoundException(`Order ${sourceOrderId} not found`);
      }
      if (cancelOriginal && !PRE_SHIPMENT_STATUSES.has(source.status)) {
        throw copyOriginalNotCancellableError(source.status);
      }

      const original = cancelOriginal
        ? await this.cancelAndRestockTx(tx, sourceOrderId, changedBy, {
            note: OrderHistoryNote.COPIED_TO_ORDER,
          })
        : null;
      if (!cancelOriginal) {
        // No status moved, but the original's timeline still says a copy was made.
        await tx.orderStatusHistory.create({
          data: {
            orderId: sourceOrderId,
            changeType: OrderHistoryChangeType.STATUS,
            fromStatus: source.status,
            toStatus: source.status,
            changedBy,
            note: OrderHistoryNote.COPIED_TO_ORDER,
          },
        });
      }

      const created = await this.createManualTx(tx, params, changedBy, {
        copiedFromId: sourceOrderId,
        note: OrderHistoryNote.COPY_OF_ORDER,
      });

      // The money moves off any cancelled original — cancelled now or before.
      const offsetFromOriginal = cancelOriginal || source.status === OrderStatus.CANCELLED;
      const offsetKop = offsetFromOriginal
        ? offsetAmountKop({
            ...(await this.money.totalsFromLedger(tx, sourceOrderId)),
            copyTotalKop: toCents(created.total),
          })
        : 0;
      if (offsetKop > 0) {
        await this.money.insertEntry(tx, {
          orderId: sourceOrderId,
          kind: MoneyEntryKind.OFFSET_TO_ORDER,
          amountKop: offsetKop,
          counterpartOrderId: created.id,
          actorId: changedBy,
        });
        await this.money.insertEntry(tx, {
          orderId: created.id,
          kind: MoneyEntryKind.OFFSET_FROM_ORDER,
          amountKop: offsetKop,
          counterpartOrderId: sourceOrderId,
          actorId: changedBy,
        });
      }
      await this.money.recompute(tx, sourceOrderId, changedBy);
      await this.money.recompute(tx, created.id, changedBy);

      const order = (await tx.order.findUniqueOrThrow({
        where: { id: created.id },
        include: ORDERS_INCLUDE,
      })) as OrderWithItems;
      if (afterCopy) {
        await afterCopy(tx, order, { replaced });
      }
      return { order, offsetKop, released: original?.items ?? [] };
    });

    // Both halves moved stock: the released lines and the reserved ones.
    await this.evictProductCaches([...result.released, ...result.order.items]);

    return {
      order: result.order,
      offsetKop: result.offsetKop,
      replaced,
    };
  }

  /**
   * «Заміна із заліком» (TASK-2049): create the order that replaces a return's
   * goods and pay it with the return's credit — ONE transaction, so any failure
   * leaves the original, the return and the shelf exactly as they were.
   *
   * 1. Lock the ORIGINAL order — the lock every payout, credit change and
   *    decision on its returns takes, so the return read next is authoritative
   *    and two clicks serialise (the second finds `replacementOrderId` set).
   * 2. Re-read the return under the lock: decided REPLACEMENT, APPROVED or
   *    RECEIVED, no replacement yet. A REPLACEMENT decided before the credit
   *    existed gets it computed and stored here.
   * 3. Create the replacement and reserve its stock like any manual order. It is
   *    NOT a copy (`copiedFromId` stays null).
   * 4. «Залік»: what the return still owes, capped by what the original holds
   *    ({@link replacementOffsetKop}), goes OUT of the original — on the return,
   *    so it counts as its payout — and IN to the replacement. A replacement
   *    cheaper than that is refused: the surplus would have no way out.
   * 5. Link the return to the replacement and recompute both orders.
   *
   * @throws NotFoundException when the order was deleted or the return is not its.
   * @throws ConflictException RETURN_NOT_REPLACEABLE, RETURN_REPLACEMENT_EXISTS,
   *   REPLACEMENT_CHEAPER_UNSUPPORTED, or a stock conflict.
   */
  async createManualReplacement(
    params: ManualOrderParams,
    replacement: { returnId: string; orderId: string },
    changedBy: string | null,
  ): Promise<{ order: OrderWithItems; offsetKop: number }> {
    const { returnId, orderId } = replacement;
    const result = await this.prisma.$transaction(async (tx) => {
      const source = await this.money.lockOrder(tx, orderId);
      const live = await tx.order.findFirst({
        where: { id: orderId, deletedAt: null },
        select: { id: true },
      });
      if (!live) {
        throw new NotFoundException(`Order ${orderId} not found`);
      }

      const ret = await tx.return.findFirst({
        where: { id: returnId, orderId },
        select: { decision: true, status: true, replacementOrderId: true, creditKop: true },
      });
      if (!ret) {
        throw returnNotFoundError();
      }
      if (ret.replacementOrderId !== null) {
        throw replacementExistsError();
      }
      if (!isReturnReplaceable(ret)) {
        throw returnNotReplaceableError();
      }

      let creditKop = ret.creditKop;
      if (creditKop === null) {
        creditKop = await computeReturnCredit(tx, orderId, returnId);
        await tx.return.update({ where: { id: returnId }, data: { creditKop } });
      }

      const created = await this.createManualTx(tx, params, changedBy, {
        note: OrderHistoryNote.REPLACEMENT_FOR_RETURN,
      });
      // No status moved, but the original's timeline says a replacement was made.
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus: source.status,
          toStatus: source.status,
          changedBy,
          note: OrderHistoryNote.REPLACEMENT_ORDER_CREATED,
        },
      });

      const offsetKop = replacementOffsetKop({
        creditKop,
        paidOutKop: await this.money.returnPaidOutKop(tx, returnId),
        ...(await this.money.totalsFromLedger(tx, orderId)),
      });
      const totalKop = toCents(created.total);
      if (totalKop < offsetKop) {
        throw replacementCheaperError(totalKop, offsetKop);
      }
      if (offsetKop > 0) {
        await this.money.insertEntry(tx, {
          orderId,
          kind: MoneyEntryKind.OFFSET_TO_ORDER,
          amountKop: offsetKop,
          returnId,
          counterpartOrderId: created.id,
          actorId: changedBy,
        });
        await this.money.insertEntry(tx, {
          orderId: created.id,
          kind: MoneyEntryKind.OFFSET_FROM_ORDER,
          amountKop: offsetKop,
          counterpartOrderId: orderId,
          actorId: changedBy,
        });
      }

      // Guarded on "no replacement yet" as well as by the lock above.
      const { count } = await tx.return.updateMany({
        where: { id: returnId, replacementOrderId: null },
        data: { replacementOrderId: created.id },
      });
      if (count === 0) {
        throw replacementExistsError();
      }

      await this.money.recompute(tx, orderId, changedBy);
      await this.money.recompute(tx, created.id, changedBy);

      const order = (await tx.order.findUniqueOrThrow({
        where: { id: created.id },
        include: ORDERS_INCLUDE,
      })) as OrderWithItems;
      return { order, offsetKop };
    });

    await this.evictProductCaches(result.order.items);

    return result;
  }

  /**
   * Find all orders for a user, newest first, with an optional status filter
   * (one or more statuses, TASK-217) and pagination. Runs the count and page
   * query in a single transaction.
   */
  async findByUserId(
    userId: string,
    query: OrderListQueryDto,
  ): Promise<{ orders: OrderWithItems[]; total: number }> {
    const page = query.page ?? DEFAULT_PAGE;
    const limit = query.limit ?? DEFAULT_LIMIT;
    const where: Prisma.OrderWhereInput = {
      userId,
      deletedAt: null,
      ...(query.status?.length ? { status: { in: query.status } } : {}),
    };

    const [total, orders] = await this.prisma.$transaction([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        include: ORDERS_INCLUDE,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return { orders: orders as OrderWithItems[], total };
  }

  /**
   * Admin — find orders across ALL users, newest first, with optional
   * `userId`, `status`, and created-at date-range filters plus pagination.
   * Runs the count and page query in a single transaction. Unlike
   * {@link findByUserId} this is not user-scoped.
   */
  async findAll(
    query: AdminOrderListQueryDto,
  ): Promise<{ orders: OrderWithItems[]; total: number }> {
    const page = query.page ?? DEFAULT_PAGE;
    const limit = query.limit ?? DEFAULT_LIMIT;

    const where = this.buildAdminWhere(query);

    // Allow-listed sort (TASK-147). The DTO `@IsIn` already rejects unknown
    // fields at the API boundary; this fallback is a defensive default. NOTE:
    // `status` sorts by the enum's alphabetical order in Postgres, not by
    // business lifecycle order — acceptable for the admin table MVP.
    const ALLOWED_SORT: Record<string, string> = {
      createdAt: 'createdAt',
      total: 'total',
      status: 'status',
    };
    const sortField = ALLOWED_SORT[query.sortBy ?? 'createdAt'] ?? 'createdAt';
    const sortOrder = query.sortOrder ?? 'desc';

    const [total, orders] = await this.prisma.$transaction([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        include: ADMIN_ORDERS_INCLUDE,
        orderBy: { [sortField]: sortOrder },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return { orders: orders as OrderWithItems[], total };
  }

  /**
   * The WHERE clause shared by the admin order list and its CSV export
   * (TASK-425).
   *
   * Extracted rather than copied, because the export's entire promise is "the
   * rows you are looking at". A second copy that drifted by one condition would
   * hand the operator a spreadsheet that silently disagrees with the screen it
   * came from — and a CSV gives no hint that it is the one lying.
   */
  private buildAdminWhere(query: AdminOrderListQueryDto): Prisma.OrderWhereInput {
    // TASK-787: whole Kyiv calendar days — from the start of `dateFrom`'s day to
    // the end of `dateTo`'s (exclusive next midnight). `new Date(dateTo)` was UTC
    // midnight, so `dateFrom = dateTo = today` matched nothing.
    const createdAt: Prisma.DateTimeFilter = {};
    if (query.dateFrom) createdAt.gte = kyivDayRange(query.dateFrom).start;
    if (query.dateTo) createdAt.lt = kyivDayRange(query.dateTo).end;

    const where: Prisma.OrderWhereInput = {
      deletedAt: null,
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.status?.length ? { status: { in: query.status } } : {}),
      ...(query.dateFrom || query.dateTo ? { createdAt } : {}),
    };

    // TASK-336: free-text search. An operator taking a phone call has an order
    // number, an email or a phone — never a UUID — and since TASK-338 the
    // customer's details may live on the ORDER (guest) rather than on a user row,
    // so both places have to be searched or half the orders become unfindable.
    //
    // The id arm is `startsWith` on a LOWERCASED term because every order before
    // TASK-2051 was shown by the first 8 characters of its uuid, uppercased — the
    // operator reads back "ABC12345" and the column holds "abc12345…". The human
    // number (TASK-2051) is its own arm, added only for a term that can be one.
    // Emails and phones use case-insensitive `contains`: a customer reads their
    // number aloud as "067 111 22 33" or "+380671112233", and a prefix match
    // would find neither.
    //
    // TASK-466: the two phone arms match the NORMALISED term. Since TASK-466 the
    // columns only ever hold `380XXXXXXXXX`, so `contains` on the raw term found
    // nothing at all whenever the operator typed the number the way the customer
    // dictates it — `050 111 2233` or `+380 50 111 2233`. Normalising the term
    // the same way the DTOs normalise the value puts both sides in one alphabet:
    // a full number matches exactly, a leading fragment (`0501` → `380501`)
    // matches as a prefix, and a trailing fragment (`1112233`, which normalises
    // to itself) still matches mid-string.
    if (query.search) {
      const term = query.search;
      const or: Prisma.OrderWhereInput[] = [
        { id: { startsWith: term.toLowerCase() } },
        { guestEmail: { contains: term, mode: 'insensitive' } },
        { user: { email: { contains: term, mode: 'insensitive' } } },
      ];

      const number = parseOrderNumber(term)?.number;
      if (number !== undefined) {
        or.push({ number });
      }

      // Only when the term actually carries digits — see SEARCH_PHONE_MIN_DIGITS
      // for why an unguarded `contains` here would return the whole table.
      if (phoneDigits(term).length >= SEARCH_PHONE_MIN_DIGITS) {
        const phoneTerm = normalizeUaPhone(term);
        or.push({ guestPhone: { contains: phoneTerm } });
        or.push({ user: { phone: { contains: phoneTerm } } });
      }

      where.OR = or;
    }

    // Every filter and preset below is one arm of `AND`, never an assignment to
    // `where.status` / `where.paymentStatus`: two filters writing the same key
    // silently swallow each other (TASK-579 — the `unpaidInTransit` preset used to
    // overwrite `?status=`), and a filter that is visibly on screen but absent
    // from the query is the worst of the possible outcomes. Prisma ANDs a
    // top-level `AND` with the top-level fields and with `OR`, so this composes
    // with the search too.
    const and: Prisma.OrderWhereInput[] = [];

    // TASK-248: active-but-unpaid ("in-transit") deep-link filter — the same
    // condition as DashboardRepository's unrealized-revenue figure, so the
    // tile's count and the rows behind the click are the same set.
    //
    // R2 A4 (TASK-2047): read from the money ledger — the order still owes
    // something (`balanceKop > 0`) and has not ended. That covers a partly paid
    // (PARTIALLY_PAID) order's remainder, which the old payment-status list
    // could not express, and stops a partly refunded order from looking unpaid.
    if (query.unpaidInTransit) {
      and.push({
        balanceKop: { gt: 0 },
        status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
      });
    }

    // TASK-425: the filters an operator actually reaches for — payment status,
    // payment method, and "has this been sitting too long".
    if (query.paymentStatus) and.push({ paymentStatus: query.paymentStatus });
    if (query.paymentMethod) and.push({ paymentMethod: query.paymentMethod });
    // TASK-648: how the order travels, and — for pickup — from where. The method
    // filter is multi-value (an operator reads "everything I hand over myself" as
    // PICKUP + COURIER); `countByDeliveryMethod` drops exactly this arm.
    if (query.deliveryMethod?.length) {
      and.push({ deliveryMethod: { in: [...query.deliveryMethod] } });
    }
    if (query.pickupPointId) and.push({ pickupPointId: query.pickupPointId });
    if (query.pendingOverdue) {
      // Same condition as DashboardRepository.pendingOver48hWhere() — PENDING,
      // not soft-deleted (already on `where`), created before the cut-off — so
      // the chip's rows are exactly the tile's count.
      and.push({
        status: OrderStatus.PENDING,
        createdAt: { lt: new Date(Date.now() - PENDING_STALE_HOURS * 60 * 60 * 1000) },
      });
    }
    // TASK-470 / 471: the derived-mark filters, in the same `AND` array.
    //
    // Each condition is written here EXACTLY as the B-1 catalogue states it, and
    // `orderDerivedLabels()` in the admin panel states it again for the row it
    // renders. The two are kept identical by the marks being derived on both
    // sides from the same columns, never stored: there is no third copy that can
    // go stale between them.
    // «Борг» (R2 A4): the goods are with the customer and the ledger says they
    // still owe — one definition, the same one `balanceKop` gives the order card.
    // A partly refunded order owes nothing unless its balance says so.
    if (query.hasDebt) {
      and.push({
        balanceKop: { gt: 0 },
        status: OrderStatus.DELIVERED,
      });
    }
    // «Переплата» (TASK-2395): the ledger says the shop owes the customer — any
    // status, a cancelled prepaid order included. The money flow report's
    // `owedToCustomer` balance counts exactly this set.
    if (query.owedToCustomer) and.push({ balanceKop: { lt: 0 } });
    // `gt` / `lte` against a single `now` taken here, so the two flags partition
    // the same set at the same instant rather than at two instants a query apart.
    // Rows with a NULL deadline match neither comparison — correct: an order with
    // no timed reservation is in neither state.
    const now = new Date();
    // The method test is a SET, not `= ONLINE` (review of plan 180): BNPL orders
    // carry a deadline as well (`resolveReservationDeadline` excludes only
    // ON_DELIVERY) and `findExpiredReservations` cancels them on
    // `IN (ONLINE, INSTALLMENTS)`. An ONLINE-only filter hid exactly the orders
    // the worker was about to cancel.
    if (query.awaitingPayment) {
      and.push({
        paymentMethod: { in: [...TIMED_RESERVATION_METHODS] },
        paymentStatus: PaymentStatus.PENDING,
        reservationExpiresAt: { gt: now },
      });
    }
    if (query.reservationExpired) {
      and.push({
        paymentMethod: { in: [...TIMED_RESERVATION_METHODS] },
        paymentStatus: PaymentStatus.PENDING,
        reservationExpiresAt: { lte: now },
      });
    }
    if (query.hasUnavailableItems) and.push(unavailableItemsWhere());
    // TASK-352 (c): «Оплачено після скасування» — the same predicate as the
    // dashboard tile (`DashboardRepository.paidAfterCancelOrderWhere`).
    if (query.paidAfterCancel) {
      and.push({
        status: OrderStatus.CANCELLED,
        paymentStatus: PaymentStatus.PAID,
        statusHistory: { some: { note: OrderHistoryNote.PAID_AFTER_CANCEL } },
      });
    }

    if (and.length > 0) where.AND = and;

    return where;
  }

  /**
   * Admin — how many orders of each delivery method match the CURRENT filters
   * (TASK-648), for the counters on the list's method chips.
   *
   * Standard facet semantics: every active filter applies EXCEPT the method
   * filter itself. Otherwise picking «Самовивіз» would zero every other chip and
   * the operator could no longer see what switching to it would show. The WHERE
   * is {@link buildAdminWhere} with that one key removed — never a hand-built
   * copy — so the counts and the rows cannot disagree on any other filter.
   *
   * All four methods are always present (0 when nothing matches): the chips are
   * fixed, and a missing key would read as "unknown", not "none".
   */
  async countByDeliveryMethod(
    query: AdminOrderExportQueryDto,
  ): Promise<Record<DeliveryMethod, number>> {
    const groups = await this.prisma.order.groupBy({
      by: ['deliveryMethod'],
      where: this.buildAdminWhere({ ...query, deliveryMethod: undefined }),
      _count: { _all: true },
    });

    const counts: Record<DeliveryMethod, number> = {
      NOVA_POSHTA: 0,
      PICKUP: 0,
      COURIER: 0,
      OTHER: 0,
    };
    for (const group of groups) {
      counts[group.deliveryMethod] = group._count._all;
    }
    return counts;
  }

  /**
   * Admin — every order matching the CURRENT filters, newest first, for the CSV
   * export (TASK-425). Capped at `take` rows by the caller.
   *
   * Unpaginated but never unbounded: the caller passes the cap. "Export
   * everything" over a shop's whole order history is one query holding the
   * entire table in memory while a string is built from it, so the cap is the
   * feature, not a limitation of it.
   */
  findAllForExport(query: AdminOrderExportQueryDto, take: number): Promise<AdminOrderExportRow[]> {
    return this.prisma.order.findMany({
      where: this.buildAdminWhere(query),
      // Always newest-first: an export has no column headers to sort by yet, and
      // the newest orders are the ones an operator opens a spreadsheet for.
      orderBy: { createdAt: 'desc' },
      take,
      select: ORDER_EXPORT_SELECT,
    }) as Promise<AdminOrderExportRow[]>;
  }

  /**
   * Admin — find a single order by ID with the owning user joined (account
   * email + name), or null if it does not exist. Mirrors {@link findById} but
   * uses {@link ADMIN_ORDERS_INCLUDE}; called from `OrderService.adminGetOrder`
   * so admin detail responses carry customer data (TASK-125).
   */
  findByIdForAdmin(orderId: string): Promise<OrderWithItems | null> {
    return this.prisma.order.findFirst({
      where: { id: orderId, deletedAt: null },
      include: ADMIN_ORDERS_INCLUDE,
    }) as Promise<OrderWithItems | null>;
  }

  /**
   * Find a single order by ID, or null if it does not exist. Excludes
   * soft-deleted orders (`deletedAt IS NOT NULL`). Because every mutating path
   * (`updateStatus`, `cancelAndRestock`) is gated behind a service
   * call to this method, soft-deleted orders are uniformly unreachable.
   */
  findById(orderId: string): Promise<OrderWithItems | null> {
    return this.prisma.order.findFirst({
      where: { id: orderId, deletedAt: null },
      include: ORDERS_INCLUDE,
    }) as Promise<OrderWithItems | null>;
  }

  /**
   * Update an order's status and payment status in a single atomic write.
   * Ownership, transition validity, and the status→paymentStatus coupling are
   * computed by the service (TASK-123) before this is called; the repository
   * only persists the two columns the service hands it.
   *
   * When `evictProductStockCaches` is set the affected products' detail caches
   * are evicted afterwards (TASK-254): a plain status transition that crosses
   * the pre-shipment boundary (e.g. PROCESSING→SHIPPED, or CANCELLED→PROCESSING)
   * changes each line-item product's DERIVED reserved/physical figures without
   * touching `stock`, so the cached `ProductEntity` on `GET /products/admin/:id`
   * would otherwise serve stale reserved/physical for up to the TTL. The service
   * owns the boundary-crossing decision (it knows PRE_SHIPMENT_STATUSES); the
   * repository just reuses the same {@link evictProductCaches} helper the
   * restock/revive paths use.
   *
   * TASK-332: when `expectedUpdatedAt` is supplied the write becomes CONDITIONAL
   * on the row still carrying that version — `updateMany ... WHERE updatedAt = ?`
   * rather than a bare `update`. The service already compared versions before
   * calling, but that read sits outside this transaction: two admins who click at
   * the same moment both pass it. Making the version part of the WHERE moves the
   * arbitration into the row lock, exactly as `cancelAndRestock` does with
   * `restockedAt IS NULL`. The loser affects zero rows, throws, and appends no
   * history — which is the point, since the history row is the evidence that a
   * change happened.
   *
   * TASK-2050: `refusal` («Відмова / не забрав») is written in that same statement,
   * so the reason can never land without the cancel or the other way round. And an
   * order that LEAVES CANCELLED has its refusal cleared here: a revived order is no
   * longer a refused parcel.
   */
  async updateStatus(
    orderId: string,
    fromStatus: OrderStatus,
    toStatus: OrderStatus,
    paymentStatus: PaymentStatus,
    changedBy: string | null,
    options: {
      evictProductStockCaches?: boolean;
      expectedUpdatedAt?: Date;
      /** TASK-788: a flag on the history row (e.g. SHIPPED_UNPAID); the service decides. */
      note?: OrderHistoryNote;
      /** TASK-2050: why the shipped parcel was refused, stored with the status. */
      refusal?: { reason: OrderRefusalReason; note: string | null };
    } = {},
  ): Promise<OrderWithItems> {
    // TASK-251: converted from a bare update to a $transaction so the status
    // change and its audit-log row commit (or roll back) together. `fromStatus`
    // is supplied by the service (which already loaded it to decide this is a
    // plain transition), not re-read here — see plan 134 Design Decision 4.
    const expectedUpdatedAt = options.expectedUpdatedAt;
    const data = {
      status: toStatus,
      paymentStatus,
      ...refusalColumns(fromStatus, options.refusal),
    };
    const updated = (await this.prisma.$transaction(async (tx) => {
      // R2 A4: the order row first — the one lock order every money writer
      // follows — because the status change re-derives the balance below.
      await this.money.lockOrder(tx, orderId);
      if (expectedUpdatedAt) {
        const { count } = await tx.order.updateMany({
          where: { id: orderId, updatedAt: expectedUpdatedAt },
          data,
        });
        if (count === 0) {
          throw staleOrderError();
        }
      } else {
        await tx.order.update({
          where: { id: orderId },
          data,
        });
      }
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus,
          toStatus,
          changedBy,
          ...(options.note ? { note: options.note } : {}),
        },
      });
      // The balance depends on the status (nothing is due on a CANCELLED order).
      await this.money.recompute(tx, orderId, changedBy);
      return tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: ORDERS_INCLUDE,
      });
    })) as OrderWithItems;

    if (options.evictProductStockCaches) {
      await this.evictProductCaches(updated.items);
    }

    return updated;
  }

  /**
   * Cancel an order and return the reserved stock to inventory in a single
   * transaction. Stock is decremented when an order is created (PENDING), so a
   * cancellation must give it back, otherwise abandoned/cancelled orders would
   * permanently erode availability. Cancellation is only permitted from PENDING
   * (enforced by the service), and PENDING orders always hold a decrement, so
   * the increment here is exactly symmetric to {@link createFromCart}.
   *
   * Until Stripe (TASK-034) lands this is the manual counterpart to the admin
   * payment-status action: marking paid keeps the stock, cancel releases it.
   *
   * CONCURRENCY (TASK-315). The cancellation is decided by the conditional
   * `updateMany` BELOW, not by the caller's earlier status read. Both callers
   * (`OrderService.cancelOrder` and the admin `updateStatus` auto-restock branch)
   * read the order first and check it is cancellable — but that read is outside
   * this transaction, so two concurrent cancels of the same order (a double
   * click, a client retry on a flaky connection, two open tabs) would both pass
   * that check, both reach here, and both credit the stock back. One decrement,
   * two increments: phantom inventory, which is then oversold to a customer who
   * will never receive it.
   *
   * `restockedAt IS NULL` is the invariant "this order's reservation has not been
   * given back yet" (createFromCart never sets it; reviveAndReserve clears it), so
   * making the stamp itself the guard is exactly the check we need. Under READ
   * COMMITTED the second transaction blocks on the winner's row lock, re-evaluates
   * the WHERE after it commits, matches zero rows, and aborts before touching any
   * product. The loser never increments anything.
   *
   * TASK-627: a live order whose hold ORDER_RESERVATION_EXPIRY=release already
   * gave back is cancelled through a second arbiter (`restockedAt IS NOT NULL`
   * on a pre-shipment status) that credits NO stock — the units are on the shelf
   * already — but still releases the promo slot and writes the history row.
   *
   * @throws ConflictException when the stock was already returned, or (TASK-332)
   *   when `expectedUpdatedAt` no longer matches the stored row.
   */
  async cancelAndRestock(
    orderId: string,
    changedBy: string | null,
    options: { expectedUpdatedAt?: Date } = {},
  ): Promise<OrderWithItems> {
    const updated = await this.prisma.$transaction((tx) =>
      this.cancelAndRestockTx(tx, orderId, changedBy, options),
    );

    // Restock changed position stock — evict the same caches as createFromCart.
    await this.evictProductCaches(updated.items);

    return updated;
  }

  /**
   * The body of {@link cancelAndRestock} inside a caller's transaction
   * (TASK-2048: «Створити копію» cancels the original before creating the copy,
   * in one transaction). `note` lands on the cancel's history row.
   */
  private async cancelAndRestockTx(
    tx: Prisma.TransactionClient,
    orderId: string,
    changedBy: string | null,
    options: { expectedUpdatedAt?: Date; note?: OrderHistoryNote } = {},
  ): Promise<OrderWithItems> {
    const expectedUpdatedAt = options.expectedUpdatedAt;
    // R2 A4: lock the order row first (orders → products, the money lock order).
    await this.money.lockOrder(tx, orderId);
    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: ORDERS_INCLUDE,
    });

    // The arbiter. Runs BEFORE any stock write, so a losing concurrent cancel
    // cannot credit inventory on its way out. TASK-228: restockedAt also tells a
    // later revive that this order's stock was given back and must be re-reserved.
    // TASK-332: the caller's version joins the condition, so a lost update loses
    // here too rather than silently winning.
    const { count } = await tx.order.updateMany({
      where: {
        id: orderId,
        restockedAt: null,
        ...(expectedUpdatedAt ? { updatedAt: expectedUpdatedAt } : {}),
      },
      data: { status: OrderStatus.CANCELLED, restockedAt: new Date() },
    });

    // TASK-627: a LIVE order whose hold ORDER_RESERVATION_EXPIRY=release already
    // gave back. Its stock is on the shelf, so this cancel credits nothing — but
    // it is still a cancel (the customer's own used to answer 409 «already
    // returned»), and the promo slot still goes back. Same row-lock arbiter
    // shape: `restockedAt IS NOT NULL` on a pre-shipment status, so a second
    // cancel, or a payment that re-took the stock first, matches nothing.
    const releasedHold =
      count === 0
        ? (
            await tx.order.updateMany({
              where: {
                id: orderId,
                restockedAt: { not: null },
                status: { in: [...PRE_SHIPMENT_STATUSES] },
                ...(expectedUpdatedAt ? { updatedAt: expectedUpdatedAt } : {}),
              },
              data: { status: OrderStatus.CANCELLED },
            })
          ).count > 0
        : false;

    if (count === 0 && !releasedHold) {
      // Two different failures share one zero-row outcome, and the operator
      // needs to be told which: "someone already cancelled this" and "someone
      // edited this while you were deciding" call for different next moves. The
      // freshly-read row above is inside this transaction, so it is authoritative.
      if (expectedUpdatedAt && order.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        throw staleOrderError();
      }
      throw new ConflictException('This order’s stock has already been returned to inventory');
    }

    if (!releasedHold) {
      for (const item of order.items) {
        await returnStock(tx, item.productId, item.quantity);
      }
    }

    // TASK-771: the promo slot goes back with the stock, behind the same arbiter.
    await this.releaseRedemption(tx, orderId);

    // TASK-251: audit row — the pre-cancel status (read via the existing
    // findUniqueOrThrow above) is the fromStatus, so no extra read is needed.
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        changeType: OrderHistoryChangeType.STATUS,
        fromStatus: order.status,
        toStatus: OrderStatus.CANCELLED,
        changedBy,
        ...(options.note ? { note: options.note } : {}),
      },
    });

    // Nothing is due on a cancelled order: money kept on it is owed back.
    await this.money.recompute(tx, orderId, changedBy);

    return (await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: ORDERS_INCLUDE,
    })) as OrderWithItems;
  }

  /**
   * «Посилку повернуто на склад» (TASK-2575): credit a refused parcel's units back to
   * stock, exactly once.
   *
   * A cancel after shipment does not restock (the parcel is with the carrier), and a
   * CANCELLED order cannot open a return — so before this the units the order
   * decremented were lost to inventory for good. {@link parcelReturnRefusal} decides
   * whether it may happen, on facts read under the order-row lock (orders first, the
   * money lock order). `restockedAt IS NULL` is then the arbiter, as in
   * {@link cancelAndRestockTx}: a concurrent second call blocks on the lock, re-reads
   * the stamped row and is refused before touching any product. The stamp also makes
   * a later revive (CANCELLED → live) re-reserve the stock, as for any restocked
   * cancel. The promo redemption is NOT touched: the cancel already settled it.
   *
   * @throws ParcelReturnRefusedError — nothing written.
   */
  async returnParcelToStock(orderId: string, changedBy: string | null): Promise<OrderWithItems> {
    const updated = (await this.prisma.$transaction(async (tx) => {
      // `lockOrder` answers a missing row with an HTTP 404; the domain refusal is
      // raised first so the service owns the mapping.
      const exists = await tx.order.findFirst({
        where: { id: orderId, deletedAt: null },
        select: { id: true },
      });
      if (!exists) {
        throw new ParcelReturnRefusedError('ORDER_NOT_FOUND');
      }
      await this.money.lockOrder(tx, orderId);

      const facts = await this.readParcelReturnFacts(orderId, tx);
      const refusal = facts ? parcelReturnRefusal(facts) : 'ORDER_NOT_FOUND';
      if (refusal) {
        throw new ParcelReturnRefusedError(refusal);
      }

      // The arbiter. Runs BEFORE any stock write.
      const { count } = await tx.order.updateMany({
        where: { id: orderId, status: OrderStatus.CANCELLED, restockedAt: null },
        data: { restockedAt: new Date() },
      });
      if (count === 0) {
        throw new ParcelReturnRefusedError('ALREADY_RETURNED');
      }

      const lines = await tx.orderItem.findMany({
        where: { orderId },
        select: { productId: true, quantity: true },
      });
      // The same per-line credit cancelAndRestockTx gives back.
      for (const item of lines) {
        await returnStock(tx, item.productId, item.quantity);
      }

      await tx.orderStatusHistory.create({
        data: {
          orderId,
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus: OrderStatus.CANCELLED,
          toStatus: OrderStatus.CANCELLED,
          changedBy,
          note: OrderHistoryNote.PARCEL_RETURNED_TO_STOCK,
        },
      });

      return tx.order.findUniqueOrThrow({ where: { id: orderId }, include: ORDERS_INCLUDE });
    })) as OrderWithItems;

    // Stock changed — evict the same caches cancelAndRestock does.
    await this.evictProductCaches(updated.items);

    return updated;
  }

  /**
   * «Оплачу при отриманні» (TASK-2083): switch an unpaid card order to cash on
   * delivery, in one transaction under the order-row lock.
   *
   * {@link payOnDeliveryRefusal} decides on facts re-read under the lock — the
   * reservation worker's cancel and a LiqPay outcome take the same lock, so
   * whichever comes second sees what the first wrote. The write itself is
   * conditional on the hold still being live, as a second arbiter.
   *
   * What moves: the method (ON_DELIVERY) and the deadline (lifted — a
   * cash-on-delivery hold is indefinite, so the worker never picks it up again);
   * PENDING attempts become EXPIRED (a refused one stays FAILED, as the bank's
   * answer); a current → current STATUS row carries `PAY_ON_DELIVERY_CHOSEN`; the
   * ledger re-derives the payment status (a refused card no longer reads FAILED
   * on a cash-on-delivery order). `onSwitched` runs last, on the switched row,
   * so the shop's ping commits with the switch or not at all.
   *
   * @throws PayOnDeliveryRefusedError — nothing written.
   */
  async switchToPayOnDelivery(
    orderId: string,
    changedBy: string | null,
    now: Date,
    onSwitched: (tx: Prisma.TransactionClient, order: OrderWithItems) => Promise<void>,
  ): Promise<OrderWithItems> {
    return (await this.prisma.$transaction(async (tx) => {
      // `lockOrder` answers a missing row with an HTTP 404; the domain refusal is
      // raised first so the service owns the mapping.
      const exists = await tx.order.findFirst({
        where: { id: orderId, deletedAt: null },
        select: { id: true },
      });
      if (!exists) {
        throw new PayOnDeliveryRefusedError('ORDER_NOT_FOUND');
      }
      await this.money.lockOrder(tx, orderId);

      const facts = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        select: {
          paymentMethod: true,
          paymentStatus: true,
          paidKop: true,
          status: true,
          restockedAt: true,
          reservationExpiresAt: true,
          deliveryMethod: true,
        },
      });
      const refusal = payOnDeliveryRefusal(facts, now);
      if (refusal) {
        throw new PayOnDeliveryRefusedError(refusal);
      }

      const { count } = await tx.order.updateMany({
        where: {
          id: orderId,
          paymentMethod: { in: [...TIMED_RESERVATION_METHODS] },
          restockedAt: null,
          reservationExpiresAt: { gt: now },
        },
        data: { paymentMethod: PaymentMethod.ON_DELIVERY, reservationExpiresAt: null },
      });
      if (count === 0) {
        throw new PayOnDeliveryRefusedError('DEADLINE_PASSED');
      }

      // Same set as `PaymentRepository.markExpiredByOrderId`.
      await tx.payment.updateMany({
        where: { orderId, status: PaymentAttemptStatus.PENDING },
        data: { status: PaymentAttemptStatus.EXPIRED },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId,
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus: facts.status,
          toStatus: facts.status,
          changedBy,
          note: OrderHistoryNote.PAY_ON_DELIVERY_CHOSEN,
        },
      });

      await this.money.recompute(tx, orderId, changedBy);

      const switched = (await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: ORDERS_INCLUDE,
      })) as OrderWithItems;
      await onSwitched(tx, switched);
      return switched;
    })) as OrderWithItems;
  }

  /**
   * The facts {@link parcelReturnRefusal} judges (TASK-2575), or null for a missing /
   * deleted order. The cancel that counts is the latest STATUS row INTO CANCELLED —
   * `fromStatus` not CANCELLED, so the CANCELLED → CANCELLED rows (this action's own,
   * a copy's) never stand in for it. Admin detail reads it outside a transaction for
   * `canReturnParcel`; {@link returnParcelToStock} under the order-row lock.
   */
  async readParcelReturnFacts(
    orderId: string,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<ParcelReturnFacts | null> {
    const order = await client.order.findFirst({
      where: { id: orderId, deletedAt: null },
      select: {
        status: true,
        restockedAt: true,
        statusHistory: {
          where: {
            changeType: OrderHistoryChangeType.STATUS,
            toStatus: OrderStatus.CANCELLED,
            fromStatus: { not: OrderStatus.CANCELLED },
          },
          orderBy: { changedAt: 'desc' },
          take: 1,
          select: { fromStatus: true },
        },
        returns: {
          where: { status: { not: ReturnStatus.REJECTED } },
          take: 1,
          select: { id: true },
        },
      },
    });
    if (!order) {
      return null;
    }
    return {
      status: order.status,
      restockedAt: order.restockedAt,
      cancelledFrom: order.statusHistory[0]?.fromStatus ?? null,
      hasOpenReturn: order.returns.length > 0,
    };
  }

  /**
   * Revive a restocked (auto-cancelled) order into a live status, re-reserving
   * its stock in the same transaction (TASK-228). The inverse of
   * {@link cancelAndRestock}: each line decrements product stock with the same
   * conditional `WHERE stock >= quantity` guard as {@link createFromCart}, so a
   * revive can never oversell — if the stock was sold in the meantime the whole
   * transaction rolls back and the order stays CANCELLED/REFUNDED.
   *
   * @throws ConflictException when any line no longer has enough stock.
   */
  async reviveAndReserve(
    orderId: string,
    status: OrderStatus,
    paymentStatus: PaymentStatus,
    changedBy: string | null,
    options: { expectedUpdatedAt?: Date } = {},
  ): Promise<OrderWithItems> {
    const expectedUpdatedAt = options.expectedUpdatedAt;
    const updated = (await this.prisma.$transaction(async (tx) => {
      // R2 A4: lock the order row first (orders → products, the money lock order).
      await this.money.lockOrder(tx, orderId);
      const order = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: ORDERS_INCLUDE,
      });

      // TASK-332: refuse a lost update BEFORE any stock is decremented — a revive
      // that loses the race must not leave the warehouse short.
      if (expectedUpdatedAt && order.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
        throw staleOrderError();
      }

      // TASK-627: claim the released hold BEFORE any stock moves. Since a late
      // payment can now re-take it too (applyPaymentOutcome, `stockHold:
      // released`), two paths race for the same `restockedAt`; each claims it on
      // `IS NOT NULL` under the row lock, so the second finds nothing to re-take
      // and decrements nothing. `status` joins the claim so the history row's
      // fromStatus is still the truth.
      const { count: claimed } = await tx.order.updateMany({
        where: { id: orderId, status: order.status, restockedAt: { not: null } },
        data: { restockedAt: null },
      });
      if (claimed === 0) {
        throw new ConflictException(
          'This order’s stock has already been reserved again, or the order changed; reload it',
        );
      }

      for (const item of order.items) {
        const count = await takeStock(tx, item.productId, item.quantity);
        if (count === 0) {
          throw new ConflictException(
            `Insufficient stock for "${item.product.name}" — cannot revive the order`,
          );
        }
      }

      // TASK-771: re-claim the promo slot the cancel released, or refuse the revive.
      await this.reclaimRedemption(tx, order);

      // TASK-251: audit row — the pre-revive status (e.g. CANCELLED, from the
      // findUniqueOrThrow above) is the fromStatus; the revived status is the to.
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          changeType: OrderHistoryChangeType.STATUS,
          fromStatus: order.status,
          toStatus: status,
          changedBy,
        },
      });

      await tx.order.update({
        where: { id: orderId },
        data: {
          status,
          paymentStatus,
          restockedAt: null,
          // TASK-2050: leaving CANCELLED, the order is no longer a refused parcel.
          ...refusalColumns(order.status),
        },
      });
      // A live order is due again: the balance moves with the status.
      await this.money.recompute(tx, orderId, changedBy);
      return tx.order.findUniqueOrThrow({ where: { id: orderId }, include: ORDERS_INCLUDE });
    })) as OrderWithItems;

    // Reservation changed position stock — evict the same caches as createFromCart.
    await this.evictProductCaches(updated.items);

    return updated;
  }

  /**
   * Give an overdue unpaid order's stock back WITHOUT cancelling it
   * (ORDER_RESERVATION_EXPIRY=release, TASK-627).
   *
   * The arbiter is the one {@link cancelAndRestock} uses — `restockedAt IS NULL`
   * — joined by the reconcile worker's own selection (deadline passed, still
   * unpaid — PENDING, or FAILED after a refused card (TASK-2081) — pre-shipment,
   * not deleted). It runs as the FIRST write, so it takes
   * the row lock: a payment committing first leaves nothing to match (it is PAID
   * and its deadline is lifted), and a second release matches nothing either. The
   * loser credits no stock and reports `false`.
   *
   * What moves: `restockedAt` is stamped (the order now shows in «Позиція
   * недоступна»), the deadline is lifted (the worker must not pick it up again,
   * and a new checkout must not hand LiqPay an `expired_date` in the past), and
   * each line goes back to stock. What does NOT: the status, the payment status,
   * the payment attempts, the promo slot (the order may still be paid at the
   * price it was placed at), the status history (no status changed).
   */
  async releaseReservation(orderId: string, deadline: Date): Promise<boolean> {
    const released = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: {
          id: orderId,
          restockedAt: null,
          reservationExpiresAt: { not: null, lte: deadline },
          paymentStatus: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
          status: { in: [...PRE_SHIPMENT_STATUSES] },
          deletedAt: null,
        },
        data: { restockedAt: deadline, reservationExpiresAt: null },
      });
      if (count === 0) return null;

      const lines = await tx.orderItem.findMany({
        where: { orderId },
        select: { productId: true, quantity: true },
      });
      for (const line of lines) {
        await returnStock(tx, line.productId, line.quantity);
      }

      return tx.order.findUniqueOrThrow({ where: { id: orderId }, include: ORDERS_INCLUDE });
    });

    if (!released) return false;

    // Stock went back on sale — evict exactly as a cancel-restock does.
    await this.evictProductCaches((released as OrderWithItems).items);
    return true;
  }

  /**
   * Re-take the stock of every line, all or nothing, inside the caller's
   * transaction (TASK-627: a late payment on a released hold).
   *
   * Each line decrements with the creation-time oversell guard. Unlike
   * {@link reviveAndReserve} a short line does NOT throw — the caller is a
   * payment, and the money is a fact that must be recorded either way — so the
   * lines already taken are put back in the same transaction and `false` says
   * nothing was reserved.
   */
  private async tryReserveLines(tx: Prisma.TransactionClient, orderId: string): Promise<boolean> {
    const lines = await tx.orderItem.findMany({
      where: { orderId },
      select: { productId: true, quantity: true },
    });

    const taken: { productId: string; quantity: number }[] = [];
    for (const line of lines) {
      const count = await takeStock(tx, line.productId, line.quantity);
      if (count === 0) {
        for (const done of taken) {
          await returnStock(tx, done.productId, done.quantity);
        }
        return false;
      }
      taken.push(line);
    }

    return true;
  }

  /**
   * Update the operator-editable, lifecycle-neutral fields of an order
   * (TASK-335 / TASK-336).
   *
   * Only keys the caller actually supplied are written, so "set a waybill" never
   * silently clears the internal notes. An explicit `null` DOES clear — that is
   * the difference between an absent key and a null one, and the DTO turns an
   * empty string into null precisely so a cleared field reads as cleared.
   *
   * No history row: `OrderStatusHistory` records STATUS and PAYMENT_STATUS
   * changes, and stretching it to cover free-text edits would blur what the
   * timeline means.
   *
   * TASK-786: the delivery address (TASK-341) is written by the SAME statement.
   * It used to be a second write, and the controller spent the version token on
   * whichever ran first, so the waybill half went through unguarded and could
   * silently overwrite another operator's. One `UPDATE … WHERE` is atomic: every
   * field lands or none does. An address edit also re-checks the pre-shipment
   * rule in that WHERE, so a shipment committed after the service's read cannot
   * be edited.
   *
   * @throws ConflictException `ORDER_STALE` when the guarded row no longer
   *   matches (`expectedUpdatedAt`, or the order left the pre-shipment statuses
   *   under an address edit).
   */
  async updateDetails(
    orderId: string,
    fields: {
      trackingNumber?: string | null;
      internalNotes?: string | null;
      shippingAddress?: AddressDto | ShippingAddressData;
      deliveryMethod?: DeliveryMethod;
      pickupPointId?: string | null;
      shippingCost?: number;
    },
    options: {
      expectedUpdatedAt?: Date;
      changedBy?: string;
      /**
       * The operator holds `payments:correct` (TASK-2375) — decided by the
       * caller; this class never looks permissions up.
       */
      mayCorrectPayments?: boolean;
      /** The operator saw and accepted the balance change (TASK-2375). */
      confirmBalanceChange?: boolean;
    } = {},
  ): Promise<OrderWithItems> {
    const data: Prisma.OrderUncheckedUpdateManyInput = {};
    if (fields.shippingAddress !== undefined) {
      data.shippingAddress = fields.shippingAddress as unknown as Prisma.InputJsonValue;
    }
    if (fields.deliveryMethod !== undefined) data.deliveryMethod = fields.deliveryMethod;
    if (fields.pickupPointId !== undefined) data.pickupPointId = fields.pickupPointId;
    if (fields.trackingNumber !== undefined) data.trackingNumber = fields.trackingNumber;
    if (fields.internalNotes !== undefined) data.internalNotes = fields.internalNotes;

    const expectedUpdatedAt = options.expectedUpdatedAt;
    const deliveryEdit =
      fields.shippingAddress !== undefined ||
      fields.deliveryMethod !== undefined ||
      fields.pickupPointId !== undefined ||
      fields.shippingCost !== undefined;
    const guard: Prisma.OrderWhereInput = {
      ...(expectedUpdatedAt ? { updatedAt: expectedUpdatedAt } : {}),
      ...(deliveryEdit ? { status: { in: [...PRE_SHIPMENT_STATUSES] } } : {}),
    };

    if (fields.shippingCost !== undefined) {
      return this.updateDetailsWithShipping(orderId, data, guard, fields.shippingCost, {
        changedBy: options.changedBy ?? null,
        mayCorrectPayments: options.mayCorrectPayments === true,
        confirmBalanceChange: options.confirmBalanceChange === true,
      });
    }

    // A request that changes none of these fields is a read, not a write — and a
    // guarded `updateMany` with an empty `data` would neither express the version
    // check meaningfully nor leave the row alone.
    if (Object.keys(data).length === 0) {
      return this.prisma.order.findUniqueOrThrow({
        where: { id: orderId },
        include: ADMIN_ORDERS_INCLUDE,
      }) as Promise<OrderWithItems>;
    }

    if (Object.keys(guard).length > 0) {
      const { count } = await this.prisma.order.updateMany({
        where: { id: orderId, ...guard },
        data,
      });
      if (count === 0) {
        throw staleOrderError();
      }
    } else {
      await this.prisma.order.update({ where: { id: orderId }, data });
    }

    return this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: ADMIN_ORDERS_INCLUDE,
    }) as Promise<OrderWithItems>;
  }

  /**
   * {@link updateDetails} when the shipping cost changes (TASK-1973, AD-ORD-86):
   * the cost, the total and the balance move together or not at all.
   *
   * The order row is locked FIRST — the money lock order every ledger writer
   * follows — and the total is re-derived from the row read under that lock:
   * `total − old shippingCost + new`. Goods, discount and add-ons are left as
   * they are, so nothing but the delivery line can move. Then
   * {@link OrderMoneyRepository.recompute} re-derives `balanceKop` and the
   * payment status from the ledger: an order already paid for its goods now
   * owes the delivery, and the card shows it as a debt.
   *
   * ── Money received makes it a money correction (TASK-2375) ────────────────
   * Once any money came in, a new total silently moves the balance (a debt, or
   * «Винні покупцю») and the payment status. So a price change there needs
   * `payments:correct` (403 otherwise) and the operator's explicit confirmation
   * of the numbers (409 with `balanceChange` otherwise). Both are decided here,
   * under the lock, from the row read under it — a receipt that lands between
   * the panel's read and this write is still seen.
   */
  private async updateDetailsWithShipping(
    orderId: string,
    data: Prisma.OrderUncheckedUpdateManyInput,
    guard: Prisma.OrderWhereInput,
    shippingCost: number,
    gate: { changedBy: string | null; mayCorrectPayments: boolean; confirmBalanceChange: boolean },
  ): Promise<OrderWithItems> {
    return this.prisma.$transaction(async (tx) => {
      await this.money.lockOrder(tx, orderId);
      const current = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
        select: {
          total: true,
          shippingCost: true,
          paidKop: true,
          refundedKop: true,
          returnCreditKop: true,
          balanceKop: true,
          status: true,
        },
      });
      const shipping = new Prisma.Decimal(shippingCost.toString());
      const total = new Prisma.Decimal(current.total.toString())
        .minus(new Prisma.Decimal(current.shippingCost.toString()))
        .plus(shipping);

      // A live LiqPay link is signed for the CURRENT total: re-pricing under it
      // would let the buyer pay the old amount (review R3, TASK-2373). Read under
      // the order lock, which the payment callback takes too.
      if (!total.equals(current.total)) {
        const live = await tx.payment.count({
          where: { orderId, status: PaymentAttemptStatus.PENDING },
        });
        if (live > 0) throw orderPaymentInProgressError();

        if (current.paidKop > 0) {
          if (!gate.mayCorrectPayments) throw orderPriceChangeForbiddenError();
          if (!gate.confirmBalanceChange) {
            const totalAfterKop = toCents(total);
            throw new OrderBalanceChangeUnconfirmedException({
              totalBeforeKop: toCents(current.total),
              totalAfterKop,
              balanceBeforeKop: current.balanceKop,
              // The same derivation `recompute` writes after the update.
              balanceAfterKop: deriveBalance({
                totalKop: totalAfterKop,
                returnCreditKop: current.returnCreditKop,
                paidKop: current.paidKop,
                refundedKop: current.refundedKop,
                orderStatus: current.status,
              }),
            });
          }
        }
      }

      const { count } = await tx.order.updateMany({
        where: { id: orderId, ...guard },
        data: { ...data, shippingCost: shipping, total },
      });
      if (count === 0) {
        throw staleOrderError();
      }

      await this.money.recompute(tx, orderId, gate.changedBy);

      return tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: ADMIN_ORDERS_INCLUDE,
      });
    }) as Promise<OrderWithItems>;
  }

  /**
   * The original of «Створити копію» (TASK-2048): buyer, delivery, money held,
   * and every line with its product as the catalogue has it NOW — deleted ones
   * included, so the copy form can say what was dropped and why.
   */
  async findCopySource(orderId: string): Promise<OrderCopySource | null> {
    return this.prisma.order.findFirst({
      where: { id: orderId, deletedAt: null },
      select: {
        id: true,
        number: true,
        status: true,
        restockedAt: true,
        userId: true,
        user: {
          select: { id: true, email: true, firstName: true, lastName: true, phone: true },
        },
        guestEmail: true,
        guestPhone: true,
        guestName: true,
        paymentMethod: true,
        deliveryMethod: true,
        pickupPointId: true,
        shippingAddress: true,
        shippingCost: true,
        notes: true,
        paidKop: true,
        refundedKop: true,
        items: {
          orderBy: { createdAt: 'asc' },
          select: {
            productId: true,
            quantity: true,
            product: { select: COPY_SOURCE_PRODUCT_SELECT },
          },
        },
      },
    });
  }

  /**
   * What «Заміна із заліком» starts from (TASK-2049): the return with its lines
   * priced as the catalogue has them NOW, its credit and payouts, and the
   * original order as {@link findCopySource} reads it. Null for an unknown
   * return or one whose order was deleted.
   *
   * A read for the draft and for the service's fast refusals — nothing here is
   * authoritative: {@link createManualReplacement} re-reads it all under the lock.
   */
  async findReplacementSource(returnId: string): Promise<ReplacementSource | null> {
    const ret = await this.prisma.return.findUnique({
      where: { id: returnId },
      select: {
        id: true,
        orderId: true,
        status: true,
        decision: true,
        replacementOrderId: true,
        creditKop: true,
        items: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            quantity: true,
            orderItem: {
              select: { productId: true, product: { select: COPY_SOURCE_PRODUCT_SELECT } },
            },
          },
        },
      },
    });
    if (!ret) {
      return null;
    }
    const order = await this.findCopySource(ret.orderId);
    if (!order) {
      return null;
    }
    return {
      returnId: ret.id,
      status: ret.status,
      decision: ret.decision,
      replacementOrderId: ret.replacementOrderId,
      // A REPLACEMENT decided before the credit existed: what it WOULD carry.
      creditKop: ret.creditKop ?? (await computeReturnCredit(this.prisma, ret.orderId, ret.id)),
      paidOutKop: await this.money.returnPaidOutKop(this.prisma, ret.id),
      lines: ret.items.map((item) => ({
        productId: item.orderItem.productId,
        quantity: item.quantity,
        product: item.orderItem.product,
      })),
      order,
    };
  }

  /**
   * Who to email about an order, and what to call them (TASK-335).
   *
   * One narrow read rather than widening `findById`, which is on the hot path of
   * every status change: the recipient is only needed on the rare transition that
   * actually notifies someone.
   *
   * Guest details win when present because a guest order HAS no user row; an
   * order later claimed by an account keeps both, and the address the buyer
   * actually gave at checkout is the one that reached them the first time.
   */
  async findRecipient(orderId: string): Promise<{ email: string; name?: string } | null> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, deletedAt: null },
      select: {
        guestEmail: true,
        guestName: true,
        user: { select: { email: true, firstName: true } },
      },
    });

    if (!order) return null;

    if (order.guestEmail) {
      return { email: order.guestEmail, ...(order.guestName ? { name: order.guestName } : {}) };
    }

    if (order.user?.email) {
      return {
        email: order.user.email,
        ...(order.user.firstName ? { name: order.user.firstName } : {}),
      };
    }

    return null;
  }

  /**
   * Find a guest order by the SHA-256 of the token from its confirmation email
   * (TASK-338).
   *
   * The raw token never reaches the database, so the caller hashes first and this
   * is a single indexed hit on a unique column — the same shape as the refresh and
   * password-reset token lookups. Soft-deleted orders are excluded like everywhere
   * else.
   */
  findByAccessTokenHash(accessTokenHash: string): Promise<OrderWithItems | null> {
    return this.prisma.order.findFirst({
      where: { accessTokenHash, deletedAt: null },
      include: ORDERS_INCLUDE,
    }) as Promise<OrderWithItems | null>;
  }

  /**
   * Replace an order's access token, invalidating whatever was there before
   * (TASK-484).
   *
   * One `UPDATE` writing both columns, which is the whole safety property: the
   * hash is the only copy of the credential and `accessTokenIssuedAt` is what
   * its expiry is measured from, so a path that could set one without the other
   * would produce either an eternal link or a stillborn one. The old hash is
   * overwritten rather than kept anywhere — after this returns, the link the
   * customer had stops opening the order, which is the point of "issue a new
   * link".
   *
   * The caller hashes; the raw token never reaches this layer.
   */
  async rotateAccessToken(orderId: string, accessTokenHash: string): Promise<Date> {
    const issuedAt = new Date();
    await this.prisma.order.update({
      where: { id: orderId },
      data: { accessTokenHash, accessTokenIssuedAt: issuedAt },
    });
    return issuedAt;
  }

  /**
   * Attach previously-placed guest orders to a freshly-registered account
   * (TASK-338).
   *
   * Matches on the guest email and only touches orders that are still unclaimed
   * (`userId IS NULL`), so running it twice is harmless and a guest order already
   * claimed by one account can never be re-pointed at another. The guest columns
   * are deliberately LEFT IN PLACE: they are the snapshot of what was typed that
   * day, and the emailed status link keeps working.
   *
   * @returns how many orders were claimed.
   */
  async claimGuestOrders(userId: string, email: string): Promise<number> {
    const { count } = await this.prisma.order.updateMany({
      where: { userId: null, guestEmail: email, deletedAt: null },
      data: { userId },
    });
    return count;
  }

  /**
   * The one-click account from a guest's success page (TASK-2010 (д)): create
   * the account and attach THIS order to it, in one transaction.
   *
   * Only this order — its access token is the proof it is the caller's. The
   * address's OTHER guest orders move only once the mailbox is proven
   * (`claimGuestOrders`, on verification). `userId: null` in the WHERE keeps an
   * order claimed in between from being re-pointed: then nothing is written,
   * the account included, and the caller gets the guest-link 404.
   *
   * @param account writes the account through the tx and returns its id
   * @param afterAssign in-transaction tail (the «Задайте пароль» link + letter)
   * @returns the new account's id
   */
  async assignGuestOrderToNewAccount(
    orderId: string,
    account: { create: (tx: Prisma.TransactionClient) => Promise<string> },
    afterAssign: (tx: Prisma.TransactionClient, userId: string) => Promise<void>,
  ): Promise<string> {
    return this.prisma.$transaction(async (tx) => {
      const userId = await account.create(tx);

      const { count } = await tx.order.updateMany({
        where: { id: orderId, userId: null, deletedAt: null },
        data: { userId },
      });
      if (count === 0) {
        throw new NotFoundException('Order not found');
      }

      await afterAssign(tx, userId);
      return userId;
    });
  }

  /**
   * Read the Payment attempt a provider callback names, with the slice of its
   * order needed to decide what the event means (TASK-330).
   *
   * The `payments` table belongs to the payment module, but this read lives here
   * for the same reason `applyPaymentEvent` does: the order module is the only
   * thing allowed to move an order, and it cannot make that decision without
   * knowing what was originally charged. The payment module hands over an id and
   * a translated outcome; it never reads or writes order rows itself.
   *
   * Deliberately slim on the order side — a webhook is a hot path, and the
   * decision needs the current statuses, nothing more. No items, no images.
   */
  findPaymentWithOrder(paymentId: string): Promise<PaymentWithOrderRow | null> {
    return this.prisma.payment.findUnique({
      where: { id: paymentId },
      select: {
        id: true,
        orderId: true,
        provider: true,
        providerPaymentId: true,
        amount: true,
        currency: true,
        status: true,
        order: {
          select: {
            id: true,
            status: true,
            paymentStatus: true,
            paidAt: true,
            reservationExpiresAt: true,
            // TASK-627: whether a success must re-take a released hold.
            restockedAt: true,
            // TASK-678: whether a success announces the order to the shop, and
            // whose name the announcement prints.
            paymentMethod: true,
            userId: true,
          },
        },
      },
    }) as Promise<PaymentWithOrderRow | null>;
  }

  /**
   * Write an already-decided payment application in ONE transaction (TASK-330).
   *
   * Every field of the plan was chosen by the service; nothing here branches on
   * business meaning. That is the point: "a partial application is how stock,
   * money and history drift apart" is only enforceable if there is exactly one
   * place a partial application could be introduced, and it is this method.
   *
   * Up to five writes commit together — the attempt's own state, the order's
   * payment status, `paidAt`, the lifted reservation deadline, the order status,
   * and one history row per status kind that actually moved. `changedBy` is null
   * on every history row: a callback has no acting user, and inventing one would
   * put a lie in the audit trail.
   *
   * TASK-678: `onPaid` is the in-transaction seam for the shop's «нове
   * замовлення» ping on an online order. It runs with this transaction's `tx`
   * and the re-read order, after every write above has landed, and ONLY when the
   * plan makes a live order paid ({@link confirmsPaymentOfLiveOrder} — not a
   * failure, a refund, a refusal or a success on a cancelled order). That is a
   * fact about the plan, and the conditional write is what makes it a fact
   * about the row: had the order moved, the write would have thrown first.
   * Whether the ORDER wants a ping at all is the caller's call — the hook is
   * passed only for the methods that ping on payment. A hook that throws rolls
   * the whole application back, payment included; the provider's retry (or the
   * reconcile worker) then applies it again, ping and all.
   */
  async applyPaymentOutcome(
    plan: PaymentApplyPlan,
    onPaid?: (tx: Prisma.TransactionClient, order: OrderWithItems) => Promise<void>,
  ): Promise<OrderWithItems> {
    let stockMoved = false;
    const applied = (await this.prisma.$transaction(async (tx) => {
      // R2 (TASK-2047): the ORDER row first, then the attempt — the one lock
      // order every money writer follows, so a webhook and a manual receipt on
      // the same order queue up instead of deadlocking.
      const locked = await this.money.lockOrder(tx, plan.orderId);

      // A receipt this attempt already has: a repeat that slipped past the
      // PaymentEvent index (two deliveries planned before either committed).
      // Under the lock the answer is final — change nothing, ping nothing.
      if (
        plan.receipt &&
        (await this.money.findProviderEntry(tx, plan.paymentId, LIQPAY_RECEIPT_REF))
      ) {
        return tx.order.findUniqueOrThrow({ where: { id: plan.orderId }, include: ORDERS_INCLUDE });
      }

      await tx.payment.update({
        where: { id: plan.paymentId },
        data: {
          // A refund plan carries the attempt status read BEFORE the lock: a
          // `reversed` committed meanwhile may have set REFUNDED, and writing the
          // stale SUCCEEDED back would undo it. Its status is derived under the
          // lock by `syncAttemptStatus` instead (R2 pre-merge review).
          ...(plan.providerRefund ? {} : { status: plan.attemptStatus }),
          ...(plan.providerPaymentId ? { providerPaymentId: plan.providerPaymentId } : {}),
          ...(plan.failureCode !== undefined ? { failureCode: plan.failureCode } : {}),
          ...(plan.failureMessage !== undefined ? { failureMessage: plan.failureMessage } : {}),
          ...(plan.settledAt !== undefined ? { settledAt: plan.settledAt } : {}),
        },
      });

      const orderData: Prisma.OrderUpdateManyMutationInput = {};
      if (plan.statusChange) orderData.status = plan.statusChange.to;
      if (plan.paidAt !== undefined) orderData.paidAt = plan.paidAt;
      // Lifting the deadline is unconditional once payment settled: a paid order's
      // reservation is no longer provisional, and leaving the column set would let
      // the auto-cancel worker cancel an order the customer has already paid for.
      if (plan.clearReservation) orderData.reservationExpiresAt = null;

      if (Object.keys(orderData).length > 0) {
        // Conditional on the statuses the plan was decided against: the read was
        // not locked, and a TTL cancel may have committed since (stock returned,
        // `restockedAt` stamped). Writing CONFIRMED/PAID over it would re-open the
        // oversell TASK-619 closed. Zero rows → throw, the whole transaction rolls
        // back, the payment module releases its idempotency claim, and the
        // provider's retry is planned again against the fresh row.
        //
        // TASK-627: the stock hold joins the same condition. A release
        // (ORDER_RESERVATION_EXPIRY=release) changes neither status, so without
        // it a release committed after the read would be paid over as if the
        // stock were still held — a paid order holding nothing.
        //
        // No plan writes a payment status (recompute derives it), so for a
        // receipt the payment status is not part of the condition: a manual
        // receipt that committed first under the same lock must not send the
        // webhook into a retry loop.
        const { count } = await tx.order.updateMany({
          where: {
            id: plan.orderId,
            status: plan.expected.status,
            ...(plan.receipt ? {} : { paymentStatus: plan.expected.paymentStatus }),
            ...(plan.stockHold === 'held' ? { restockedAt: null } : {}),
            ...(plan.stockHold === 'released' ? { restockedAt: { not: null } } : {}),
          },
          data: orderData,
        });
        if (count === 0) {
          throw new ConflictException(
            'The order changed while the payment event was being applied; retry',
          );
        }

        // TASK-627: the hold was released — re-take it now, under the row lock the
        // write above holds. All lines or none: when stock is short the payment is
        // still recorded and `restockedAt` stays, which is what keeps the order in
        // «Позиція недоступна» for the operator. Nothing is refunded automatically.
        if (plan.stockHold === 'released' && (await this.tryReserveLines(tx, plan.orderId))) {
          await tx.order.update({ where: { id: plan.orderId }, data: { restockedAt: null } });
          stockMoved = true;
        }
      }

      // The money itself (R2 A2). The receipt is the attempt's one IN entry;
      // recompute derives the payment status and writes its history row.
      if (plan.receipt) {
        await this.money.insertEntry(tx, {
          orderId: plan.orderId,
          kind: MoneyEntryKind.LIQPAY_PAYMENT,
          amountKop: plan.receipt.amountKop,
          paymentId: plan.paymentId,
          providerRef: LIQPAY_RECEIPT_REF,
          actorId: null,
          occurredAt: plan.receipt.occurredAt,
        });
        await this.money.recompute(
          tx,
          plan.orderId,
          null,
          plan.receipt.note ? { note: plan.receipt.note } : {},
        );
      }

      if (plan.providerRefund) {
        await this.applyProviderRefund(tx, plan, locked);
      }

      // A failed attempt (R2 review): the payment status is derived — "the last
      // attempt FAILED" — from the attempt row written above, never set by hand.
      if (plan.rederivePaymentStatus) {
        await this.money.recompute(tx, plan.orderId, null);
      }

      // TASK-431: the event asked for a move the payment state machine forbids.
      // Nothing on the order moved — this row exists so the timeline shows that
      // the provider said something at this moment and the shop did not act on
      // it. `current → current` is the literal truth: the payment status is where
      // it was (see the field's docblock for why the target is not a `to`).
      //
      // TASK-621: the row now SAYS it is a refusal — the note — and what was
      // asked for — `rejectedPaymentStatus`. Without them the timeline rendered
      // «Оплачено → Оплачено», which reads as nothing having happened.
      if (plan.refusedPaymentStatusChange) {
        await tx.orderStatusHistory.create({
          data: {
            orderId: plan.orderId,
            changeType: OrderHistoryChangeType.PAYMENT_STATUS,
            fromPaymentStatus: plan.refusedPaymentStatusChange.current,
            toPaymentStatus: plan.refusedPaymentStatusChange.current,
            note: OrderHistoryNote.PAYMENT_EVENT_REFUSED,
            rejectedPaymentStatus: plan.refusedPaymentStatusChange.rejected,
            changedBy: null,
          },
        });
      }

      if (plan.statusChange) {
        await tx.orderStatusHistory.create({
          data: {
            orderId: plan.orderId,
            changeType: OrderHistoryChangeType.STATUS,
            fromStatus: plan.statusChange.from,
            toStatus: plan.statusChange.to,
            changedBy: null,
          },
        });
      }

      const order = (await tx.order.findUniqueOrThrow({
        where: { id: plan.orderId },
        include: ORDERS_INCLUDE,
      })) as OrderWithItems;

      // The method is read under the lock: the service chose the hook from an
      // unlocked row, and a switch to pay-on-delivery committed since has
      // already announced the order (TASK-2083).
      if (
        onPaid &&
        confirmsPaymentOfLiveOrder(plan) &&
        shopPingOnPaymentConfirmed(locked.paymentMethod)
      ) {
        await onPaid(tx, order);
      }

      return order;
    })) as OrderWithItems;

    // A re-reserve changed position stock — evict the same caches as createFromCart.
    if (stockMoved) await this.evictProductCaches(applied.items);

    return applied;
  }

  /**
   * The `reversed` half of {@link applyPaymentOutcome} (TASK-1500), under the
   * order lock it already holds. The money is what WE requested, never the
   * provider's amount — but that amount, when reported, must EQUAL the request
   * it would confirm (TASK-2336 mitigation): a different one is not confirmed
   * blindly, it is recorded as unmatched for the operator. Whether LiqPay
   * reports the single refund or the running total is still unconfirmed.
   */
  private async applyProviderRefund(
    tx: Prisma.TransactionClient,
    plan: PaymentApplyPlan,
    locked: { paymentStatus: PaymentStatus },
  ): Promise<void> {
    const providerAmountKop = plan.providerRefund?.providerAmountKop ?? null;
    const oldest = await this.money.findOldestRequestedRefund(tx, plan.paymentId);
    const matches =
      oldest !== null &&
      providerRefundMatches({ requestedKop: oldest.amountKop, providerAmountKop });
    const confirmed = matches
      ? await this.money.confirmOldestRequestedRefund(tx, plan.paymentId)
      : null;

    if (!confirmed) {
      // Refunded in the LiqPay cabinet — the shop never asked — or for an
      // amount other than the one it asked for. No money row is invented and
      // no request is confirmed; the operator records or voids it.
      // `current → current`, like a refused event, so the chain holds.
      this.logger.warn(
        {
          event: 'payment.refund.unmatched',
          orderId: plan.orderId,
          paymentId: plan.paymentId,
          providerAmountKop,
          requestedAmountKop: oldest?.amountKop ?? null,
          requestedEntryId: oldest?.id ?? null,
        },
        'Provider refund matches no REQUESTED refund of this attempt; recorded as unmatched',
      );
      await tx.orderStatusHistory.create({
        data: {
          orderId: plan.orderId,
          changeType: OrderHistoryChangeType.PAYMENT_STATUS,
          fromPaymentStatus: locked.paymentStatus,
          toPaymentStatus: locked.paymentStatus,
          note: OrderHistoryNote.PROVIDER_REFUND_UNMATCHED,
          changedBy: null,
        },
      });
      return;
    }

    // Derives the payment status AND the order's own REFUNDED (TASK-1969).
    await this.money.recompute(tx, plan.orderId, null, {});
    // REFUNDED only once the CONFIRMED refunds cover the receipt — a refund
    // still REQUESTED may yet be voided, and the attempt must stay refundable.
    await this.money.syncAttemptStatus(tx, plan.paymentId);
  }

  /**
   * Write a LiqPay refund the shop is about to request (TASK-1500 / TASK-2047):
   * OUT `LIQPAY_REFUND`, `REQUESTED`, with a fresh provider ref, then recompute —
   * all under the order-row lock, BEFORE the provider is called.
   *
   * The entry counts as refunded from this moment (the money is committed to
   * leave), which is what makes the ceiling hold for a second request racing
   * this one: it waits on the lock and then sees this entry. The ceiling is
   * what is left on the attempt, never more than the order's `paid − refunded`
   * ({@link providerRefundAvailableKop}). Over it, nothing is written and the
   * caller gets `exceeds`.
   */
  requestProviderRefund(input: ProviderRefundRequestInput): Promise<ProviderRefundRequest> {
    return this.money.transaction(input.orderId, async (tx, locked) => {
      // R2 A3: the operator's payout rules (freshness, return, order status),
      // against the same locked numbers this write commits on.
      if (input.guard) {
        await input.guard(tx, locked);
      }
      const attempt = await this.money.paymentProviderTotals(tx, input.paymentId);
      const order = await this.money.totalsFromLedger(tx, input.orderId);
      const availableKop = providerRefundAvailableKop({
        paymentInKop: attempt.inKop,
        paymentRefundedKop: attempt.refundedKop,
        orderPaidKop: order.paidKop,
        orderRefundedKop: order.refundedKop,
      });
      const amountKop = input.amountKop ?? availableKop;
      if (availableKop <= 0 || amountKop > availableKop) {
        return { status: 'exceeds', availableKop } as const;
      }

      const entry = await this.money.insertEntry(tx, {
        orderId: input.orderId,
        kind: MoneyEntryKind.LIQPAY_REFUND,
        amountKop,
        paymentId: input.paymentId,
        providerRef: randomUUID(),
        providerState: MoneyProviderState.REQUESTED,
        actorId: input.actorId,
        returnId: input.returnId ?? null,
        reason: input.reason ?? null,
      });
      await this.money.recompute(tx, input.orderId, input.actorId);
      // A REQUESTED refund counts as paid out, so it may already cover the return.
      if (input.returnId) {
        await this.money.syncReturnStatus(tx, input.returnId);
      }
      return { status: 'requested', entryId: entry.id, amountKop } as const;
    });
  }

  /**
   * Void a REQUESTED refund the provider refused — it never moved money and
   * stops counting — and recompute, under the order-row lock. A no-op for an
   * entry already voided or confirmed.
   */
  async voidProviderRefund(
    orderId: string,
    entryId: string,
    reason: string,
    actorId: string | null,
  ): Promise<void> {
    await this.money.transaction(orderId, async (tx) => {
      if (await this.money.voidEntry(tx, entryId, reason)) {
        await this.money.recompute(tx, orderId, actorId, { payoutUndone: true });
        // R2 A3: the payout stops counting — its return may no longer be covered.
        const entry = await this.money.findEntry(tx, orderId, entryId);
        if (entry?.returnId) {
          await this.money.syncReturnStatus(tx, entry.returnId);
        }
        if (entry?.paymentId) {
          await this.money.syncAttemptStatus(tx, entry.paymentId);
        }
      }
    });
  }

  /**
   * Read an order's full status/payment-status history, oldest-first — the
   * chronological timeline for the admin order-detail view (TASK-251).
   *
   * TASK-1975: each row carries the account behind `changedBy`. The column has
   * no relation, so the accounts are read in ONE extra query for all distinct
   * ids (never per row). Soft-deleted accounts are deliberately not filtered
   * out; an id with no account at all leaves `actor` null.
   */
  async findHistoryByOrderId(orderId: string): Promise<OrderStatusHistoryRow[]> {
    const rows = await this.prisma.orderStatusHistory.findMany({
      where: { orderId },
      orderBy: { changedAt: 'asc' },
    });
    const ids = [...new Set(rows.map((row) => row.changedBy).filter((id) => id !== null))];
    if (ids.length === 0) {
      return rows.map((row) => ({ ...row, actor: null }));
    }
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: HISTORY_ACTOR_SELECT,
    });
    const byId = new Map(users.map((user) => [user.id, user]));
    return rows.map((row) => ({
      ...row,
      actor: row.changedBy === null ? null : (byId.get(row.changedBy) ?? null),
    }));
  }

  /**
   * Give an order's promo-code slot back (TASK-771). Called from
   * {@link cancelAndRestock} AFTER its `restockedAt IS NULL` arbiter, so a
   * losing concurrent cancel never reaches it and the slot is released once.
   *
   * Without this an abandoned card payment auto-cancelled by the TTL worker kept
   * its `DiscountRedemption` forever: a `perUserLimit = 1` code became unusable
   * for that customer (409 USER_LIMIT_REACHED) and every such order burnt one of
   * `maxRedemptions` — with nothing in the admin panel to undo it.
   *
   * The counter is decremented by the rows ACTUALLY deleted, and only while it
   * can absorb that (`redeemedCount >= n`), so a counter that drifted below the
   * row count is left at its value rather than pushed negative. Like every counter write
   * it leaves the code's edit version (`updatedAt`) alone (TASK-2656).
   */
  private async releaseRedemption(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
    const redemption = await tx.discountRedemption.findUnique({
      where: { orderId },
      select: { id: true, discountId: true },
    });
    if (!redemption) return;

    const { count } = await tx.discountRedemption.deleteMany({ where: { id: redemption.id } });
    if (count === 0) return;

    await releaseRedemptionSlots(tx, redemption.discountId, count);
  }

  /**
   * Re-claim the promo-code slot that {@link releaseRedemption} gave back when
   * this order was cancelled (TASK-771), with exactly the gates of
   * `DiscountService.redeem`: the conditional `redeemedCount < maxRedemptions`
   * increment first (it row-locks the discount, which serializes a concurrent
   * checkout on the same code), then the `perUserLimit` count, then the insert.
   *
   * DECISION — a revive whose slot is gone FAILS; it never proceeds without a
   * redemption. The order's `discount` amount is frozen, so reviving it silently
   * would hand out the discount one more time than the code allows — the very
   * leak the caps exist to stop. The 409 carries the discount error code, the
   * whole transaction (including the stock re-reserve) rolls back, and the order
   * keeps its terminal status for the operator to decide on.
   *
   * What is deliberately NOT re-checked: `isActive`, `startsAt`/`expiresAt` and
   * `minSpend`. Those decided whether the code could be APPLIED, and it was, at
   * placement time; the revive restores that agreed price rather than making a
   * new sale. Only the counted caps are about how many times the code is in use
   * right now, which is what the revive changes.
   *
   * The discount is found by the order's `discountCode` snapshot, because the
   * cancel deleted the only row carrying `discountId`. A code renamed since the
   * cancel no longer resolves; that is refused (DISCOUNT_NOT_FOUND) for the same
   * reason as an exhausted cap — the slot cannot be accounted for.
   *
   * An order that still HOLDS its redemption (cancelled before TASK-771, so it
   * was never released) claims nothing: claiming again would double-count, and
   * the insert would trip the unique `orderId`.
   */
  private async reclaimRedemption(
    tx: Prisma.TransactionClient,
    order: { id: string; userId: string | null; discountCode: string | null },
  ): Promise<void> {
    // Guests cannot redeem codes (TASK-338), so a guest order never held a slot.
    if (!order.discountCode || !order.userId) return;

    const held = await tx.discountRedemption.findUnique({
      where: { orderId: order.id },
      select: { id: true },
    });
    if (held) return;

    const discount = await tx.discount.findUnique({
      where: { code: order.discountCode },
      select: { id: true, perUserLimit: true },
    });
    if (!discount) {
      throw conflictDiscount(
        DiscountErrorCode.NOT_FOUND,
        `Promo code "${order.discountCode}" no longer exists — cannot revive the order`,
      );
    }

    // The same claim as DiscountRepository.tryIncrementRedeemed (TASK-2656: no `updatedAt`).
    const claimed = await claimRedemptionSlot(tx, discount.id);
    if (claimed === 0) {
      throw conflictDiscount(
        DiscountErrorCode.MAX_REDEMPTIONS_REACHED,
        `Promo code "${order.discountCode}" has reached its redemption limit — cannot revive the order`,
      );
    }

    if (discount.perUserLimit !== null) {
      const used = await tx.discountRedemption.count({
        where: { discountId: discount.id, userId: order.userId },
      });
      if (used >= discount.perUserLimit) {
        throw conflictDiscount(
          DiscountErrorCode.USER_LIMIT_REACHED,
          `The customer has already used promo code "${order.discountCode}" — cannot revive the order`,
        );
      }
    }

    await tx.discountRedemption.create({
      data: { discountId: discount.id, userId: order.userId, orderId: order.id },
    });
  }

  /**
   * Evict the product caches affected by a stock change: every list page plus
   * the detail (by slug and by id) of each product in the order. Called after a
   * stock decrement (createFromCart) or increment (cancelAndRestock).
   *
   * Deliberately does NOT purge the storefront's ISR cache, unlike the admin
   * write paths (TASK-384). This fires on EVERY order, and purging `/` here
   * would make the prerendered homepage regenerate on essentially every
   * checkout — turning a static page into a dynamic one on the busiest days,
   * which is exactly when the box can least afford it. The visible cost is
   * narrow and bounded: a product that sells out stays un-greyed in the
   * homepage carousels until the next admin write or the ISR timer. The cart
   * and checkout re-check stock server-side, so nobody can buy what is gone.
   * Noted rather than left silent, because an undocumented omission here is the
   * same class of bug this task closed.
   *
   * Since TASK-417 the SEARCH index is a third derived read model of the same
   * fact. Its documents carry `inStock`, and `inStock` is a Meilisearch facet
   * the results page filters on — so a sale that is not reindexed leaves
   * `/search?inStock=true` offering a product the PDP calls sold out, and a
   * restock leaves a buyable product out of «В наявності» until an admin edits
   * the card. The reindex is fired and NOT awaited: unlike the cache deletes it
   * is a network call to another box, and no checkout may wait on it.
   */
  private async evictProductCaches(items: OrderItemRow[]): Promise<void> {
    await this.cache.delByPrefix(PRODUCT_LIST_PREFIX);
    const seen = new Set<string>();
    for (const item of items) {
      if (seen.has(item.productId)) continue;
      seen.add(item.productId);
      await this.cache.del(productDetailSlugKey(item.product.slug));
      await this.cache.del(productDetailIdKey(item.productId));
    }
    this.reindexInBackground([...seen]);
  }

  /**
   * Best-effort, non-blocking search reindex of the products whose stock moved.
   *
   * `ProductIndexer` already swallows and logs its own failures, so the extra
   * `catch` here only covers a rejection thrown before it gets that far — a
   * stock movement must never fail because a search engine is unreachable.
   */
  private reindexInBackground(productIds: string[]): void {
    for (const productId of productIds) {
      void this.productIndexer.index(productId).catch((err: unknown) => {
        this.logger.warn(`Best-effort stock reindex failed for ${productId}: ${String(err)}`);
      });
    }
  }
}
