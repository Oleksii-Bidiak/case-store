import {
  UNFILLED_PLACEHOLDER,
  UNFILLED_PLACEHOLDER_PG_PATTERN,
  hasUnfilledPlaceholder,
} from './unfilled-placeholders';

/**
 * The API's copy of the storefront's placeholder rule (TASK-2528). The cases are the
 * storefront's own (`store-client/.../unfilled-placeholders.test.ts`), so the launch
 * checklist calls a legal page unfinished exactly when the storefront would hide a line
 * of it. Postgres agreeing with these cases is proven in `dashboard.repository.int-spec.ts`.
 */
describe('hasUnfilledPlaceholder (TASK-2528)', () => {
  it.each([
    ['Курʼєр — [вартість]', true],
    ['<strong>[N]</strong> років', true],
    ['Email: [email]', true],
    ['Код: [ЄДРПОУ або ІПН]', true],
    ['Див. примітку [1]', false],
    ['Без дужок', false],
    ['<a href="[x">link</a>]', false],
  ])('%s → %s', (text, expected) => {
    expect(hasUnfilledPlaceholder(text)).toBe(expected);
  });

  it('is the storefront pattern, character for character', () => {
    expect(UNFILLED_PLACEHOLDER.source).toBe('\\[[^[\\]<>]*[A-Za-zЀ-ӿ][^[\\]<>]*\\]');
  });

  it('carries a Postgres spelling of the same rule for the SQL count', () => {
    expect(UNFILLED_PLACEHOLDER_PG_PATTERN).toBe('\\[[^][<>]*[A-Za-zЀ-ӿ][^][<>]*\\]');
  });
});
