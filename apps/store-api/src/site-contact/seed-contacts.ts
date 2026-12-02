/**
 * The DUMMY contacts the seed writes into the `SiteContactSettings` singleton (TASK-311):
 * placeholders the owner replaces before launch, not real contacts.
 *
 * They live here, not in the seeder, because the API reads them too: the launch checklist
 * (TASK-2528) counts the contacts step as done only once the owner has replaced them, so
 * the seeder and the check must share one copy.
 */
export const SEED_CONTACT_EMAIL = 'support@casestore.ua';

export const SEED_CONTACT_PHONE = '+380 44 000 0000';
