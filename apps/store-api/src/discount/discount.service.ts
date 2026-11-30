import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { Prisma, Discount, DiscountType } from '@prisma/client';
import {
  DiscountRepository,
  CreateDiscountInput,
  UpdateDiscountInput,
} from './discount.repository';
import { CartService, type ResolvedCartIdentity } from '../cart';
import { DiscountEntity, DiscountPreviewEntity, PublicDiscountEntity } from './entities';
import { CreateDiscountDto, UpdateDiscountDto, DiscountListQueryDto } from './dto';
import { DiscountErrorCode, badDiscount, conflictDiscount } from './discount.errors';
import type { AppliedDiscount, UserDiscountRedemption } from './discount.types';
import { centsToString, toCents } from '../addon-service';
import type { Paginated } from '../common/pagination';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;

/**
 * DiscountService — promo-code validation, amount calculation, redemption, and
 * admin management.
 *
 * The heart is {@link computeDiscount} — the pure, TDD'd calculable core that
 * normalizes the code, runs every eligibility gate (active, window, min-spend,
 * global + per-user caps), and computes the discount amount with integer-cents
 * arithmetic (mirroring the cart/order line-total pattern), clamped so it can
 * never exceed the subtotal. It throws typed {@link DiscountErrorCode} errors so
 * the storefront can localize each failure. The service never trusts a
 * client-sent amount: the preview is advisory and `createOrder` recomputes.
 */
@Injectable()
export class DiscountService {
  private readonly logger = new Logger(DiscountService.name);

  constructor(
    private readonly discountRepository: DiscountRepository,
    private readonly cartService: CartService,
  ) {}

  /**
   * Validate a promo code against a subtotal and a user, and compute the
   * discount amount. The **pure calculable core** (TDD).
   *
   * @param code Raw promo code (normalized to trimmed uppercase internally).
   * @param subtotal Cart subtotal as a decimal string ("XX.YY").
   * @param userId The redeeming account, or null when there is none YET — a
   *   checkout sign-up (the account is written inside the order transaction) or
   *   a guest preview.
   * @param phone The order's normalised phone (TASK-2010). The per-customer cap
   *   counts the account OR this phone; with neither (a guest preview) the cap
   *   is left to the checkout, which always has a phone.
   * @returns The applied discount (`id`/`code`/`type` only — the Prisma row
   *   stays inside the module, TASK-827) and the computed amount as a decimal
   *   string, clamped so `amount <= subtotal`.
   * @throws BadRequestException (NOT_FOUND/INACTIVE/NOT_STARTED/EXPIRED/
   *   MIN_SPEND_NOT_MET) and ConflictException (MAX_REDEMPTIONS_REACHED/
   *   USER_LIMIT_REACHED), each carrying a stable {@link DiscountErrorCode}.
   */
  async computeDiscount(
    code: string,
    subtotal: string,
    userId: string | null,
    phone: string | null = null,
  ): Promise<{ discount: AppliedDiscount; amount: string }> {
    const normalizedCode = code.trim().toUpperCase();
    const discount = await this.discountRepository.findByCode(normalizedCode);

    if (!discount) {
      throw badDiscount(DiscountErrorCode.NOT_FOUND, 'This promo code is not valid');
    }
    if (!discount.isActive) {
      throw badDiscount(DiscountErrorCode.INACTIVE, 'This promo code is no longer active');
    }

    const now = new Date();
    if (discount.startsAt && now < discount.startsAt) {
      throw badDiscount(DiscountErrorCode.NOT_STARTED, 'This promo code is not active yet');
    }
    if (discount.expiresAt && now > discount.expiresAt) {
      throw badDiscount(DiscountErrorCode.EXPIRED, 'This promo code has expired');
    }

    const subtotalCents = toCents(subtotal);

    if (discount.minSpend !== null) {
      const minSpendCents = toCents(discount.minSpend.toString());
      if (subtotalCents < minSpendCents) {
        throw badDiscount(
          DiscountErrorCode.MIN_SPEND_NOT_MET,
          `This code requires a minimum spend of ${discount.minSpend.toString()}`,
        );
      }
    }

    // Global cap: the authoritative re-check happens again inside the order
    // transaction (redeem), but reject early here for a clear preview error.
    if (discount.maxRedemptions !== null && discount.redeemedCount >= discount.maxRedemptions) {
      throw conflictDiscount(
        DiscountErrorCode.MAX_REDEMPTIONS_REACHED,
        'This promo code has reached its redemption limit',
      );
    }

    // Per-customer cap: only queried when a limit is configured (avoids a
    // needless count for unlimited codes) and there is somebody to count.
    if (discount.perUserLimit !== null && (userId || phone)) {
      const userCount = await this.discountRepository.countUserRedemptions(
        discount.id,
        userId,
        phone,
      );
      if (userCount >= discount.perUserLimit) {
        throw conflictDiscount(
          DiscountErrorCode.USER_LIMIT_REACHED,
          'You have already used this promo code',
        );
      }
    }

    const amountCents = computeAmountCents(discount, subtotalCents);
    // Never a negative discount: the floor the old local copy of the cents
    // helper applied silently is written out here (TASK-807).
    return {
      discount: { id: discount.id, code: discount.code, type: discount.type },
      amount: centsToString(Math.max(0, amountCents)),
    };
  }

