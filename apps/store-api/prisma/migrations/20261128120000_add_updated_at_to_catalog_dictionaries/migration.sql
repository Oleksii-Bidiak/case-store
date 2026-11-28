-- TASK-2537: the admin edit forms of attribute definitions, device brands and device
-- models refuse a stale save with 409 STALE_WRITE, comparing the `updated_at` the form
-- loaded. These three tables never had the column. Existing rows get the migration
-- time, which is a valid first version: no form holds a token that predates the
-- column, because no read returned one.

-- AlterTable
ALTER TABLE "attribute_definitions" ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "device_brands" ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "device_models" ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
