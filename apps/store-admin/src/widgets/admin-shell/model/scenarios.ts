import { PROMO_SCENARIO } from "@/features/discount-form/scenario";
import { PHONE_SCENARIO } from "@/features/order-create/scenario";
import { ORDERS_SCENARIO } from "@/features/order-status-update/scenario";
import { CATALOG_SCENARIO } from "@/features/product-form/scenario";
import { RETURNS_SCENARIO } from "@/features/return-decide/scenario";
import { LAUNCH_SCENARIO } from "@/features/site-contact-form/scenario";
import { STAFF_SCENARIO } from "@/features/staff-create/scenario";
import type { Scenario } from "@/shared/lib/scenario";

/**
 * Every onboarding scenario the «Сценарії» tab of «Довідка розділу» shows
 * (TASK-2526), in the order of B-14: launch, catalogue, orders, phone order,
 * returns, promo, staff. Each lives as `scenario.ts` at the root of the
 * feature slice that owns its main action — a second entry of the slice, so
 * the shell never loads that feature's UI.
 *
 * `e2e/admin-scenarios.spec.ts` imports THIS list and walks every step, and
 * `scenarios.test.ts` checks routes, names and rights — adding a scenario is
 * its data file, a line here and its e2e handlers.
 */
export const SCENARIOS: readonly Scenario[] = [
  LAUNCH_SCENARIO,
  CATALOG_SCENARIO,
  ORDERS_SCENARIO,
  PHONE_SCENARIO,
  RETURNS_SCENARIO,
  PROMO_SCENARIO,
  STAFF_SCENARIO,
];
