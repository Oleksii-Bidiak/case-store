import { buildSortOrderUpdate, writeSortOrders, type SortableTable } from './sort-order-sql.util';

/**
 * The raw sort-order writer (TASK-2667). Its behaviour against Postgres — `updated_at` left
 * alone, stamped only on a parent change — is pinned by `test/reorder-edit-version.int-spec.ts`;
 * this spec pins the statement's shape and the whitelist.
 */
describe('sort-order-sql.util', () => {
  const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

  it('writes only sort_order, every value bound, never updated_at', () => {
    const query = buildSortOrderUpdate('page', [
      { id: 'b', sortOrder: 0 },
      { id: 'a', sortOrder: 1 },
    ]);

    expect(oneLine(query.text)).toBe(
      'UPDATE "pages" AS t SET "sort_order" = v.sort_order FROM (VALUES ($1::text, $2::int),($3::text, $4::int)) AS v(id, sort_order) WHERE t."id" = v.id',
    );
    expect(query.values).toEqual(['b', 0, 'a', 1]);
    expect(query.text).not.toMatch(/updated_at/);
  });

  it('adds the whitelisted scope as a bound, text-compared condition', () => {
    const query = buildSortOrderUpdate('banner', [{ id: 'a', sortOrder: 0 }], {
      placement: 'HERO_SLIDE',
    });

    expect(oneLine(query.text)).toMatch(/WHERE t\."id" = v\.id AND t\."placement"::text = \$3$/);
    expect(query.values).toEqual(['a', 0, 'HERO_SLIDE']);
  });

  it('for a tree, writes parent_id and stamps updated_at ONLY where the parent changes', () => {
    const query = buildSortOrderUpdate('category', [{ id: 'a', sortOrder: 0, parentId: null }]);

    expect(oneLine(query.text)).toContain(
      `"updated_at" = CASE WHEN t."parent_id" IS DISTINCT FROM v.parent_id THEN timezone('UTC', now()) ELSE t."updated_at" END`,
    );
    expect(query.values).toEqual(['a', 0, null]);
  });

  it('refuses a table, a scope key or a parent write the whitelist does not allow', () => {
    const rows = [{ id: 'a', sortOrder: 0 }];

    expect(() => buildSortOrderUpdate('users; --' as SortableTable, rows)).toThrow(
      /not a sortable table/,
    );
    expect(() => buildSortOrderUpdate('page', rows, { 'kind" = 1; --': 'x' })).toThrow(
      /not a scope/,
    );
    expect(() => buildSortOrderUpdate('banner', [{ ...rows[0], parentId: null }])).toThrow(
      /no parent column/,
    );
    expect(() =>
      buildSortOrderUpdate('category', [...rows, { id: 'b', sortOrder: 1, parentId: null }]),
    ).toThrow(/every sort-order write carries parentId/);
  });

  it('issues no statement for an empty batch', async () => {
    const client = { $executeRaw: jest.fn() };

    await writeSortOrders(client, 'page', []);

    expect(client.$executeRaw).not.toHaveBeenCalled();
  });
});
