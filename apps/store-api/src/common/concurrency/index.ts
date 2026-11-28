export { STALE_WRITE, StaleWriteException } from './concurrency.errors';
export {
  ExpectedUpdatedAtDto,
  ExpectedVersionDto,
  IsExpectedUpdatedAt,
  IsExpectedVersion,
} from './expected-version.dto';
export { guardedUpdate } from './guarded-update.util';
export type { GuardedDelegate, GuardTarget, GuardedUpdateOptions } from './guarded-update.util';
export { assertCollectionVersion, collectionVersion } from './collection-version.util';
