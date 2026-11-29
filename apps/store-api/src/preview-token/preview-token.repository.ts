import { Injectable } from '@nestjs/common';
import { PageKind } from '@prisma/client';
import { PrismaService } from '../prisma';
import { ensureSingleton } from '../common/concurrency';
import { SEO_SETTINGS_SINGLETON_ID as SEO_SETTINGS_ID } from '../seo-settings';

/** What a preview link points at: enough to build its storefront path. */
export interface PreviewTargetRecord {
  id: string;
  slug: string;
}

export interface PreviewPageTargetRecord extends PreviewTargetRecord {
  kind: PageKind;
}

/**
 * Prisma access for the signed preview links (TASK-668): the token generation on the
 * SEO-settings singleton, and the minimal lookups that turn a scope into a storefront
 * path. Every lookup ignores publish status on purpose — previewing a draft is the
 * whole point — but a tombstoned product is gone and is not previewable.
 */
@Injectable()
export class PreviewTokenRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The current generation; 0 when the singleton row does not exist yet. */
  async getVersion(): Promise<number> {
    const row = await this.prisma.seoSettings.findUnique({
      where: { id: SEO_SETTINGS_ID },
      select: { previewTokenVersion: true },
    });
    return row?.previewTokenVersion ?? 0;
  }

  /**
   * Bump the generation (revoke every issued token); returns the new one.
   *
   * Raw SQL on purpose (TASK-2537): the row's `updated_at` is the SEO form's edit version,
   * and Prisma's `@updatedAt` would move it — an operator with the SEO form open would be
   * refused with 409 STALE_WRITE after revoking previews, for a change that is not on the
   * form. The increment stays one atomic statement; the row is ensured first because the
   * UPDATE needs one to bump.
   */
  async bumpVersion(): Promise<number> {
    await ensureSingleton(this.prisma.seoSettings, SEO_SETTINGS_ID);
    const [row] = await this.prisma.$queryRaw<[{ version: number }]>`
      UPDATE "seo_settings"
         SET "preview_token_version" = "preview_token_version" + 1
       WHERE "id" = ${SEO_SETTINGS_ID}
      RETURNING "preview_token_version" AS "version"`;
    return row.version;
  }

  findProduct(id: string): Promise<PreviewTargetRecord | null> {
    return this.prisma.product.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, slug: true },
    });
  }

  findPage(id: string): Promise<PreviewPageTargetRecord | null> {
    return this.prisma.page.findUnique({
      where: { id },
      select: { id: true, slug: true, kind: true },
    });
  }

  findPost(id: string): Promise<PreviewTargetRecord | null> {
    return this.prisma.blogPost.findUnique({ where: { id }, select: { id: true, slug: true } });
  }
}
