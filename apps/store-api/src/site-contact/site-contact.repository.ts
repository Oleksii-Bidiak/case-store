import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma';
import { SiteContactSettings } from '@prisma/client';
import { ensureSingleton, guardedUpdate, readSingleton } from '../common/concurrency';

/**
 * Well-known fixed ID for the singleton site-contact settings row.
 *
 * There is EXACTLY ONE row in `site_contact_settings`, always identified by this
 * constant. The seed fills it; the first read creates it bare when it is missing
 * (TASK-2537 — see common/concurrency/singleton.util.ts).
 * Shared with `prisma/seed.ts` (TASK-154-F).
 */
export const SINGLETON_ID = '00000000-0000-0000-0000-000000000001';

/**
 * Fields that may be written to the singleton contact-settings row.
 * All are optional — only provided fields are updated.
 */
export interface UpsertSiteContactInput {
  email?: string | null;
  phone?: string | null;
  workingHours?: string | null;
  viberLink?: string | null;
  telegramLink?: string | null;
  instagramLink?: string | null;
}

@Injectable()
export class SiteContactRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Read the singleton contact-settings row, creating it bare (all contacts null) when it
   * does not exist yet — so its `updatedAt` is always a real version the form can echo
   * back (TASK-2537).
   */
  findSettings(): Promise<SiteContactSettings> {
    return readSingleton(this.prisma.siteContactSettings, SINGLETON_ID);
  }

  /**
   * Write the provided fields — only if the row still carries the `updatedAt` the form was
   * loaded with (TASK-2537): of two admin tabs saving the contacts, the later one gets 409
   * STALE_WRITE instead of silently undoing the first. A missing row is created first, so
   * a save from a form that never saw it is a 409, not a 404.
   */
  updateSettings(
    data: UpsertSiteContactInput,
    expectedUpdatedAt: Date,
  ): Promise<SiteContactSettings> {
    return this.prisma.$transaction(async (tx) => {
      await ensureSingleton(tx.siteContactSettings, SINGLETON_ID);
      await guardedUpdate(tx.siteContactSettings, { id: SINGLETON_ID, expectedUpdatedAt }, data);
      return tx.siteContactSettings.findUniqueOrThrow({ where: { id: SINGLETON_ID } });
    });
  }
}
