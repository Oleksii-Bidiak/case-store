import { Prisma } from '@prisma/client';
import { DiscountRepository } from './discount.repository';
import { PrismaService } from '../prisma';

// ─── Prisma mock ──────────────────────────────────────────────────────────────

/** Stand-in for Prisma's field-reference token (`prisma.discount.fields.maxRedemptions`). */
const MAX_REDEMPTIONS_FIELD_REF = { name: 'maxRedemptions' };

const prismaMock = {
  $transaction: jest.fn(),
  $executeRaw: jest.fn(),
  discount: {
    fields: { maxRedemptions: MAX_REDEMPTIONS_FIELD_REF },
    findUnique: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  discountRedemption: {
    count: jest.fn(),
    create: jest.fn(),
    findMany: jest.fn(),
  },
};

describe('DiscountRepository', () => {
  let repository: DiscountRepository;

  beforeEach(() => {
    jest.clearAllMocks();
    repository = new DiscountRepository(prismaMock as unknown as PrismaService);
  });

  describe('findByCode', () => {
    it('looks up a discount by its unique code', async () => {
      const discount = { id: 'd1', code: 'SUMMER10' };
      prismaMock.discount.findUnique.mockResolvedValue(discount);

      const result = await repository.findByCode('SUMMER10');

      expect(prismaMock.discount.findUnique).toHaveBeenCalledWith({ where: { code: 'SUMMER10' } });
      expect(result).toBe(discount);
    });
  });

  describe('findById', () => {
    it('looks up a discount by id', async () => {
      prismaMock.discount.findUnique.mockResolvedValue(null);

      const result = await repository.findById('missing');

      expect(prismaMock.discount.findUnique).toHaveBeenCalledWith({ where: { id: 'missing' } });
      expect(result).toBeNull();
    });

    it('reads through the provided transaction client when given', async () => {
      const tx = { discount: { findUnique: jest.fn().mockResolvedValue({ id: 'd1' }) } };

      const result = await repository.findById('d1', tx as unknown as Prisma.TransactionClient);

      expect(tx.discount.findUnique).toHaveBeenCalledWith({ where: { id: 'd1' } });
      expect(prismaMock.discount.findUnique).not.toHaveBeenCalled();
      expect(result).toEqual({ id: 'd1' });
    });
  });

  describe('findMany', () => {
    it('applies pagination, active filter, and code search inside one transaction', async () => {
      prismaMock.$transaction.mockResolvedValue([[{ id: 'd1' }], 1]);

      const result = await repository.findMany({
        page: 2,
        limit: 10,
        isActive: true,
        search: 'SUM',
        sortBy: 'redeemedCount',
        sortOrder: 'asc',
      });

      expect(prismaMock.discount.findMany).toHaveBeenCalledWith({
        where: { isActive: true, code: { contains: 'SUM', mode: 'insensitive' } },
        skip: 10,
        take: 10,
        orderBy: { redeemedCount: 'asc' },
      });
      expect(result).toEqual({ discounts: [{ id: 'd1' }], total: 1 });
    });

    it('falls back to createdAt for an unknown sort field', async () => {
      prismaMock.$transaction.mockResolvedValue([[], 0]);

      await repository.findMany({ page: 1, limit: 20, sortBy: 'evil' });

      expect(prismaMock.discount.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { createdAt: 'desc' } }),
      );
    });
  });

  describe('findActiveWindowCandidates', () => {
    it('queries active codes within the start/expiry window, ordered by expiry', async () => {
      const now = new Date('2026-07-08T00:00:00.000Z');
      prismaMock.discount.findMany.mockResolvedValue([{ id: 'd1' }]);

      const result = await repository.findActiveWindowCandidates(now);

      expect(prismaMock.discount.findMany).toHaveBeenCalledWith({
        where: {
          isActive: true,
          // TASK-731: only codes the operator published reach the public feed.
          showOnPromoPage: true,
          OR: [{ startsAt: null }, { startsAt: { lte: now } }],
          AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
        },
        orderBy: { expiresAt: 'asc' },
      });
      expect(result).toEqual([{ id: 'd1' }]);
    });
  });

  describe('create', () => {
    it('persists a discount with normalized null defaults', async () => {
      const created = { id: 'd1' };
      prismaMock.discount.create.mockResolvedValue(created);

      const result = await repository.create({
        code: 'SUMMER10',
        type: 'PERCENT',
        value: new Prisma.Decimal('10'),
      });

      expect(prismaMock.discount.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          code: 'SUMMER10',
          type: 'PERCENT',
          minSpend: null,
          maxRedemptions: null,
          perUserLimit: null,
          startsAt: null,
          expiresAt: null,
          isActive: true,
          // TASK-731: a new code is private until the operator publishes it.
          showOnPromoPage: false,
        }),
      });
      expect(result).toBe(created);
    });

    it('persists showOnPromoPage when the operator publishes on create (TASK-731)', async () => {
      prismaMock.discount.create.mockResolvedValue({ id: 'd1' });

      await repository.create({
        code: 'PUBLIC5',
        type: 'PERCENT',
        value: new Prisma.Decimal('5'),
        showOnPromoPage: true,
      });

      expect(prismaMock.discount.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ showOnPromoPage: true }),
      });
    });
  });

  describe('softDeactivate', () => {
    const loadedAt = new Date('2026-11-29T08:00:00.123Z');
    const tx = {
      discount: {
        updateMany: jest.fn(),
        findFirst: jest.fn(),
        findUniqueOrThrow: jest.fn(),
      },
    };

    beforeEach(() => {
      prismaMock.$transaction.mockImplementation((fn: (client: typeof tx) => unknown) => fn(tx));
    });

    it('sets isActive to false only on the version the list row loaded (TASK-2673)', async () => {
      tx.discount.updateMany.mockResolvedValue({ count: 1 });
      tx.discount.findUniqueOrThrow.mockResolvedValue({ id: 'd1', isActive: false });

      const result = await repository.softDeactivate('d1', loadedAt);

      expect(tx.discount.updateMany).toHaveBeenCalledWith({
        where: { id: 'd1', updatedAt: loadedAt },
        data: { isActive: false },
      });
      expect(result).toEqual({ id: 'd1', isActive: false });
    });

    it('refuses a row that moved on with 409 STALE_WRITE, a missing one with 404', async () => {
      tx.discount.updateMany.mockResolvedValue({ count: 0 });
      tx.discount.findFirst.mockResolvedValueOnce({ updatedAt: new Date() });
      await expect(repository.softDeactivate('d1', loadedAt)).rejects.toMatchObject({
        status: 409,
      });

      tx.discount.findFirst.mockResolvedValueOnce(null);
      await expect(repository.softDeactivate('d1', loadedAt)).rejects.toMatchObject({
        status: 404,
      });
      expect(tx.discount.findUniqueOrThrow).not.toHaveBeenCalled();
    });
  });

  describe('countUserRedemptions', () => {
    // TASK-2010 (B-12 тема 2 (г)): "per customer" is the account OR the
    // normalised order phone — a fresh address must not buy a second discount
    // for the same phone.
    it('counts redemptions by the account OR the phone', async () => {
      prismaMock.discountRedemption.count.mockResolvedValue(2);

      const result = await repository.countUserRedemptions('d1', 'u1', '380501234567');

      expect(prismaMock.discountRedemption.count).toHaveBeenCalledWith({
        where: { discountId: 'd1', OR: [{ userId: 'u1' }, { phone: '380501234567' }] },
      });
      expect(result).toBe(2);
    });

    it('counts by the account alone when there is no phone', async () => {
      prismaMock.discountRedemption.count.mockResolvedValue(1);

      await repository.countUserRedemptions('d1', 'u1', null);

      expect(prismaMock.discountRedemption.count).toHaveBeenCalledWith({
        where: { discountId: 'd1', OR: [{ userId: 'u1' }] },
      });
    });

    it('counts by the phone alone for a buyer whose account is not written yet', async () => {
      prismaMock.discountRedemption.count.mockResolvedValue(1);

      await repository.countUserRedemptions('d1', null, '380501234567');

      expect(prismaMock.discountRedemption.count).toHaveBeenCalledWith({
        where: { discountId: 'd1', OR: [{ phone: '380501234567' }] },
      });
    });

    it('answers 0 without a query when there is neither an account nor a phone', async () => {
      expect(await repository.countUserRedemptions('d1', null, null)).toBe(0);
      expect(prismaMock.discountRedemption.count).not.toHaveBeenCalled();
    });

    it('counts through the provided transaction client when given', async () => {
      const tx = { discountRedemption: { count: jest.fn().mockResolvedValue(1) } };

      const result = await repository.countUserRedemptions(
        'd1',
        'u1',
        null,
        tx as unknown as Prisma.TransactionClient,
      );

      expect(tx.discountRedemption.count).toHaveBeenCalledWith({
        where: { discountId: 'd1', OR: [{ userId: 'u1' }] },
      });
      expect(prismaMock.discountRedemption.count).not.toHaveBeenCalled();
      expect(result).toBe(1);
    });
  });

  describe('tryIncrementRedeemed', () => {
    // The cap check must live INSIDE the UPDATE's WHERE (column-vs-column), not
    // in a preceding read — that is what makes the global cap race-proof. And the
    // claim is raw SQL so it does not move `updated_at`, the admin form's edit
    // version (TASK-2656; proven on a real Postgres in discount-redeem.int-spec).
    const sqlOf = (mock: jest.Mock) => (mock.mock.calls[0][0] as TemplateStringsArray).join('?');

    it('claims a slot with a conditional UPDATE and returns the row count', async () => {
      prismaMock.$executeRaw.mockResolvedValue(1);

      const result = await repository.tryIncrementRedeemed('d1');

      const sql = sqlOf(prismaMock.$executeRaw);
      expect(sql).toMatch(/"redeemed_count" = "redeemed_count" \+ 1/);
      expect(sql).toMatch(/"max_redemptions" IS NULL OR "redeemed_count" < "max_redemptions"/);
      expect(sql).not.toMatch(/updated_at/);
      expect(prismaMock.$executeRaw.mock.calls[0][1]).toBe('d1');
      expect(prismaMock.discount.updateMany).not.toHaveBeenCalled();
      expect(result).toBe(1);
    });

    it('returns 0 when the cap is exhausted (no row matched the predicate)', async () => {
      prismaMock.$executeRaw.mockResolvedValue(0);

      expect(await repository.tryIncrementRedeemed('d1')).toBe(0);
    });

    it('uses the provided transaction client when given', async () => {
      const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };

      await repository.tryIncrementRedeemed('d1', tx as unknown as Prisma.TransactionClient);

      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(prismaMock.$executeRaw).not.toHaveBeenCalled();
    });
  });

  describe('createRedemption', () => {
    it('inserts a redemption row via the transaction client', async () => {
      const tx = { discountRedemption: { create: jest.fn().mockResolvedValue({ id: 'r1' }) } };

      await repository.createRedemption(
        { discountId: 'd1', userId: 'u1', orderId: 'o1', phone: '380501234567' },
        tx as unknown as Prisma.TransactionClient,
      );

      // TASK-2010: the phone travels with the row — it is half of the
      // "per customer" key the next count reads.
      expect(tx.discountRedemption.create).toHaveBeenCalledWith({
        data: { discountId: 'd1', userId: 'u1', orderId: 'o1', phone: '380501234567' },
      });
    });
  });

  // TASK-827: moved here from `UserRepository.getRedeemedCoupons` — the admin
  // customer card reads it through `DiscountService.listUserRedemptions`.
  describe('findRedemptionsByUser', () => {
    it('joins discount code/type/value, newest first, capped, and flattens the row', async () => {
      const value = new Prisma.Decimal('20.00');
      prismaMock.discountRedemption.findMany.mockResolvedValue([
        {
          id: 'redemption-1',
          orderId: 'order-1',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          discount: { code: 'SUMMER20', type: 'PERCENT', value },
        },
      ]);

      const rows = await repository.findRedemptionsByUser('user-1', 20);

      expect(prismaMock.discountRedemption.findMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        orderBy: { createdAt: 'desc' },
        take: 20,
        include: { discount: { select: { code: true, type: true, value: true } } },
      });
      expect(rows).toEqual([
        {
          id: 'redemption-1',
          code: 'SUMMER20',
          type: 'PERCENT',
          value,
          orderId: 'order-1',
          redeemedAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ]);
      // The Decimal is handed through untouched — the card's entity converts it.
      expect(rows[0].value).toBe(value);
    });
  });
});
