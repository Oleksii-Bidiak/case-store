import { Injectable } from '@nestjs/common';
import { SiteContactRepository } from './site-contact.repository';
import type { UpdateSiteContactDto } from './dto';
import { SiteContactSettingsEntity } from './entities';
import { RevalidationNotifier } from '../publishing';

/**
 * Cache tag purged on the storefront after every site-contact write. The
 * storefront's `site-contact-server.ts` fetch is tagged with the same value, so
 * `revalidateTag('site-contact')` refreshes every ISR page that reads it (the
 * footer social links / phone / hours and the homepage Organization `sameAs`).
 */
const SITE_CONTACT_TAG = 'site-contact';

@Injectable()
export class SiteContactService {
  constructor(
    private readonly repository: SiteContactRepository,
    private readonly revalidation: RevalidationNotifier,
  ) {}

  /**
   * Read the contact settings. An unseeded singleton is created on this read with all
   * contacts null (TASK-2537), so the endpoint never 404s and the `updatedAt` it returns
   * is always a real version for the admin form to echo back.
   */
  async getSettings(): Promise<SiteContactSettingsEntity> {
    return SiteContactSettingsEntity.fromPrisma(await this.repository.findSettings());
  }

  /**
   * Save the contact settings (admin-only) — refused with 409 STALE_WRITE when the row
   * changed since the form loaded `expectedUpdatedAt` (TASK-2537) — then ask the
   * storefront to revalidate the `site-contact` cache tag so ISR pages pick up the change
   * immediately (the footer contact block and the homepage Organization `sameAs` JSON-LD)
   * instead of waiting for the 1h ISR window.
   */
  async updateSettings(dto: UpdateSiteContactDto): Promise<SiteContactSettingsEntity> {
    const { expectedUpdatedAt, ...input } = dto;
    const row = await this.repository.updateSettings(input, new Date(expectedUpdatedAt));

    await this.revalidation.revalidate({ tags: [SITE_CONTACT_TAG] });

    return SiteContactSettingsEntity.fromPrisma(row);
  }
}
