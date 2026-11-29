import { Prisma } from '@prisma/client';

/**
 * The redemption counter writes (TASK-2656) — shared by `DiscountRepository` (checkout
 * claim) and `OrderRepository` (release on cancel, re-claim on revive). Repository-only
 * helpers: they take the caller's client, never their own.
 *
 * Why raw SQL: `discounts.updated_at` is the edit version the admin form echoes back
 * (TASK-2537). Prisma's `@updatedAt` bumps it on EVERY `update`/`updateMany`, so a
 * customer using a code while an operator had it open made the operator's save a false
 * 409 STALE_WRITE. Prisma cannot say "leave `updatedAt` as it is" atomically (there is no
 * field reference in `data`), and reading it first and writing it back would race. A raw
 * `UPDATE` sets only `redeemed_count`, so the counter is not part of the edit version.
 *
 * Both statements keep their guard in the UPDATE's own WHERE, so Postgres re-evaluates it
 * against the freshly committed row (READ COMMITTED) and the row lock taken is held to
 * COMMIT — the property the redeem flow relies on to serialise one code's checkouts.
 */
type CounterClient = Pick<Prisma.TransactionClient, '$executeRaw'>;

/**
 * Claim ONE slot while the global cap still has room. Returns the rows changed — 0 means
 * the cap is exhausted (or the code is gone).
 */
export function claimRedemptionSlot(client: CounterClient, discountId: string): Promise<number> {
  return client.$executeRaw`
    UPDATE "discounts"
       SET "redeemed_count" = "redeemed_count" + 1
     WHERE "id" = ${discountId}
       AND ("max_redemptions" IS NULL OR "redeemed_count" < "max_redemptions")`;
}

/**
 * Give `count` slots back, only while the counter can absorb that — a counter that
 * drifted below the row count stays where it is rather than going negative.
 */
export function releaseRedemptionSlots(
  client: CounterClient,
  discountId: string,
  count: number,
): Promise<number> {
  return client.$executeRaw`
    UPDATE "discounts"
       SET "redeemed_count" = "redeemed_count" - ${count}
     WHERE "id" = ${discountId}
       AND "redeemed_count" >= ${count}`;
}
