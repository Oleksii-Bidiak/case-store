/**
 * Settings singletons under the stale-write guard (TASK-2537): `seo_settings`,
 * `site_contact_settings`, `delivery_settings` — one row each, under a well-known id.
 *
 * DECISION — the row always exists once anyone has looked at it. A singleton used to be
 * created by its first save (an upsert), so before that save the read had no row and no
 * `updatedAt` to hand the form, and "I saw no row" would have needed a nullable token
 * with a create-or-409 path of its own. Instead the read creates the row first (every
 * column has a default, so the new row reads exactly as the old "never configured"
 * defaults did), and the token a form holds is always a real `updatedAt`. The save is
 * then a plain {@link guardedUpdate} — one write path, one shared `@IsExpectedUpdatedAt()`.
 *
 * The create is `INSERT … ON CONFLICT DO NOTHING` (`createMany` + `skipDuplicates`): two
 * first reads racing both succeed and neither moves the version of a row that is already
 * there. A read never bumps `updatedAt` — an upsert with an empty `update` would (Prisma
 * adds `@updatedAt` to it), and every GET would then make every open form stale.
 *
 * A save also ensures the row, inside its transaction, before the guard: on a database
 * whose row is missing (never read, or a client that skipped the read) the new row's
 * version cannot match the client's token, so the save is a 409 "reload" — never a 404,
 * never a silent create from an unread form. The 409 rolls the insert back with it.
 */

/** The subset of a Prisma delegate the helpers need — `tx.seoSettings` and friends fit. */
export interface SingletonDelegate<Row> {
  findUnique(args: { where: { id: string } }): PromiseLike<Row | null>;
  findUniqueOrThrow(args: { where: { id: string } }): PromiseLike<Row>;
  createMany(args: { data: { id: string }[]; skipDuplicates: true }): PromiseLike<unknown>;
}

/** Create the singleton row with its column defaults unless it exists. Idempotent. */
export async function ensureSingleton<Row>(
  delegate: SingletonDelegate<Row>,
  id: string,
): Promise<void> {
  await delegate.createMany({ data: [{ id }], skipDuplicates: true });
}

/**
 * Read the singleton, creating it first when it does not exist yet. One read on the
 * common path; the insert runs at most once per database.
 */
export async function readSingleton<Row>(
  delegate: SingletonDelegate<Row>,
  id: string,
): Promise<Row> {
  const row = await delegate.findUnique({ where: { id } });
  if (row !== null) return row;
  await ensureSingleton(delegate, id);
  return delegate.findUniqueOrThrow({ where: { id } });
}
