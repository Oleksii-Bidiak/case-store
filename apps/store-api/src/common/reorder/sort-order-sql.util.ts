import { Prisma } from '@prisma/client';

/**
 * The ONE writer of a sortable list's `sort_order` (TASK-2667).
 *
 * WHY RAW SQL. Every admin edit form carries its row's `updatedAt` as the version token
 * (TASK-2537), and Prisma stamps `@updatedAt` on EVERY `update`/`updateMany` — including one
 * that only sets `sortOrder`. So a drag in a list moved the version of every row it shifted,
 * and an operator with one of those rows' forms open was refused with «змінив інший
 * співробітник» although nobody had touched anything the form shows (no edit form shows or
 * sends `sortOrder`). `@updatedAt` is applied by the Prisma client, not by the database
 * (there is no trigger), so a statement that names only `sort_order` leaves `updated_at`
 * exactly as it was. The storefront benefits too: the sitemap's `lastModified` and the
 * «Оновлено …» line of `/legal` read `updatedAt`, and a reorder is not a revision.
 *
 * The one exception is a category moved under ANOTHER parent by a tree drag: `parentId` IS
 * on the category form, so that is a real change and the moved row's `updated_at` is
 * stamped — in the same statement, only for the rows whose parent actually differs.
 *
 * One `UPDATE … FROM (VALUES …)` per batch, every value a bound parameter; the table and
 * column identifiers come from {@link SORTABLE_TABLES} alone, never from the caller.
 */

/** A list's table and the columns a write may be scoped or reparented by (`@@map` names). */
interface SortableTableSpec {
  table: string;
  /** camelCase scope key (as callers pass it) → column. Anything else is refused. */
  scope: Readonly<Record<string, string>>;
  /** The parent column, for a tree. Writes carrying `parentId` are refused without one. */
  parent?: string;
}

/** Every table whose `sort_order` a reorder writes — the whitelist. Keys are Prisma models. */
export const SORTABLE_TABLES = {
  attributeDefinition: { table: 'attribute_definitions', scope: { categoryId: 'category_id' } },
  banner: { table: 'banners', scope: { placement: 'placement' } },
  blogCategory: { table: 'blog_categories', scope: {} },
  carousel: { table: 'carousels', scope: {} },
  category: { table: 'categories', scope: {}, parent: 'parent_id' },
  deviceBrand: { table: 'device_brands', scope: {} },
  faqItem: { table: 'faq_items', scope: {} },
  homeBlock: { table: 'home_blocks', scope: {} },
  page: { table: 'pages', scope: {} },
  pickupPoint: { table: 'pickup_points', scope: {} },
} as const satisfies Record<string, SortableTableSpec>;

export type SortableTable = keyof typeof SORTABLE_TABLES;

/** The subset of a (transaction) client the writer needs. */
export interface SortOrderWriteClient {
  $executeRaw(query: Prisma.Sql): PromiseLike<number>;
}

/** One row to write. `parentId` only for a tree (`null` = the root bucket). */
export interface SortOrderSqlRow {
  id: string;
  sortOrder: number;
  parentId?: string | null;
}

const ident = (name: string): Prisma.Sql => Prisma.raw(`"${name}"`);

/**
 * Build the statement {@link writeSortOrders} runs — exported for the unit spec. Throws on a
 * table, scope key or parent write the whitelist does not allow (a programming error).
 */
export function buildSortOrderUpdate(
  table: SortableTable,
  rows: readonly SortOrderSqlRow[],
  scope: Readonly<Record<string, unknown>> = {},
): Prisma.Sql {
  if (!Object.prototype.hasOwnProperty.call(SORTABLE_TABLES, table)) {
    throw new Error(`"${String(table)}" is not a sortable table`);
  }
  const spec: SortableTableSpec = SORTABLE_TABLES[table];

  const withParent = rows.some((row) => row.parentId !== undefined);
  if (withParent && rows.some((row) => row.parentId === undefined)) {
    throw new Error('Either every sort-order write carries parentId, or none does');
  }
  if (withParent && !spec.parent) {
    throw new Error(`"${table}" has no parent column`);
  }

  const scopeSql = Object.entries(scope).map(([key, value]) => {
    const column = Object.prototype.hasOwnProperty.call(spec.scope, key) ? spec.scope[key] : null;
    if (!column) throw new Error(`"${key}" is not a scope of "${table}"`);
    // `::text` on the column, so an enum (`placement`) compares with a bound string.
    return Prisma.sql` AND t.${ident(column)}::text = ${String(value)}`;
  });

  const target = Prisma.sql`${ident(spec.table)} AS t`;
  // `Prisma.join` refuses an empty list, hence the explicit `Prisma.empty`.
  const scopeClause = scopeSql.length > 0 ? Prisma.join(scopeSql, '') : Prisma.empty;
  const where = Prisma.sql`WHERE t."id" = v.id${scopeClause}`;

  if (withParent && spec.parent) {
    const parent = ident(spec.parent);
    const values = rows.map(
      (row) => Prisma.sql`(${row.id}::text, ${row.sortOrder}::int, ${row.parentId ?? null}::text)`,
    );
    // `updated_at` is `TIMESTAMP(3)` holding UTC (Prisma's convention), hence
    // `timezone('UTC', now())` rather than a session-zone-dependent cast of `now()`.
    return Prisma.sql`UPDATE ${target}
      SET "sort_order" = v.sort_order,
          ${parent} = v.parent_id,
          "updated_at" = CASE WHEN t.${parent} IS DISTINCT FROM v.parent_id
                              THEN timezone('UTC', now()) ELSE t."updated_at" END
      FROM (VALUES ${Prisma.join(values)}) AS v(id, sort_order, parent_id)
      ${where}`;
  }

  const values = rows.map((row) => Prisma.sql`(${row.id}::text, ${row.sortOrder}::int)`);
  return Prisma.sql`UPDATE ${target}
    SET "sort_order" = v.sort_order
    FROM (VALUES ${Prisma.join(values)}) AS v(id, sort_order)
    ${where}`;
}

/**
 * Write `sort_order` (and, for a tree, `parent_id`) for `rows` in ONE statement, leaving
 * `updated_at` alone except where a row's parent changes. A row that vanished concurrently,
 * or one outside `scope`, simply matches nothing. An empty batch issues no statement.
 */
export async function writeSortOrders(
  client: SortOrderWriteClient,
  table: SortableTable,
  rows: readonly SortOrderSqlRow[],
  scope: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  if (rows.length === 0) return;
  await client.$executeRaw(buildSortOrderUpdate(table, rows, scope));
}
