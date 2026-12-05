import type { Prisma } from '@prisma/client';
import { toCents } from '../addon-service';
import { returnCreditFor } from './order-money';

/**
 * The credit a return would carry now (TASK-2046): its lines' value less their
 * share of the order's promo discount, telescoped over the units the order's
 * OTHER credited returns already took (`returnCreditFor`). Integer kopecks;
 * lines in `(createdAt, id)` order, as the R2 backfill reads them.
 *
 * One query for both writers of `Return.creditKop` — a decision
 * (`ReturnRepository`) and a replacement order made for a REPLACEMENT decided
 * before the credit existed (`OrderRepository.createManualReplacement`,
 * TASK-2049) — so they cannot disagree by a kopeck. Call under the order-row lock.
 */
export async function computeReturnCredit(
  tx: Prisma.TransactionClient,
  orderId: string,
  returnId: string,
): Promise<number> {
  // Sequential: one transaction is one connection — no parallel queries on it.
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      discount: true,
      items: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, quantity: true, price: true },
      },
    },
  });
  const returns = await tx.return.findMany({
    where: { orderId },
    select: {
      id: true,
      creditKop: true,
      items: { select: { orderItemId: true, quantity: true } },
    },
  });

  const creditedBefore = new Map<string, number>();
  for (const other of returns) {
    if (other.id === returnId || other.creditKop === null) continue;
    for (const item of other.items) {
      creditedBefore.set(
        item.orderItemId,
        (creditedBefore.get(item.orderItemId) ?? 0) + item.quantity,
      );
    }
  }

  return returnCreditFor({
    lines: order.items.map((line) => ({
      id: line.id,
      quantity: line.quantity,
      grossKop: toCents(line.price) * line.quantity,
    })),
    discountKop: toCents(order.discount),
    items: returns.find((ret) => ret.id === returnId)?.items ?? [],
    creditedBefore,
  });
}