  /**
   * Preview a promo code against the caller's current cart — an account's or,
   * since TASK-2010, a guest's cookie cart. Reads the subtotal server-side
   * (never trusts a client value), runs {@link computeDiscount}, and returns the
   * applied code, amount, and resulting total.
   *
   * A guest gets the same numbers plus `requiresAccount: true`: the code is
   * applied only to an order with an account behind it (B-12 тема 2 (в)), and
   * the storefront creates one at checkout. The per-customer cap is not checked
   * for a guest here — there is neither an account nor a phone to count yet —
   * and is enforced at checkout, where both exist.
   */
  async preview(identity: ResolvedCartIdentity, code: string): Promise<DiscountPreviewEntity> {
    const cart = await this.cartService.getCart(identity);
    const subtotal = cart.totals.subtotal;
    const userId = identity.type === 'user' ? identity.userId : null;

    const { discount, amount } = await this.computeDiscount(code, subtotal, userId);

    const newTotalCents = toCents(subtotal) - toCents(amount);
    const entity = new DiscountPreviewEntity();
    entity.code = discount.code;
    entity.type = discount.type;
    entity.amount = amount;
    entity.newTotal = centsToString(Math.max(0, newTotalCents));
    entity.requiresAccount = userId === null;
    return entity;
  }

  /**
   * Redeem a discount inside the order-creation transaction. The caps are
   * re-validated against the live row (the preview may be stale), the global
   * counter is claimed, and the redemption is inserted. The unique `orderId`
   * makes a repeated apply to the same order idempotent (it throws a
   * unique-constraint error rather than double-counting).
   *
   * Concurrency (the reason for the odd-looking ordering): the global cap is
   * enforced by a CONDITIONAL update — `tryIncrementRedeemed` bumps
   * `redeemedCount` only while it is still below `maxRedemptions` and reports 0
   * rows when it is not. A read-then-check gate would let two order transactions
   * at the cap both pass under READ COMMITTED and overshoot it.
   *
   * That claim runs BEFORE the per-user count on purpose: the UPDATE row-locks
   * the discount until this transaction ends, so a concurrent redemption of the
   * same code blocks there and only reaches its own per-user count after we
   * commit (or roll back) — which is what makes the `perUserLimit` count, whose
   * own read cannot see uncommitted rows, race-free as well. Throwing after the
   * claim is safe: the whole order transaction rolls back, undoing the bump.
   *
   * The per-customer count covers the account OR the order's normalised
   * `phone` (TASK-2010), and the phone is written on the redemption so the next
   * count can see it.
   *
   * @throws ConflictException when a cap was exhausted between preview and order
   *   placement (the whole order transaction then rolls back).
   */
  async redeem(
    discountId: string,
    userId: string,
    orderId: string,
    tx: Prisma.TransactionClient,
    phone: string | null = null,
  ): Promise<void> {
    const discount = await this.discountRepository.findById(discountId, tx);
    if (!discount || !discount.isActive) {
      throw conflictDiscount(DiscountErrorCode.INACTIVE, 'This promo code is no longer active');
    }

    const claimed = await this.discountRepository.tryIncrementRedeemed(discountId, tx);
    if (claimed === 0) {
      throw conflictDiscount(
        DiscountErrorCode.MAX_REDEMPTIONS_REACHED,
        'This promo code has reached its redemption limit',
      );
    }

    if (discount.perUserLimit !== null) {
      const userCount = await this.discountRepository.countUserRedemptions(
        discountId,
        userId,
        phone,
        tx,
      );
      if (userCount >= discount.perUserLimit) {
        throw conflictDiscount(
          DiscountErrorCode.USER_LIMIT_REACHED,
          'You have already used this promo code',
        );
      }
    }

    await this.discountRepository.createRedemption({ discountId, userId, orderId, phone }, tx);
  }

