-- TASK-2050: «Відмова / не забрав» — a shipped parcel the buyer refused or never came
-- for. Until now the operator could only cancel such an order through the generic status
-- change, which left no trace of WHY it was cancelled and nothing to tell it apart from
-- any other cancelled order while the parcel travels back. The action records the reason
-- (and an optional operator remark) on the order and marks its SHIPPED → CANCELLED
-- history row. Stock is not touched here: it comes back with «Посилку повернуто на
-- склад» (TASK-2575) once the parcel is physically in the shop.
--
-- Both columns are nullable with no default: every existing order reads as "not a
-- refused parcel", which is what it is.

-- CreateEnum
CREATE TYPE "OrderRefusalReason" AS ENUM ('REFUSED_AT_PICKUP', 'NOT_PICKED_UP');

-- AlterEnum
ALTER TYPE "OrderHistoryNote" ADD VALUE 'PARCEL_REFUSED';

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "refusal_reason" "OrderRefusalReason",
ADD COLUMN     "refusal_note" TEXT;
