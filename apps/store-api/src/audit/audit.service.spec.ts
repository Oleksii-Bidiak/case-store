import { Test, TestingModule } from '@nestjs/testing';
import { PinoLogger } from 'nestjs-pino';
import { UserRole } from '@prisma/client';
import { AuditService } from './audit.service';
import { AuditRepository } from './audit.repository';

const repositoryMock = {
  create: jest.fn(),
  findActorSnapshot: jest.fn(),
  findMany: jest.fn(),
  findLatestActors: jest.fn(),
  findRefNames: jest.fn(),
};

const loggerMock = {
  setContext: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
};

describe('AuditService (TASK-318)', () => {
  let service: AuditService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuditService,
        { provide: AuditRepository, useValue: repositoryMock },
        { provide: PinoLogger, useValue: loggerMock },
      ],
    }).compile();

    service = module.get(AuditService);
  });

  it('NEVER throws — a failed log write must not turn a committed change into a 500', async () => {
    // By the time this runs, the mutation it describes has already committed.
    // Rethrowing would show the operator a 500 for an action that succeeded,
    // and they would retry it.
    repositoryMock.create.mockRejectedValue(new Error('audit table is gone'));

    await expect(service.record({ action: 'product.update' })).resolves.toBeUndefined();
    expect(loggerMock.error).toHaveBeenCalled();
  });

  it('denormalises the actor so the entry survives the account being deleted', async () => {
    repositoryMock.findActorSnapshot.mockResolvedValue({
      email: 'manager@store.com',
      role: UserRole.MANAGER,
    });

    await service.record({ actorId: 'u1', action: 'product.update' });

    expect(repositoryMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'u1',
        actorEmail: 'manager@store.com',
        actorRole: UserRole.MANAGER,
      }),
    );
  });

  it('skips the lookup when the caller already resolved the actor', async () => {
    // The guard has already read the user row on this request; a second query
    // for the same fact is waste on every admin mutation.
    await service.record({
      actorId: 'u1',
      actorEmail: 'a@store.com',
      actorRole: UserRole.ADMIN,
      action: 'product.update',
    });

    expect(repositoryMock.findActorSnapshot).not.toHaveBeenCalled();
  });

  it('writes a system action with no actor at all', async () => {
    // `AuditLog.actorId` deliberately has no FK: a cron job or payment callback
    // has no user, and the log must still record what it did.
    await service.record({ action: 'order.autoCancel', entityType: 'order', entityId: 'o1' });

    expect(repositoryMock.create).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: null, actorEmail: null, actorRole: null }),
    );
    expect(repositoryMock.findActorSnapshot).not.toHaveBeenCalled();
  });

  it('re-sanitises the diff even when the caller says it already did', async () => {
    // Last line before the row is written. "The caller definitely sanitised it"
    // is how secrets end up in logs.
    await service.record({
      action: 'user.setPassword',
      diff: { newPassword: { to: 'hunter2' } },
    });

    const written = repositoryMock.create.mock.calls[0][0] as { diff: unknown };
    expect(JSON.stringify(written.diff)).not.toContain('hunter2');
  });

  // TASK-1830: the actor line of the admin «Видалені» list.
  describe('findLatestActors', () => {
    it('names the actor «first last», and a nameless one null — never by email', async () => {
      repositoryMock.findLatestActors.mockResolvedValue(
        new Map([
          ['p1', { actorId: 'u1', firstName: 'Олена', lastName: ' Коваль ' }],
          ['p2', { actorId: 'u2', firstName: 'Макс', lastName: null }],
          ['p3', { actorId: 'u3', firstName: null, lastName: '' }],
          ['p4', { actorId: 'u4', firstName: '  ', lastName: null }],
        ]),
      );

      const result = await service.findLatestActors('product.remove', 'product', [
        'p1',
        'p2',
        'p3',
        'p4',
      ]);

      expect(repositoryMock.findLatestActors).toHaveBeenCalledWith('product.remove', 'product', [
        'p1',
        'p2',
        'p3',
        'p4',
      ]);
      expect([...result.entries()]).toEqual([
        ['p1', { id: 'u1', name: 'Олена Коваль' }],
        ['p2', { id: 'u2', name: 'Макс' }],
        // A person is on record, but without a name: the id stays, the name is null
        // (the admin says «співробітник») — another employee's email is not exposed.
        ['p3', { id: 'u3', name: null }],
        ['p4', { id: 'u4', name: null }],
      ]);
    });
  });

  // TASK-2534: names for the ids of a page, read in one query per type.
  describe('findMany — refs', () => {
    const P1 = '0b9d2f4e-1c2a-4b3d-9e8f-123456789abc';
    const P2 = '7a1c0e2d-3b4a-4c5d-8e9f-abcdef012345';
    const G1 = '3f2e9a10-55b1-4c6d-9e0f-1234567890ab';
    const K1 = 'c0ffee00-1111-4222-8333-444455556666';

    const entry = (id: string, fields: Record<string, unknown>) => ({
      id,
      actorId: null,
      actorEmail: null,
      actorRole: null,
      entityType: null,
      entityId: null,
      summary: null,
      diff: null,
      ip: null,
      userAgent: null,
      createdAt: new Date('2026-11-20T10:00:00.000Z'),
      action: 'product.update',
      ...fields,
    });

    it('reads every type ONCE for the whole page — never per row', async () => {
      repositoryMock.findMany.mockResolvedValue({
        entries: [
          entry('a1', {
            action: 'product.setGroupMany',
            entityType: 'product',
            diff: { ids: { to: [P1, P2] }, groupId: { to: G1 } },
          }),
          entry('a2', { entityType: 'product', entityId: P1, diff: { groupId: { to: G1 } } }),
          entry('a3', { action: 'carousel.update', entityType: 'carousel', entityId: K1 }),
        ],
        total: 3,
      });
      repositoryMock.findRefNames.mockImplementation((type: string, ids: string[]) =>
        Promise.resolve(
          type === 'product'
            ? ids.map((id) => ({ id, name: `Товар ${id.slice(0, 2)}`, deleted: id === P2 }))
            : type === 'productGroup'
              ? [{ id: G1, name: 'Чохли MagSafe', deleted: false }]
              : [], // the carousel is gone — hard-deleted
        ),
      );

      const page = await service.findMany({ page: 1, limit: 50 });

      expect(repositoryMock.findRefNames).toHaveBeenCalledTimes(3);
      expect(repositoryMock.findRefNames).toHaveBeenCalledWith('product', [P1, P2]);
      expect(repositoryMock.findRefNames).toHaveBeenCalledWith('productGroup', [G1]);
      expect(repositoryMock.findRefNames).toHaveBeenCalledWith('carousel', [K1]);

      expect(page.items[0].refs).toEqual([
        { type: 'product', id: P1, name: 'Товар 0b', deleted: false },
        { type: 'product', id: P2, name: 'Товар 7a', deleted: true },
        { type: 'productGroup', id: G1, name: 'Чохли MagSafe', deleted: false },
      ]);
      expect(page.items[1].refs).toEqual([
        { type: 'product', id: P1, name: 'Товар 0b', deleted: false },
        { type: 'productGroup', id: G1, name: 'Чохли MagSafe', deleted: false },
      ]);
      // Not in the database: deleted, and no name to show.
      expect(page.items[2].refs).toEqual([{ type: 'carousel', id: K1, name: null, deleted: true }]);
    });

    it('asks nothing when the page holds no ids', async () => {
      repositoryMock.findMany.mockResolvedValue({
        entries: [entry('a1', { action: 'seoSettings.update', entityType: 'seoSettings' })],
        total: 1,
      });

      const page = await service.findMany({ page: 1, limit: 50 });

      expect(repositoryMock.findRefNames).not.toHaveBeenCalled();
      expect(page.items[0].refs).toEqual([]);
    });

    it('still serves the log when one lookup fails — that type just stays unnamed', async () => {
      repositoryMock.findMany.mockResolvedValue({
        entries: [
          entry('a1', {
            action: 'product.setGroupMany',
            entityType: 'product',
            diff: { ids: { to: [P1] }, groupId: { to: G1 } },
          }),
        ],
        total: 1,
      });
      repositoryMock.findRefNames.mockImplementation((type: string) =>
        type === 'product'
          ? Promise.reject(new Error('connection reset'))
          : Promise.resolve([{ id: G1, name: 'Чохли MagSafe', deleted: false }]),
      );

      const page = await service.findMany({ page: 1, limit: 50 });

      // An unknown is not «deleted»: the failed type is left out, not guessed.
      expect(page.items[0].refs).toEqual([
        { type: 'productGroup', id: G1, name: 'Чохли MagSafe', deleted: false },
      ]);
      expect(loggerMock.warn).toHaveBeenCalled();
    });
  });
});
