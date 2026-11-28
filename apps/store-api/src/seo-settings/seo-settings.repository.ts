import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma';
import { Prisma, PublishStatus, SeoSettings } from '@prisma/client';
import { ensureSingleton, guardedUpdate, readSingleton } from '../common/concurrency';

/**
 * Well-known fixed ID for the singleton SEO-settings row.
 *
 * There is EXACTLY ONE row in `seo_settings`, always identified by this
 * constant. The seed fills it; the first read creates it bare when it is missing
 * (TASK-2537 — see common/concurrency/singleton.util.ts).
 * Distinct from `SiteContactRepository.SINGLETON_ID` (`...0001`) so the two
 * singletons never collide in logs / seed output (plan 116 Decision 1).
 */
export const SINGLETON_ID = '00000000-0000-0000-0000-000000000002';

/**
 * Fields the SEO form writes to the singleton row. All are optional — only provided
 * fields are updated. `logoUrl` is not one of them: only the logo routes write it
 * ({@link SeoSettingsRepository.setLogoUrl}).
 */
export interface UpsertSeoSettingsInput {
  /** Store display name (TASK-433); null/absent → the storefront's SITE_NAME fallback. */
  siteName?: string | null;
  defaultMetaTitle?: string | null;
  defaultMetaDescription?: string | null;
  titleTemplate?: string | null;
  defaultOgImage?: string | null;
  googleSiteVerification?: string | null;
  bingSiteVerification?: string | null;
  noindexSite?: boolean;
  llmsTxtSummary?: string | null;
  additionalSameAsLinks?: string[];
}

/**
 * Six catalog COUNTs for the SEO-health checklist (TASK-269): for each of
 * products / categories / pages, how many LIVE rows lack their own `metaTitle`
 * (the numerator — relying on auto-generated titles, which is fine, not an
 * error) and how many are live at all (the denominator).
 */
export interface ContentSeoCounts {
  productsMissingMetaTitle: number;
  productsTotal: number;
  categoriesMissingMetaTitle: number;
  categoriesTotal: number;
  pagesMissingMetaTitle: number;
  pagesTotal: number;
  /** Published pages with no own metaDescription (TASK-285-J). */
  pagesMissingMetaDescription: number;
  /** Published pages whose stripped-HTML content is < 300 chars (TASK-285-J). */
  pagesThinContent: number;
}

@Injectable()
export class SeoSettingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Read the singleton SEO-settings row, creating it bare (column defaults) when it does
   * not exist yet — so its `updatedAt` is always a real version the form can echo back
   * (TASK-2537).
   */
  findSettings(): Promise<SeoSettings> {
    return readSingleton(this.prisma.seoSettings, SINGLETON_ID);
  }

  /**
   * Write the SEO form's fields — only if the row still carries the `updatedAt` the form
   * was loaded with (TASK-2537): of two admin tabs saving the form, the later one gets 409
   * STALE_WRITE instead of silently undoing the first. A missing row is created first, so
   * a save from a form that never saw it is a 409, not a 404.
   */
  updateSettings(data: UpsertSeoSettingsInput, expectedUpdatedAt: Date): Promise<SeoSettings> {
    return this.prisma.$transaction(async (tx) => {
      await ensureSingleton(tx.seoSettings, SINGLETON_ID);
      await guardedUpdate(tx.seoSettings, { id: SINGLETON_ID, expectedUpdatedAt }, data);
      return tx.seoSettings.findUniqueOrThrow({ where: { id: SINGLETON_ID } });
    });
  }

  /**
   * Point the logo at `logoUrl` (or clear it). A separate admin action, not the SEO form,
   * so it carries no token — but it DOES move `updatedAt`: the logo is a setting like any
   * other, and the answer carries the new version for the open form to continue from.
   * Takes the caller's transaction when given (the library pick writes under the
   * asset's lock, TASK-2517).
   */
  async setLogoUrl(logoUrl: string | null, tx?: Prisma.TransactionClient): Promise<SeoSettings> {
    const db = tx ?? this.prisma;
    await ensureSingleton(db.seoSettings, SINGLETON_ID);
    return db.seoSettings.update({ where: { id: SINGLETON_ID }, data: { logoUrl } });
  }

  /**
   * Six cheap COUNTs for the SEO-health checklist (TASK-269), run in one
   * `Promise.all` — no joins, no N+1 — mirroring `DashboardRepository.getNeedsAction()`.
   *
   * "Live" scoping follows each entity's canonical visibility gate (plan 131
   * Design Decision 2), so draft/inactive/soft-deleted rows are excluded from
   * BOTH the missing-metaTitle numerator and the total denominator:
   *   - Products:   `isActive: true, deletedAt: null` (visibility toggle + tombstone)
   *   - Categories: `isActive: true, deletedAt: null` (visibility toggle + the
   *                 tombstone TASK-651 added — a tombstone is also inactive, the
   *                 explicit filter keeps the rule from resting on that)
   *   - Pages:      `status: PUBLISHED` (the Етап-2 publishing gate — NOT the
   *                 derived `isActive` mirror, per plan 104)
   */
  async getContentSeoCounts(): Promise<ContentSeoCounts> {
    const [
      productsMissingMetaTitle,
      productsTotal,
      categoriesMissingMetaTitle,
      categoriesTotal,
      pagesMissingMetaTitle,
      pagesTotal,
      pagesMissingMetaDescription,
      pagesThinContent,
    ] = await Promise.all([
      this.prisma.product.count({
        where: { metaTitle: null, isActive: true, deletedAt: null },
      }),
      this.prisma.product.count({ where: { isActive: true, deletedAt: null } }),
      this.prisma.category.count({ where: { metaTitle: null, isActive: true, deletedAt: null } }),
      this.prisma.category.count({ where: { isActive: true, deletedAt: null } }),
      this.prisma.page.count({
        where: { metaTitle: null, status: PublishStatus.PUBLISHED },
      }),
      this.prisma.page.count({ where: { status: PublishStatus.PUBLISHED } }),
      this.prisma.page.count({
        where: { metaDescription: null, status: PublishStatus.PUBLISHED },
      }),
      this.countThinContentPages(),
    ]);

    return {
      productsMissingMetaTitle,
      productsTotal,
      categoriesMissingMetaTitle,
      categoriesTotal,
      pagesMissingMetaTitle,
      pagesTotal,
      pagesMissingMetaDescription,
      pagesThinContent,
    };
  }

  /**
   * Count published pages with "thin" content — stripped-HTML length < 300
   * chars (TASK-285-J). Prisma has no string-length filter operator, so this
   * is a constant raw query (tagged template, no interpolated values — zero
   * injection surface). Proven against a live Postgres in
   * `seo-settings.e2e-spec.ts` (the TASK-238 wrong-table-name failure class is
   * only catchable there).
   */
  private async countThinContentPages(): Promise<number> {
    const rows = await this.prisma.$queryRaw<[{ count: bigint }]>`
      SELECT COUNT(*)::bigint AS count FROM pages
      WHERE status = 'PUBLISHED'
        AND length(regexp_replace(content, '<[^>]*>', '', 'g')) < 300
    `;
    return Number(rows[0]?.count ?? 0);
  }
}
