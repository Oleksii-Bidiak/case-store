import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertCollectionVersion } from '../../common/concurrency';
import { acquireAdvisoryLocks } from '../../common/reorder';
import { GRANTS_LOCK_RESOURCE, grantsLockKey } from './grants-lock';
import { PrismaService } from '../../prisma';

/**
 * The only writer of `user_permissions` (TASK-477, plan 181).
 *
 * ── WHY THIS LIVES NEXT TO `PermissionRepository` AND NOT IN `staff/` ─────────
 *
 * `PermissionRepository.findActor` READS this table on every admin request. One
 * table, one folder: a second repository in a feature module writing rows the
 * guard reads is how a filter drifts — the reader drops rows naming a key the
 * catalogue no longer declares, and a writer that did not know that would happily
 * store them. The routes that expose these writes live on `StaffController`
 * («Персонал» is where an owner looks), but the DATA belongs with the guard that
 * consults it.
 *
 * ── REPLACE, NEVER DIFF ───────────────────────────────────────────────────────
 *
 * {@link replaceForUser} deletes every row and inserts the new set inside ONE
 * transaction — the shape the retired `replaceRoleGrants` used, kept deliberately.
 * The property it buys is worth stating: **the rows that exist are exactly the
 * rows that were granted**, at every instant, including after a failure. A diff
 * ("add these two, remove that one") has an intermediate state in which the
 * person holds a set nobody chose, and if the second statement fails they keep it
 * — silently, with no error anybody sees, and with the screen still showing what
 * was submitted. There is nothing to reconcile here because there is no state
 * between the two writes that another request can observe.
 *
 * It also makes the operation idempotent: the owner's checkbox grid submits the
 * set it displays, and submitting it twice cannot mean something different from
 * submitting it once.
 *
 * ── NO CACHE, DELIBERATELY ────────────────────────────────────────────────────
 *
 * Nothing needs evicting after a write, because nothing caches the read: since
 * TASK-475 a caller's rights arrive on the same query as the caller. That is what
 * makes plan 181's invariant 8 true — a key revoked here is refused on the
 * target's very NEXT request, not up to a TTL later — and it is why adding a
 * cache in front of `findActor` would quietly re-open a hole this model exists to
 * close.
 */
@Injectable()
export class PermissionGrantRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The keys this person holds personally, sorted.
   *
   * Returns rows as stored, including any naming a key the catalogue no longer
   * declares: this is the EDITING view, and an owner should see the stale row
   * they are about to drop rather than have it vanish from the screen and then
   * reappear in the database. The GUARD applies the catalogue filter instead
   * (`PermissionRepository.findActor`), so a stale row grants nothing meanwhile.
   */
  findByUserId(userId: string): Promise<string[]> {
    return readKeys(this.prisma, userId);
  }

  /**
   * Make `permissions` the complete set this person holds, and report the set it
   * replaced (the audit row's pre-image).
   *
   * Callers MUST have validated the keys (`assertGrantablePermissions`) and the
   * level (`assertMayManage`) first — this method is deliberately dumb about
   * policy, exactly like `StaffRepository.updateRole`, so that the rules live in
   * one place each and are provable without a database.
   *
   * ── THE VERSION AND THE LOCK (TASK-2537, TASK-2463) ──────────────────────────
   *
   * The set has no version column, so its version is a fingerprint of the keys
   * (`collectionVersion`, the `version` the read answers). Every writer takes the
   * advisory lock {@link grantsLockKey} first, then reads the set — so the
   * pre-image is the committed state another writer left, not a read that a
   * concurrent replace could still change, and two writers of one person never
   * interleave their delete and insert.
   *
   * `expectedVersion` is the version the operator's screen loaded; a set that has
   * moved on since is refused with 409 STALE_WRITE and nothing is written. `null`
   * is for a writer with no screen behind it (leaving the staff clears the set):
   * it still takes the lock — a writer that skipped it would make the lock
   * serialise nothing — but has no version to compare.
   */
  async replaceForUser(
    userId: string,
    permissions: readonly string[],
    guard: { expectedVersion: string | null },
  ): Promise<{ before: string[]; after: string[] }> {
    return this.prisma.$transaction(async (tx) => {
      let before: string[] = [];
      const readCurrent = async (client: Prisma.TransactionClient) => {
        before = await readKeys(client, userId);
        return before;
      };

      if (guard.expectedVersion === null) {
        await acquireAdvisoryLocks(tx, [grantsLockKey(userId)]);
        await readCurrent(tx);
      } else {
        await assertCollectionVersion(
          tx,
          [GRANTS_LOCK_RESOURCE, userId],
          readCurrent,
          guard.expectedVersion,
        );
      }

      await tx.userPermission.deleteMany({ where: { userId } });

      if (permissions.length > 0) {
        await tx.userPermission.createMany({
          data: permissions.map((permission) => ({ userId, permission })),
          skipDuplicates: true,
        });
      }

      return { before, after: [...permissions] };
    });
  }
}

/** The keys as stored, sorted — through the caller's client, so a tx sees its own lock. */
async function readKeys(
  client: Pick<Prisma.TransactionClient, 'userPermission'>,
  userId: string,
): Promise<string[]> {
  const rows = await client.userPermission.findMany({
    where: { userId },
    select: { permission: true },
    orderBy: { permission: 'asc' },
  });

  return rows.map((row) => row.permission);
}
