import { HomeBlockType, PublishStatus } from '@prisma/client';
import { PrismaService } from '../prisma';
import { ReorderStaleError } from '../common/reorder';
import { HomeBlockRepository } from './home-block.repository';
import { sortOrderRowsOf } from '../../test/sort-order-writes.mock';

const row = {
  id: 'block',
  type: HomeBlockType.CAROUSEL,
  title: null,
  sortOrder: 4,
  status: PublishStatus.PUBLISHED,
  publishedAt: null,
  scheduledAt: null,
  carouselId: 'c1',
  carousel: null,
  tabs: [],
  createdAt: new Date(),
  updatedAt: new Date(),
};

/** One delegate shared by the singleton client and the transaction client. */
const homeBlock = {
  findMany: jest.fn(),
  findUnique: jest.fn(),
  findUniqueOrThrow: jest.fn(),
  findFirst: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  updateMany: jest.fn(),
  deleteMany: jest.fn(),
};
const homeBlockTab = { deleteMany: jest.fn(), createMany: jest.fn() };
const tx = { homeBlock, homeBlockTab, $executeRaw: jest.fn() };
const prisma = {
  homeBlock,
  homeBlockTab,
  $transaction: jest.fn((fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
};

describe('HomeBlockRepository (TASK-661)', () => {
  let repository: HomeBlockRepository;

  beforeEach(() => {
    jest.clearAllMocks();
    homeBlock.create.mockResolvedValue(row);
    homeBlock.update.mockResolvedValue(row);
    repository = new HomeBlockRepository(prisma as unknown as PrismaService);
  });

  it('reads the public page PUBLISHED-only in page order with carousels and tabs in ONE query', async () => {
    homeBlock.findMany.mockResolvedValue([row]);

    await repository.findForPage({ includeUnpublished: false });

    expect(homeBlock.findMany).toHaveBeenCalledTimes(1);
    expect(homeBlock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: PublishStatus.PUBLISHED },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        include: expect.objectContaining({ carousel: true, tabs: expect.anything() }),
      }),
    );
  });

  it('reads every status for a preview', async () => {
    homeBlock.findMany.mockResolvedValue([]);
    await repository.findForPage({ includeUnpublished: true });
    expect(homeBlock.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {} }));
  });

  const newBlock = {
    type: HomeBlockType.CAROUSEL,
    title: null,
    carouselId: 'c1',
    tabCarouselIds: [] as string[],
    status: PublishStatus.DRAFT,
    publishedAt: null,
    scheduledAt: null,
  };

  /**
   * The sortOrder writes the renumbering made, as `[id, sortOrder]` — read from the raw
   * statement (TASK-2667: a renumbering never goes through `updateMany`, which would move
   * the shifted blocks' `updatedAt`, their edit dialog's version token).
   */
  const sortOrderWrites = () => {
    expect(homeBlock.updateMany).not.toHaveBeenCalled();
    return tx.$executeRaw.mock.calls
      .flatMap(([query]: [unknown]) => sortOrderRowsOf(query) ?? [])
      .map((write) => [write.id, write.sortOrder]);
  };

  it('appends under the page lock: lock BEFORE the page read, slot = n, tabs in order', async () => {
    homeBlock.findMany.mockResolvedValue([
      { id: 'a', sortOrder: 0 },
      { id: 'b', sortOrder: 1 },
    ]);

    await repository.create({
      ...newBlock,
      type: HomeBlockType.TABS,
      title: 'X',
      carouselId: null,
      tabCarouselIds: ['a', 'b'],
    });

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      homeBlock.findMany.mock.invocationCallOrder[0],
    );
    expect(homeBlock.findMany).toHaveBeenCalledWith({
      select: { id: true, sortOrder: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(homeBlock.updateMany).not.toHaveBeenCalled();
    expect(homeBlock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sortOrder: 2,
          tabs: {
            create: [
              { carouselId: 'a', sortOrder: 0 },
              { carouselId: 'b', sortOrder: 1 },
            ],
          },
        }),
      }),
    );
  });

  // W3: `position` is an index into the page, whatever the stored numbers are.
  it('inserts at a 0-based INDEX of the page order, not at a raw sortOrder, and renumbers densely', async () => {
    // Gaps and a tie, as an old page could carry them.
    homeBlock.findMany.mockResolvedValue([
      { id: 'a', sortOrder: 0 },
      { id: 'b', sortOrder: 5 },
      { id: 'c', sortOrder: 5 },
      { id: 'd', sortOrder: 9 },
    ]);
    homeBlock.create.mockResolvedValue({ ...row, id: 'new' });

    await repository.create({ ...newBlock, position: 2 });

    expect(homeBlock.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ sortOrder: 2 }) }),
    );
    // a stays at 0, new is created AT 2; only the rows off their index are written.
    expect(sortOrderWrites()).toEqual([
      ['b', 1],
      ['c', 3],
      ['d', 4],
    ]);
  });

  it('inserts at position 0 as the first block', async () => {
    homeBlock.findMany.mockResolvedValue([
      { id: 'a', sortOrder: 0 },
      { id: 'b', sortOrder: 1 },
    ]);
    homeBlock.create.mockResolvedValue({ ...row, id: 'new' });

    await repository.create({ ...newBlock, position: 0 });

    expect(homeBlock.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ sortOrder: 0 }) }),
    );
    expect(sortOrderWrites()).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
  });

  it('treats a position past the end as an append', async () => {
    homeBlock.findMany.mockResolvedValue([
      { id: 'a', sortOrder: 0 },
      { id: 'b', sortOrder: 1 },
      { id: 'c', sortOrder: 2 },
    ]);
    homeBlock.create.mockResolvedValue({ ...row, id: 'new' });

    await repository.create({ ...newBlock, position: 40 });

    expect(homeBlock.updateMany).not.toHaveBeenCalled();
    expect(homeBlock.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ sortOrder: 3 }) }),
    );
  });

  /** TASK-2537: every edit echoes the `updatedAt` its dialog loaded. */
  const LOADED_AT = '2026-01-01T00:00:00.000Z';

  it('replaces the tab list under the page lock, AFTER the guarded write of the block row', async () => {
    homeBlock.findUniqueOrThrow.mockResolvedValue(row);
    homeBlock.updateMany.mockResolvedValue({ count: 1 });

    await repository.update('block', { tabCarouselIds: ['b', 'a'] }, LOADED_AT);

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      homeBlockTab.deleteMany.mock.invocationCallOrder[0],
    );
    // The block row first: a block deleted underneath answers 404, not an FK error; and
    // the row lock the guard takes makes the tab replace atomic with the version check.
    expect(homeBlock.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      homeBlockTab.deleteMany.mock.invocationCallOrder[0],
    );
    expect(homeBlock.updateMany).toHaveBeenCalledWith({
      where: { id: 'block', updatedAt: new Date(LOADED_AT) },
      // A tabs-only edit stamps the row, or the tab list would move under the same token.
      data: expect.objectContaining({ updatedAt: expect.any(Date) }),
    });
    expect(homeBlockTab.deleteMany).toHaveBeenCalledWith({ where: { homeBlockId: 'block' } });
    expect(homeBlockTab.createMany).toHaveBeenCalledWith({
      data: [
        { homeBlockId: 'block', carouselId: 'b', sortOrder: 0 },
        { homeBlockId: 'block', carouselId: 'a', sortOrder: 1 },
      ],
    });
  });

  it('leaves the tabs and the lock alone when the edit does not name them', async () => {
    homeBlock.findUniqueOrThrow.mockResolvedValue(row);
    homeBlock.updateMany.mockResolvedValue({ count: 1 });

    await repository.update('block', { title: 'Y' }, LOADED_AT);

    expect(homeBlockTab.deleteMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('never writes null for a field it was handed as null (defence in depth)', async () => {
    homeBlock.findUniqueOrThrow.mockResolvedValue(row);
    homeBlock.updateMany.mockResolvedValue({ count: 1 });

    await repository.update(
      'block',
      {
        title: null,
        carouselId: null,
        tabCarouselIds: null,
      } as unknown as Parameters<HomeBlockRepository['update']>[1],
      LOADED_AT,
    );

    expect(homeBlock.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ title: undefined, carouselId: undefined }),
      }),
    );
    expect(homeBlockTab.deleteMany).not.toHaveBeenCalled();
  });

  it('refuses a stale edit with 409 STALE_WRITE before the tabs are touched (TASK-2537)', async () => {
    homeBlock.updateMany.mockResolvedValue({ count: 0 });
    homeBlock.findFirst.mockResolvedValue({ updatedAt: new Date() });

    await expect(
      repository.update('block', { tabCarouselIds: ['a'] }, LOADED_AT),
    ).rejects.toMatchObject({ response: { error: 'STALE_WRITE' } });
    expect(homeBlockTab.deleteMany).not.toHaveBeenCalled();
    expect(homeBlockTab.createMany).not.toHaveBeenCalled();
  });

  // W3: delete compacts the page so `position` and the stored order agree.
  it('deletes under the page lock and compacts the page to 0..n-1', async () => {
    homeBlock.deleteMany.mockResolvedValue({ count: 1 });
    homeBlock.findMany.mockResolvedValue([
      { id: 'a', sortOrder: 0 },
      { id: 'c', sortOrder: 2 },
      { id: 'd', sortOrder: 3 },
    ]);

    await expect(repository.delete('b')).resolves.toBe(true);

    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      homeBlock.deleteMany.mock.invocationCallOrder[0],
    );
    expect(homeBlock.deleteMany).toHaveBeenCalledWith({ where: { id: 'b' } });
    expect(sortOrderWrites()).toEqual([
      ['c', 1],
      ['d', 2],
    ]);
  });

  it('reports a block that was already gone instead of throwing', async () => {
    homeBlock.deleteMany.mockResolvedValue({ count: 0 });

    await expect(repository.delete('gone')).resolves.toBe(false);
    expect(homeBlock.findMany).not.toHaveBeenCalled();
  });

  it('flips due SCHEDULED blocks live', async () => {
    homeBlock.updateMany.mockResolvedValue({ count: 2 });
    const now = new Date();

    await expect(repository.publishDue(now)).resolves.toBe(2);
    expect(homeBlock.updateMany).toHaveBeenCalledWith({
      where: { status: PublishStatus.SCHEDULED, scheduledAt: { lte: now } },
      data: { status: PublishStatus.PUBLISHED, publishedAt: now, scheduledAt: null },
    });
  });

  // TASK-2673: the list row's publish / unpublish carry the row's version.
  it('publishes and unpublishes through the guarded write, re-read in the transaction', async () => {
    const ROW_AT = '2026-01-01T00:00:00.000Z';
    const now = new Date('2026-07-05T00:00:00.000Z');
    homeBlock.updateMany.mockResolvedValue({ count: 1 });
    homeBlock.findUniqueOrThrow.mockResolvedValue(row);

    await repository.publish('block', ROW_AT, now);
    await repository.unpublish('block', ROW_AT);

    expect(homeBlock.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: 'block', updatedAt: new Date(ROW_AT) },
      data: { status: PublishStatus.PUBLISHED, publishedAt: now, scheduledAt: null },
    });
    expect(homeBlock.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: 'block', updatedAt: new Date(ROW_AT) },
      data: { status: PublishStatus.DRAFT, publishedAt: null, scheduledAt: null },
    });
    expect(homeBlock.update).not.toHaveBeenCalled();
  });

  it('refuses a stale publish with 409 STALE_WRITE', async () => {
    homeBlock.updateMany.mockResolvedValue({ count: 0 });
    homeBlock.findFirst.mockResolvedValue({ updatedAt: new Date() });

    await expect(repository.publish('block', '2026-01-01T00:00:00.000Z')).rejects.toMatchObject({
      response: { error: 'STALE_WRITE' },
    });
  });

  it('purges the homepage tags when the scheduler flips rows', () => {
    expect(repository.revalidateTarget).toEqual({
      tags: ['home-blocks', 'carousels'],
      paths: ['/'],
    });
  });
});

