import type { OrderBalanceChangeEntity } from "@/shared/api/generated/models";
import { dict } from "@/shared/config";
import { formatKop } from "@/shared/lib";

/**
 * What a re-price of an order with money received does to its balance, in one
 * sentence for the confirmation dialog (TASK-2375). Keyed off where the balance
 * LANDS — the operator's question is «who owes whom afterwards», not the sign
 * of a delta: > 0 the buyer owes (by how much it grows or shrinks), < 0 the shop
 * owes the buyer, 0 settled. A debt that grows out of an overpayment counts
 * from zero: the overpayment was ours to return, not a debt of the buyer's.
 */
export function balanceChangeSentence(
  change: OrderBalanceChangeEntity,
): string {
  const before = change.balanceBeforeKop;
  const after = change.balanceAfterKop;
  if (after < 0) return dict.orders.balanceChangeOwed(formatKop(-after));
  if (after === 0) return dict.orders.balanceChangeSettled;
  const debtBefore = Math.max(before, 0);
  if (after >= debtBefore) {
    return dict.orders.balanceChangeDebtGrows(
      formatKop(after - debtBefore),
      formatKop(after),
    );
  }
  return dict.orders.balanceChangeDebtShrinks(
    formatKop(debtBefore - after),
    formatKop(after),
  );
}
