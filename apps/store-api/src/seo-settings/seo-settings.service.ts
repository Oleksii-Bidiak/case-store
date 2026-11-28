import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SeoSettingsRepository } from './seo-settings.repository';
import type { UpdateSeoSettingsDto } from './dto';
import { SeoSettingsEntity, SeoHealthEntity } from './entities';
import { RevalidationNotifier } from '../publishing';

/**
 * Cache tag purged on the storefront after every SEO-settings write. The
 * storefront's `seo-settings-server.ts` fetch is tagged with the same value, so
 * `revalidateTag('seo-settings')` refreshes every ISR page that reads it (root
 * metadata, robots.ts, llms.txt, the Organization `sameAs`).
 */
const SEO_SETTINGS_TAG = 'seo-settings';

@Injectable()
export class SeoSettingsService {
  constructor(
    private readonly repository: SeoSettingsRepository,
    private readonly revalidation: RevalidationNotifier,
  ) {}

  /**
   * Read the SEO settings. An unseeded singleton is created on this read with the
   * zero-config defaults (TASK-2537), so the endpoint never 404s and the `updatedAt`
   * it returns is always a real version for the admin form to echo back.
   */
  async getSettings(): Promise<SeoSettingsEntity> {
    return SeoSettingsEntity.fromPrisma(await this.repository.findSettings());
  }

  /**
   * Save the SEO form (admin-only) — refused with 409 STALE_WRITE when the row changed
   * since the form loaded `expectedUpdatedAt` (TASK-2537) — then ask the storefront to
   * revalidate the `seo-settings` cache tag so ISR pages pick up the change immediately
   * (closing the SiteContactSettings revalidation gap for this module — plan 116 gap 5).
   */
  async updateSettings(dto: UpdateSeoSettingsDto): Promise<SeoSettingsEntity> {
    const { expectedUpdatedAt, ...input } = dto;
    const row = await this.repository.updateSettings(input, new Date(expectedUpdatedAt));

    await this.revalidation.revalidate({ tags: [SEO_SETTINGS_TAG] });

    return SeoSettingsEntity.fromPrisma(row);
  }

  /**
   * Point the store logo at `logoUrl`, or clear it — the logo routes only. It moves the
   * row's `updatedAt`, and the returned entity carries the new one: a client with the SEO
   * form open continues from it rather than 409-ing itself after its own logo change.
   *
   * Inside a caller's transaction (`tx` — the library pick under the asset's lock,
   * TASK-2517) the storefront is NOT revalidated here: before COMMIT it would re-read
   * the old logo. The caller calls {@link revalidateStorefront} once its transaction
   * has committed.
   */
  async setLogoUrl(
    logoUrl: string | null,
    tx?: Prisma.TransactionClient,
  ): Promise<SeoSettingsEntity> {
    const row = await this.repository.setLogoUrl(logoUrl, tx);

    if (!tx) await this.revalidateStorefront();

    return SeoSettingsEntity.fromPrisma(row);
  }

  /** Purge the storefront's `seo-settings` cache tag. */
  async revalidateStorefront(): Promise<void> {
    await this.revalidation.revalidate({ tags: [SEO_SETTINGS_TAG] });
  }

  /**
   * SEO-health checklist counts (TASK-269) for the admin `/settings/seo` page.
   * Six cheap COUNTs run in one `Promise.all` on the repository — no caching
   * beyond the client's TanStack Query layer. The "defaults filled" and
   * "noindex" checks are derived client-side from the settings entity the page
   * already fetches, so they are intentionally not part of this payload.
   */
  async getHealth(): Promise<SeoHealthEntity> {
    const counts = await this.repository.getContentSeoCounts();

    return SeoHealthEntity.fromCounts(counts);
  }
}