/**
 * Two admin tabs reordering the homepage (TASK-2547). A stateful fake: the snapshot read
 * WITHOUT an `orderBy` comes back in storage order (as Postgres may), WITH one in page
 * order — so the test also pins that the snapshot is read in the order the list returns.
 */
describe('HomeBlockRepository.reorder × a second tab (TASK-2547)', () => {
  type Stored = { id: string; sortOrder: number; createdAt: Date };
  let store: Stored[];
  let repository: HomeBlockRepository;

  const pageOrder = () =>
    [...store].sort(
      (a, b) =>
        a.sortOrder - b.sortOrder ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    );
  const savedOrder = () => pageOrder().map((block) => block.id);

  beforeEach(() => {
    jest.clearAllMocks();
    const created = (n: number) => new Date(`2026-01-0${n}T00:00:00.000Z`);
    // Storage order deliberately differs from page order (C was updated last).
    store = [
      { id: 'A', sortOrder: 0, createdAt: created(1) },
      { id: 'B', sortOrder: 1, createdAt: created(2) },
      { id: 'C', sortOrder: 2, createdAt: created(3) },
    ];
    homeBlock.findMany.mockImplementation((args: { orderBy?: unknown; select?: unknown }) => {
      const rows =
        args.orderBy === undefined ? [...store.slice(-1), ...store.slice(0, -1)] : pageOrder();
      return Promise.resolve(
        args.select
          ? rows.map(({ id, sortOrder }) => ({ id, sortOrder }))
          : rows.map((block) => ({ ...row, ...block })),
      );
    });
    // The advisory lock resolves; the raw sort-order write (TASK-2667) is applied to the store.
    tx.$executeRaw.mockImplementation((query: unknown) => {
      for (const write of sortOrderRowsOf(query) ?? []) {
        const block = store.find((candidate) => candidate.id === write.id);
        if (block) block.sortOrder = write.sortOrder;
      }
      return Promise.resolve(1);
    });
    repository = new HomeBlockRepository(prisma as unknown as PrismaService);
  });

  it('saves a reorder whose expectedIds is the page as loaded', async () => {
    const result = await repository.reorder(['C', 'A', 'B'], ['A', 'B', 'C']);

    expect(result.map((block) => block.id)).toEqual(['C', 'A', 'B']);
    expect(savedOrder()).toEqual(['C', 'A', 'B']);
  });

  it('refuses the second tab (same set, stale expectedIds) with STALE — the first tab’s order stays', async () => {
    const loaded = ['A', 'B', 'C']; // both tabs loaded this
    await repository.reorder(['C', 'A', 'B'], loaded); // tab 1 saves

    await expect(repository.reorder(['B', 'A', 'C'], loaded)).rejects.toBeInstanceOf(
      ReorderStaleError,
    );
    expect(savedOrder()).toEqual(['C', 'A', 'B']);
  });

  it('refuses a reorder naming a block deleted since the load with STALE, not NOT_FOUND', async () => {
    store = store.filter((block) => block.id !== 'B');

    await expect(repository.reorder(['B', 'A', 'C'], ['A', 'B', 'C'])).rejects.toBeInstanceOf(
      ReorderStaleError,
    );
    expect(savedOrder()).toEqual(['A', 'C']);
  });
});
