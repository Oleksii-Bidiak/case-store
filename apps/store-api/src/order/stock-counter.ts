import { Prisma } from '@prisma/client';

/**
 * The stock writes of orders and returns (TASK-2704) — checkout, the admin manual order,
 * cancel / parcel-return restock, revive, reservation release and re-take, and the return
 * restock. Repository-only helpers: they take the caller's client, never their own.
 *
 * Why raw SQL — the same reason as `discount/redemption-counter.ts` (TASK-2656):
 * `products.updated_at` is the edit version the admin product form and the list's
 * show/hide toggle echo back (TASK-2537, TASK-2673). Prisma's `@updatedAt` bumps it on
 * EVERY `update`/`updateMany`, so a sale or a return while an operator had the product
 * open made the operator's save a false 409 STALE_WRITE. A raw `UPDATE` sets only
 * `stock`, so stock movement is not part of the edit version. The form's own stock edit
 * is guarded by the stock it loaded instead (`expectedStock`, 409 STOCK_CHANGED).
 *
 * `takeStock` keeps its guard in the UPDATE's own WHERE, so Postgres re-evaluates it
 * against the freshly committed row (READ COMMITTED) and stock can never go negative —
 * the oversell guarantee the `updateMany({ stock: { gte } })` form gave.
 */
type StockClient = Pick<Prisma.TransactionClient, '$executeRaw'>;

/**
 * Take `quantity` units while the row still holds them. Returns the rows changed — 0
 * means the stock is short (or the product is gone); every caller decides what that means.
 */
export function takeStock(
  client: StockClient,
  productId: string,
  quantity: number,
): Promise<number> {
  return client.$executeRaw`
    UPDATE "products"
       SET "stock" = "stock" - ${quantity}
     WHERE "id" = ${productId}
       AND "stock" >= ${quantity}`;
}

/**
 * Put `quantity` units back. Throws when no row changed: the Prisma `update` this replaces
 * threw P2025 for a missing product and rolled the caller's transaction back, and a
 * silent 0 would lose the credit without a trace. Order lines reference their product with
 * `onDelete: Restrict` and products are only soft-deleted, so this is an invariant breach,
 * not a business outcome.
 */
export async function returnStock(
  client: StockClient,
  productId: string,
  quantity: number,
): Promise<void> {
  const changed = await client.$executeRaw`
    UPDATE "products"
       SET "stock" = "stock" + ${quantity}
     WHERE "id" = ${productId}`;
  if (changed === 0) {
    throw new Error(`Cannot return stock: product ${productId} not found`);
  }
}