  /**
   * Public active-discounts feed (TASK-179, `GET /api/discounts/active`). Loads
   * the DB-expressible window candidates (active + null-or-past `startsAt` +
   * null-or-future `expiresAt`), then applies the remaining cap gate in JS —
   * `maxRedemptions === null || redeemedCount < maxRedemptions` — a same-row
   * column-vs-column comparison the SQL `where` can't express (mirrors how
   * {@link computeDiscount} checks the cap over an already-loaded row). Survivors
   * are mapped to the public-safe {@link PublicDiscountEntity} (no caps/counts,
   * no id). No pagination: a curated promo list is bounded (dozens, not
   * hundreds).
   */
  async findActivePublic(): Promise<PublicDiscountEntity[]> {
    const candidates = await this.discountRepository.findActiveWindowCandidates(new Date());
    const redeemable = candidates.filter(
      (discount) =>
        discount.maxRedemptions === null || discount.redeemedCount < discount.maxRedemptions,
    );
    return redeemable.map((discount) => PublicDiscountEntity.fromPrisma(discount));
  }

  /**
   * A user's redeemed coupons, newest first, capped at `limit` — the coupons
   * block of the admin customer card (TASK-827: the user module used to read
   * `discountRedemption` itself). No permission check here: the caller's route
   * already holds `customers:card`.
   */
  listUserRedemptions(userId: string, limit: number): Promise<UserDiscountRedemption[]> {
    return this.discountRepository.findRedemptionsByUser(userId, limit);
  }

  // ─── Admin CRUD ─────────────────────────────────────────────────────────

