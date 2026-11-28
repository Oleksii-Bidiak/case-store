import { collectionVersion } from '../common/concurrency';

/**
 * The version and the advisory lock of a carousel's hand-picked item list (TASK-2537).
 * The list has no version column, so its version is a fingerprint of its rows
 * ({@link collectionVersion}) — product AND position, so a re-order is a change — and
 * the guard that compares it takes the lock first.
 *
 * EVERY writer of `carousel_items` takes this lock inside its transaction: today that is
 * `PUT /admin/carousels/:id/items` alone (the seed writes outside the app; a product or
 * carousel hard delete only cascades rows away, which moves the version as it should).
 * No reorder uses this namespace.
 *
 * It is a separate token from the carousel's `updatedAt` on purpose: the carousel edit
 * page saves the form and the items from one load, and neither write touches the other's
 * rows, so the page never refuses itself.
 */
export const CAROUSEL_ITEMS_LOCK_RESOURCE = 'carousel-items';

/** A stored item as the version sees it. */
export interface CarouselItemPosition {
  productId: string;
  sortOrder: number;
}

/** One item per row; a product appears at most once per carousel (unique pair). */
export function carouselItemsItems(rows: readonly CarouselItemPosition[]): string[] {
  return rows.map((row) => `${row.productId}=${row.sortOrder}`);
}

export function carouselItemsVersionOf(rows: readonly CarouselItemPosition[]): string {
  return collectionVersion(carouselItemsItems(rows));
}
