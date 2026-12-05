-- TASK-2049 «Заміна із заліком»: the order created to replace a return's goods,
-- and the two history notes that mark the pair.
--
-- No backfill of "credit_kop" for returns already decided REPLACEMENT: it is
-- computed inside the replacement transaction when it is still NULL.

-- AlterEnum
ALTER TYPE "OrderHistoryNote" ADD VALUE 'REPLACEMENT_ORDER_CREATED';
ALTER TYPE "OrderHistoryNote" ADD VALUE 'REPLACEMENT_FOR_RETURN';

-- AlterTable
ALTER TABLE "returns" ADD COLUMN     "replacement_order_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "returns_replacement_order_id_key" ON "returns"("replacement_order_id");

-- AddForeignKey
ALTER TABLE "returns" ADD CONSTRAINT "returns_replacement_order_id_fkey" FOREIGN KEY ("replacement_order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
