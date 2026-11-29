import { Prisma } from '@prisma/client';

/**
 * Unit-spec helper for the raw sort-order writer (TASK-2667, `common/reorder`
 * `buildSortOrderUpdate`): a stateful fake needs to APPLY the statement a mocked
 * `$executeRaw` received, not only match it.
 *
 * Returns `null` for any other raw call (the advisory locks). For a sort-order statement it
 * returns its rows, read back from the bound values in the order the builder binds them:
 * `(id, sortOrder[, parentId])` per row, then the scope values.
 */
export function sortOrderRowsOf(
  query: unknown,
): { id: string; sortOrder: number; parentId?: string | null }[] | null {
  // `Prisma.Sql` is a type only at runtime — duck-type the statement.
  if (!isSql(query) || !/^\s*UPDATE\b/.test(query.text)) return null;
  const withParent = /AS v\(id, sort_order, parent_id\)/.test(query.text);
  const width = withParent ? 3 : 2;
  const rowCount = (query.text.match(/\(\$\d+::text, \$\d+::int/g) ?? []).length;
  const rows = [];
  for (let i = 0; i < rowCount; i++) {
    const [id, sortOrder, parentId] = query.values.slice(i * width, i * width + width);
    rows.push({
      id: id as string,
      sortOrder: sortOrder as number,
      ...(withParent && { parentId: parentId as string | null }),
    });
  }
  return rows;
}

function isSql(query: unknown): query is Prisma.Sql {
  return (
    typeof query === 'object' &&
    query !== null &&
    typeof (query as Prisma.Sql).text === 'string' &&
    Array.isArray((query as Prisma.Sql).values)
  );
}
