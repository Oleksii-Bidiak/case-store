// Site Contact Module — public API
export { SiteContactModule } from './site-contact.module';
export { SiteContactService } from './site-contact.service';
export { SiteContactSettingsEntity } from './entities';
export { UpdateSiteContactDto } from './dto';
// TASK-2528: the launch checklist reads this singleton and compares it to the seed.
export { SINGLETON_ID as SITE_CONTACT_SINGLETON_ID } from './site-contact.repository';
export { SEED_CONTACT_EMAIL, SEED_CONTACT_PHONE } from './seed-contacts';
