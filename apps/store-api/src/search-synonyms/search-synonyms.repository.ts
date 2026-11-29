import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertCollectionVersion } from '../common/concurrency';
import { PrismaService } from '../prisma';
import { SEARCH_SYNONYMS_LOCK_RESOURCE, synonymListItems } from './search-synonyms-version';

/**
 * Database access for the admin-edited search synonyms (TASK-559).
 *
 * The list is read and written WHOLE: the admin screen edits every group at
 * once and saves them together, so there is no per-row API and no row identity
 * anyone depends on. Returns plain term lists — the domain shape — rather than
 * Prisma rows.
 */
@Injectable()
export class SearchSynonymsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every saved group, in the order the admin left them. Empty = never saved. Through
   * the caller's client when given — the guarded replace reads under its lock.
   */
  async findAllGroups(
    client: Pick<Prisma.TransactionClient, 'searchSynonymGroup'> = this.prisma,
  ): Promise<string[][]> {
    const rows = await client.searchSynonymGroup.findMany({
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { terms: true },
    });
    return rows.map((row) => row.terms);
  }

  /**
   * Replace the whole list in ONE transaction, so a reader never sees half of
   * the old list and half of the new one (or, worse, an empty table — which
   * would read as "use the built-in defaults").
   *
   * TASK-2537: only if the list is still the one the screen loaded — `expectedVersion`
   * is compared under the `search-synonyms` advisory lock (see
   * `search-synonyms-version.ts`); a list that moved on is refused with 409 STALE_WRITE
   * and nothing is written. Returns the list as stored, re-read in the same transaction,
   * for the new version.
   */
  replaceAllGroups(groups: string[][], expectedVersion: string): Promise<string[][]> {
    return this.prisma.$transaction(async (tx) => {
      await assertCollectionVersion(
        tx,
        [SEARCH_SYNONYMS_LOCK_RESOURCE, null],
        async (client) => synonymListItems(await this.findAllGroups(client)),
        expectedVersion,
      );
      await tx.searchSynonymGroup.deleteMany({});
      if (groups.length > 0) {
        await tx.searchSynonymGroup.createMany({
          data: groups.map((terms, sortOrder) => ({ terms, sortOrder })),
        });
      }
      return this.findAllGroups(tx);
    });
  }
}
