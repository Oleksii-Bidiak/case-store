import { lockKey } from '../../common/reorder';

/**
 * The advisory-lock namespace of one person's grants (TASK-2537, TASK-2463). No reorder
 * uses it.
 *
 * EVERY writer of a person's `user_permissions` rows takes this lock first, inside its
 * transaction — `PermissionGrantRepository.replaceForUser` (the grid, a template applied,
 * leaving the staff) and the staff seeder. A writer that skipped it would make the
 * version check of the others serialise nothing.
 */
export const GRANTS_LOCK_RESOURCE = 'staff-permissions';

export const grantsLockKey = (userId: string): string => lockKey(GRANTS_LOCK_RESOURCE, userId);
