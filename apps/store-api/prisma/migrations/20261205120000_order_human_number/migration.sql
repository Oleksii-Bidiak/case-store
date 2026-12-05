-- A human order number (TASK-2051, owner decision B-12 topic 3): `#10045`
-- instead of the first 8 characters of the UUID, which nobody can dictate over
-- the phone. The UUID stays the primary key and the key in every URL.
--
-- The sequence starts at 10001 so the number does not reveal how many orders
-- the shop has taken. It carries the name SERIAL would have given it
-- ("orders_number_seq") and is owned by the column, so Prisma's
-- `@default(autoincrement())` sees no drift.
--
-- Existing orders are numbered in the order they were placed. Soft-deleted
-- rows are numbered too: uniqueness does not depend on "deleted_at", and a
-- deleted order must not free its number for another one. "id" is only a
-- deterministic tie-break for rows created in the same instant.
--
-- Gaps after rolled-back transactions are a property of a sequence and are
-- accepted.
CREATE SEQUENCE "orders_number_seq" AS integer START WITH 10001;

ALTER TABLE "orders" ADD COLUMN "number" INTEGER;

UPDATE "orders" AS o
SET "number" = numbered."number"
FROM (
  SELECT "id", 10000 + row_number() OVER (ORDER BY "created_at", "id") AS "number"
  FROM "orders"
) AS numbered
WHERE o."id" = numbered."id";

-- Continue after the last backfilled number; an empty table hands out 10001.
SELECT setval('orders_number_seq', (SELECT COALESCE(MAX("number"), 10000) FROM "orders"), true);

ALTER TABLE "orders" ALTER COLUMN "number" SET DEFAULT nextval('orders_number_seq');
ALTER TABLE "orders" ALTER COLUMN "number" SET NOT NULL;
ALTER SEQUENCE "orders_number_seq" OWNED BY "orders"."number";

CREATE UNIQUE INDEX "orders_number_key" ON "orders"("number");
