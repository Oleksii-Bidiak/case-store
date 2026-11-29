import { ensureSingleton, readSingleton } from './singleton.util';

/**
 * The settings singletons always exist once read (TASK-2537), so the token a form holds
 * is a real `updatedAt`. Proven on a real Postgres in settings-stale-write.int-spec.
 */

const ID = '00000000-0000-0000-0000-000000000002';

function makeDelegate(existing: unknown) {
  return {
    findUnique: jest.fn().mockResolvedValue(existing),
    findUniqueOrThrow: jest.fn().mockResolvedValue({ id: ID, created: true }),
    createMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
}

describe('ensureSingleton', () => {
  it('inserts the bare row with ON CONFLICT DO NOTHING semantics', async () => {
    const delegate = makeDelegate(null);

    await ensureSingleton(delegate, ID);

    expect(delegate.createMany).toHaveBeenCalledWith({ data: [{ id: ID }], skipDuplicates: true });
  });
});

describe('readSingleton', () => {
  it('returns an existing row with one read and no write', async () => {
    const row = { id: ID };
    const delegate = makeDelegate(row);

    await expect(readSingleton(delegate, ID)).resolves.toBe(row);
    expect(delegate.createMany).not.toHaveBeenCalled();
  });

  it('creates a missing row, then returns it as stored', async () => {
    const delegate = makeDelegate(null);

    await expect(readSingleton(delegate, ID)).resolves.toEqual({ id: ID, created: true });
    expect(delegate.createMany).toHaveBeenCalledWith({ data: [{ id: ID }], skipDuplicates: true });
    expect(delegate.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: ID } });
  });
});
