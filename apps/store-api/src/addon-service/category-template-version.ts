import { collectionVersion } from '../common/concurrency';

/**
 * The version and the advisory lock of a category's OWN add-on template (TASK-2537).
 * The list has no version column, so its version is a fingerprint of its service ids
 * ({@link collectionVersion}), and the guard that compares it takes the lock first.
 *
 * It is a separate token from the category's `updatedAt` on purpose: the category edit
 * page saves the form and the template from one load, and neither write touches the
 * other's rows, so the page never refuses itself. No reorder uses this namespace.
 */
export const CATEGORY_ADDON_TEMPLATE_LOCK_RESOURCE = 'category-addon-template';

/** One item per service in the template; duplicates cannot occur (unique pair). */
export function templateItems(addonServiceIds: readonly string[]): string[] {
  return [...addonServiceIds];
}

export function categoryTemplateVersionOf(addonServiceIds: readonly string[]): string {
  return collectionVersion(templateItems(addonServiceIds));
}