  /** Admin — paginated discount list with optional active filter + code search. */
  async list(query: DiscountListQueryDto): Promise<Paginated<DiscountEntity>> {
    const page = query.page ?? DEFAULT_PAGE;
    const limit = query.limit ?? DEFAULT_LIMIT;

    const { discounts, total } = await this.discountRepository.findMany({
      page,
      limit,
      isActive: query.isActive,
      search: query.search,
      sortBy: query.sortBy,
      sortOrder: query.sortOrder,
    });

    return {
      items: discounts.map((d) => DiscountEntity.fromPrisma(d)),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /** Admin — get a single discount by id. */
  async getById(id: string): Promise<DiscountEntity> {
    const discount = await this.discountRepository.findById(id);
    if (!discount) {
      throw new NotFoundException('Discount not found');
    }
    return DiscountEntity.fromPrisma(discount);
  }

  /** Admin — create a discount. Validates percent bounds and window ordering. */
  async create(dto: CreateDiscountDto): Promise<DiscountEntity> {
    this.assertValidDefinition(dto.type, dto.value, dto.startsAt, dto.expiresAt);

    const existing = await this.discountRepository.findByCode(dto.code);
    if (existing) {
      throw badDiscount(
        DiscountErrorCode.CODE_TAKEN,
        `A discount with code "${dto.code}" already exists`,
      );
    }

    const input: CreateDiscountInput = {
      code: dto.code,
      type: dto.type,
      value: new Prisma.Decimal(dto.value),
      minSpend: dto.minSpend !== undefined ? new Prisma.Decimal(dto.minSpend) : null,
      maxRedemptions: dto.maxRedemptions ?? null,
      perUserLimit: dto.perUserLimit ?? null,
      startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
      expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
      isActive: dto.isActive,
      showOnPromoPage: dto.showOnPromoPage ?? false,
    };

    const created = await this.discountRepository.create(input);
    this.logger.log(`Discount created: ${created.code}`);
    return DiscountEntity.fromPrisma(created);
  }

  /** Admin — update a discount. */
  async update(id: string, dto: UpdateDiscountDto): Promise<DiscountEntity> {
    const existing = await this.discountRepository.findById(id);
    if (!existing) {
      throw new NotFoundException('Discount not found');
    }

    // Validate the effective (post-merge) definition so a partial update can't
    // produce an out-of-range percent or an inverted start/expiry window.
    // `undefined` = not sent (keep the stored value); `null` = cleared — so a
    // cleared date must not fall back to the stored one (TASK-798: `??` did,
    // and clearing the start date failed on a date that was no longer there).
    this.assertValidDefinition(
      dto.type ?? existing.type,
      dto.value ?? Number(existing.value),
      dto.startsAt !== undefined ? dto.startsAt : existing.startsAt?.toISOString(),
      dto.expiresAt !== undefined ? dto.expiresAt : existing.expiresAt?.toISOString(),
    );

    if (dto.code && dto.code !== existing.code) {
      const clash = await this.discountRepository.findByCode(dto.code);
      if (clash) {
        throw badDiscount(
          DiscountErrorCode.CODE_TAKEN,
          `A discount with code "${dto.code}" already exists`,
        );
      }
    }

    const input: UpdateDiscountInput = {
      ...(dto.code !== undefined ? { code: dto.code } : {}),
      ...(dto.type !== undefined ? { type: dto.type } : {}),
      ...(dto.value !== undefined ? { value: new Prisma.Decimal(dto.value) } : {}),
      ...(dto.minSpend !== undefined
        ? { minSpend: dto.minSpend === null ? null : new Prisma.Decimal(dto.minSpend) }
        : {}),
      ...(dto.maxRedemptions !== undefined ? { maxRedemptions: dto.maxRedemptions ?? null } : {}),
      ...(dto.perUserLimit !== undefined ? { perUserLimit: dto.perUserLimit ?? null } : {}),
      ...(dto.startsAt !== undefined
        ? { startsAt: dto.startsAt ? new Date(dto.startsAt) : null }
        : {}),
      ...(dto.expiresAt !== undefined
        ? { expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null }
        : {}),
      ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      ...(dto.showOnPromoPage !== undefined ? { showOnPromoPage: dto.showOnPromoPage } : {}),
    };

    // The merged definition above was validated against `existing`; the guarded write
    // refuses it (409 STALE_WRITE) if that is no longer the version the form loaded.
    const updated = await this.discountRepository.update(
      id,
      input,
      new Date(dto.expectedUpdatedAt),
    );
    return DiscountEntity.fromPrisma(updated);
  }

  /**
   * Admin — soft-deactivate a discount (sets `isActive = false`). `expectedUpdatedAt` is
   * the list row's `updatedAt` (TASK-2673): a row that moved on since is refused with 409
   * STALE_WRITE, a missing one with 404 — both by the guarded write itself.
   */
  async deactivate(id: string, expectedUpdatedAt: string): Promise<DiscountEntity> {
    const deactivated = await this.discountRepository.softDeactivate(
      id,
      new Date(expectedUpdatedAt),
    );
    return DiscountEntity.fromPrisma(deactivated);
  }

  /**
   * Validate a discount definition independent of the DTO layer: PERCENT values
   * must be within 1–100, and the start window must not be after the expiry.
   */
  private assertValidDefinition(
    type: DiscountType,
    value: number,
    startsAt?: string | null,
    expiresAt?: string | null,
  ): void {
    if (type === DiscountType.PERCENT && (value < 1 || value > 100)) {
      throw new BadRequestException('Percentage value must be between 1 and 100');
    }
    if (startsAt && expiresAt && new Date(startsAt) > new Date(expiresAt)) {
      throw new BadRequestException('startsAt must be before expiresAt');
    }
  }
}

/**
 * Compute the discount amount in cents, clamped so it never exceeds the
 * subtotal (never a negative total). PERCENT rounds to the nearest cent; FIXED
 * is the configured UAH value in cents.
 */
function computeAmountCents(discount: Discount, subtotalCents: number): number {
  const rawCents =
    discount.type === DiscountType.PERCENT
      ? Math.round((subtotalCents * Number(discount.value)) / 100)
      : toCents(discount.value.toString());
  return Math.min(rawCents, subtotalCents);
}
