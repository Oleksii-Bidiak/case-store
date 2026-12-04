-- TASK-2083: «Оплачу при отриманні» — the history note on the current → current STATUS
-- row written when the customer switches an unpaid online order to cash on delivery.

-- AlterEnum
ALTER TYPE "OrderHistoryNote" ADD VALUE 'PAY_ON_DELIVERY_CHOSEN';
