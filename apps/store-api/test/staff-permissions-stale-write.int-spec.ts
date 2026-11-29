import { HttpException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PermissionGrantRepository } from '../src/auth/permissions';
import { collectionVersion } from '../src/common/concurrency';
import { PermissionTemplateRepository } from '../src/permission-template/permission-template.repository';
import { PrismaService } from '../src/prisma';

/**
 * Two operators editing one person's rights, or one template (TASK-2537, TASK-2463) — the
 * REAL repositories against a REAL Postgres.
 *
 * A person's grants have no version column: the version is a fingerprint of the set, and
 * what makes comparing it safe is the advisory lock every writer of the set takes first
 * (`staff-permissions:<userId>`). The e2e suite proves the HTTP contract over an in-memory
 * store; only a real database can prove that two writers racing on the same version are
 * SERIALISED — exactly one wins and the other is refused, never both applied.
 *
 * Requires an isolated `*_test` database (forced by setup-int.ts).
 */
describe('Stale writes of rights and templates are refused (integration)', () => {
  let prisma: PrismaService;
  let grants: PermissionGrantRepository;
  let templates: PermissionTemplateRepository;

  const suffix = randomUUID().slice(0, 8);
  let userId: string;
  let templateId: string;

  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? '';
    if (!/test/i.test(url)) {
      throw new Error(`Refusing to run integration tests against a non-test database: "${url}"`);
    }

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
      providers: [PrismaService, PermissionGrantRepository, PermissionTemplateRepository],
    }).compile();

    prisma = moduleRef.get(PrismaService);
    grants = moduleRef.get(PermissionGrantRepository);
    templates = moduleRef.get(PermissionTemplateRepository);

    const user = await prisma.user.create({
      data: {
        email: `stale-grants-${suffix}@test.local`,
        passwordHash: 'x',
        role: UserRole.MANAGER,
      },
    });
    userId = user.id;
  });

  beforeEach(async () => {
    await prisma.userPermission.deleteMany({ where: { userId } });
    await prisma.userPermission.create({ data: { userId, permission: 'orders:read' } });
    await prisma.permissionTemplate.deleteMany({ where: { name: { contains: suffix } } });
    const template = await templates.create({
      name: `Контент ${suffix}`,
      description: null,
      permissions: ['blog:write'],
    });
    templateId = template.id;
  });

  afterAll(async () => {
    await prisma.permissionTemplate.deleteMany({ where: { name: { contains: suffix } } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  function expectStaleWrite(caught: unknown) {
    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(409);
    expect((caught as HttpException).getResponse()).toMatchObject({ error: 'STALE_WRITE' });
  }

  const loadedGrants = async () => collectionVersion(await grants.findByUserId(userId));

  describe("a person's grants", () => {
    it('refuses B’s set over A’s newer one — 409 STALE_WRITE, A’s set stays', async () => {
      const version = await loadedGrants();

      await grants.replaceForUser(userId, ['orders:read', 'orders:write'], {
        expectedVersion: version,
      });
      const caught = await grants
        .replaceForUser(userId, ['blog:write'], { expectedVersion: version })
        .catch((e: unknown) => e);

      expectStaleWrite(caught);
      expect(await grants.findByUserId(userId)).toEqual(['orders:read', 'orders:write']);
    });

    it('lets exactly one of two concurrent writes from one version through', async () => {
      const version = await loadedGrants();

      const results = await Promise.allSettled([
        grants.replaceForUser(userId, ['orders:write'], { expectedVersion: version }),
        grants.replaceForUser(userId, ['blog:write'], { expectedVersion: version }),
      ]);

      const won = results.filter((result) => result.status === 'fulfilled');
      const lost = results.filter((result) => result.status === 'rejected');
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expectStaleWrite((lost[0] as PromiseRejectedResult).reason);
      const winner = (won[0] as PromiseFulfilledResult<{ after: string[] }>).value.after;
      expect(await grants.findByUserId(userId)).toEqual(winner);
    });

    it('reports the set it replaced, read under the lock', async () => {
      const version = await loadedGrants();

      const change = await grants.replaceForUser(userId, ['blog:write'], {
        expectedVersion: version,
      });

      expect(change).toEqual({ before: ['orders:read'], after: ['blog:write'] });
    });

    it('serialises an unversioned clear (leaving the staff) with a versioned write', async () => {
      const version = await loadedGrants();

      const results = await Promise.allSettled([
        grants.replaceForUser(userId, [], { expectedVersion: null }),
        grants.replaceForUser(userId, ['orders:read', 'blog:write'], { expectedVersion: version }),
      ]);

      // Whichever ran second saw the first one's committed set: the clear always lands;
      // the grid write either went first (and was then cleared) or was refused.
      expect(results[0].status).toBe('fulfilled');
      if (results[1].status === 'rejected') expectStaleWrite(results[1].reason);
      expect(await grants.findByUserId(userId)).toEqual([]);
    });
  });

  describe('a template', () => {
    const loadedTemplate = async () =>
      (await prisma.permissionTemplate.findUniqueOrThrow({ where: { id: templateId } })).updatedAt;

    it('refuses B’s edit over A’s newer one — 409 STALE_WRITE, A’s name and set stay', async () => {
      const version = await loadedTemplate();

      await templates.update(templateId, { permissions: ['blog:write', 'pages:write'] }, version);
      const caught = await templates
        .update(templateId, { name: `Інший ${suffix}`, permissions: [] }, version)
        .catch((e: unknown) => e);

      expectStaleWrite(caught);
      const now = await templates.findById(templateId);
      expect(now).toMatchObject({
        name: `Контент ${suffix}`,
        permissions: ['blog:write', 'pages:write'],
      });
    });

    it('moves the version on when only the set changed', async () => {
      const version = await loadedTemplate();

      const updated = await templates.update(templateId, { permissions: ['pages:write'] }, version);

      expect(updated.updatedAt.getTime()).not.toBe(version.getTime());
    });

    it('answers 404 (not 409) for a template that is gone', async () => {
      const version = await loadedTemplate();
      await prisma.permissionTemplate.delete({ where: { id: templateId } });

      const caught = await templates
        .update(templateId, { name: `Інший ${suffix}` }, version)
        .catch((e: unknown) => e);

      expect((caught as HttpException).getStatus()).toBe(404);
    });
  });
});
