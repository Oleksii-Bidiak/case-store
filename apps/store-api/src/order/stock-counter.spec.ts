import { returnStock, takeStock } from './stock-counter';

/**
 * TASK-2704: the stock writes of orders and returns are raw SQL so they leave
 * `products.updated_at` — the admin form's edit version — where it is. These pin the
 * statement shape: the guard sits in the UPDATE's own WHERE, and `updated_at` is never
 * named.
 */
describe('stock-counter', () => {
  const clientWith = (rows: number) => ({ $executeRaw: jest.fn().mockResolvedValue(rows) });
  const statementOf = (client: ReturnType<typeof clientWith>) => {
    const [sql, ...params] = client.$executeRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    return { sql: sql.join('?'), params };
  };

  describe('takeStock', () => {
    it('decrements only while the row still holds the quantity, without touching updated_at', async () => {
      const client = clientWith(1);

      await expect(takeStock(client, 'product-1', 3)).resolves.toBe(1);

      const { sql, params } = statementOf(client);
      expect(sql).toMatch(/UPDATE "products"/);
      expect(sql).toMatch(/SET "stock" = "stock" - \?/);
      expect(sql).toMatch(/"id" = \?/);
      expect(sql).toMatch(/"stock" >= \?/);
      expect(sql).not.toMatch(/updated_at/);
      expect(params).toEqual([3, 'product-1', 3]);
    });

    it('returns 0 when the stock is short — the caller decides what that means', async () => {
      await expect(takeStock(clientWith(0), 'product-1', 3)).resolves.toBe(0);
    });
  });

  describe('returnStock', () => {
    it('increments the row without touching updated_at', async () => {
      const client = clientWith(1);

      await expect(returnStock(client, 'product-1', 2)).resolves.toBeUndefined();

      const { sql, params } = statementOf(client);
      expect(sql).toMatch(/UPDATE "products"/);
      expect(sql).toMatch(/SET "stock" = "stock" \+ \?/);
      expect(sql).toMatch(/"id" = \?/);
      expect(sql).not.toMatch(/updated_at/);
      expect(params).toEqual([2, 'product-1']);
    });

    // Prisma's `update` threw P2025 for a missing row, rolling the transaction back.
    // A raw UPDATE would silently change 0 rows, so the helper keeps the throw.
    it('throws when no row was changed, so the caller’s transaction rolls back', async () => {
      await expect(returnStock(clientWith(0), 'gone-1', 2)).rejects.toThrow(/gone-1/);
    });
  });
});
