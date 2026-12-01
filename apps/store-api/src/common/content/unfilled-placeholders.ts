/**
 * Unfilled owner placeholders (TASK-2528) — the API's copy of the storefront rule in
 * `store-client/src/widgets/info-support/model/unfilled-placeholders.ts` (TASK-873).
 *
 * The seed writes every company fact the code cannot know as an explicit
 * `[bracketed placeholder]` for the owner to fill in. The storefront hides a line that
 * still holds one; the launch checklist counts a legal page that still holds one as
 * unfinished. Both must answer the same question the same way, so the cases in the spec
 * are the storefront's own.
 *
 * `[…]` with at least one Latin or Cyrillic letter inside and no `[ ] < >` in it:
 * `[вартість]`, `[N]`, `[email]` are placeholders; `[1]` (a footnote) and a bracket
 * spanning markup are not.
 */
export const UNFILLED_PLACEHOLDER = /\[[^[\]<>]*[A-Za-zЀ-ӿ][^[\]<>]*\]/;

/**
 * The same rule as a Postgres ARE, for a `count(*)` with `~` (bind it as a parameter).
 * Spelled differently only where the dialects differ: inside a POSIX bracket
 * expression a `]` right after `^` is literal and `[` needs no escape. The integration
 * spec proves Postgres and {@link UNFILLED_PLACEHOLDER} agree on every case.
 */
export const UNFILLED_PLACEHOLDER_PG_PATTERN = '\\[[^][<>]*[A-Za-zЀ-ӿ][^][<>]*\\]';

/** True when the text still holds an unfilled `[placeholder]`. */
export function hasUnfilledPlaceholder(text: string): boolean {
  return UNFILLED_PLACEHOLDER.test(text);
}
