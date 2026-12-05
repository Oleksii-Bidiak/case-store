import type { Locator, Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import type { ScenarioTarget } from "../../apps/store-admin/src/shared/lib/scenario";

/**
 * The e2e side of an onboarding scenario (TASK-2527). The STEPS are the
 * admin's own data (`SCENARIOS`, imported by `admin-scenarios.spec.ts`); a
 * scenario here only adds what a browser needs on top of them:
 *
 * - `setup` / `teardown` — its own throwaway rows (Prisma, like the other
 *   admin specs), so scenarios run in parallel without sharing state;
 * - one {@link StepCheck} per step id — how to reach the step's concrete URL
 *   and how to prove the step's «що має статись».
 *
 * The runner checks the rest from the data itself: the URL matches the step's
 * route, and the named control is visible (and enabled, if it is one).
 */
export interface StepContext<State> {
  page: Page;
  /** Mutable: a step records what later steps need (an id it created). */
  state: State;
  /** The step's named control, as the runner found it. */
  target: Locator;
}

export interface StepCheck<State> {
  /**
   * Before the target is looked for: open the concrete screen, or bring it
   * into the state where the control exists.
   */
  arrange?: (ctx: Omit<StepContext<State>, "target">) => Promise<void>;
  /** Press the control and assert the described result. */
  act: (ctx: StepContext<State>) => Promise<void>;
}

export interface ScenarioE2E<State> {
  setup: () => Promise<State>;
  teardown: (state: State) => Promise<void>;
  /** Keyed by step id — the coverage test demands exactly the scenario's steps. */
  steps: Record<string, StepCheck<State>>;
}

/** Roles whose control must also be enabled, not just visible. */
const ACTIONABLE: ReadonlySet<ScenarioTarget["role"]> = new Set([
  "button",
  "link",
  "tab",
  "checkbox",
  "radio",
  "switch",
  "textbox",
  "menuitem",
  "combobox",
]);

export function isActionable(target: ScenarioTarget): boolean {
  return ACTIONABLE.has(target.role);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * `text` anywhere, any whitespace (a price carries a no-break space before ₴)
 * matching any whitespace.
 */
export function textPattern(text: string): RegExp {
  return new RegExp(escapeRegExp(text).replace(/\s+/g, "\\s+"));
}

/** The whole name — {@link textPattern}, anchored. */
export function exactName(text: string): RegExp {
  return new RegExp(`^${textPattern(text).source}$`);
}

/**
 * The field labelled exactly `text`. A required field's `<label>` ends in a
 * decorative « *» (`shared/ui/label.tsx`, aria-hidden, so the control's
 * accessible name stays bare) — but `getByLabel` matches the label's TEXT, star
 * included, so `{ exact: true }` never finds a required field. Use this instead.
 */
export function field(scope: Page | Locator, text: string): Locator {
  return scope.getByLabel(
    new RegExp(`^${textPattern(text).source}(?:\\s*\\*)?$`),
  );
}

/**
 * A step's control. Its accessible name is the label — or, for a control in a
 * row of several, the label followed by the row it acts on
 * («Сторнувати «Повернення готівкою…»»), the way the panel names row actions.
 * A registry tab carries its counter after the label («Юридичні 6»), so a tab
 * may end in a number.
 */
export function targetLocator(page: Page, target: ScenarioTarget): Locator {
  const tail = target.role === "tab" ? "(?:\\s*\\d[\\d\\s]*)?" : "";
  return page.getByRole(target.role, {
    name: new RegExp(
      `^${textPattern(target.label.text).source}(?:\\s+«.*»)?${tail}$`,
    ),
  });
}

/** Open `path` unless the page is already there. */
export async function ensureAt(page: Page, path: string): Promise<void> {
  if (new URL(page.url()).pathname !== path) await page.goto(path);
}

export function withPrisma<T>(
  fn: (prisma: PrismaClient) => Promise<T>,
): Promise<T> {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  return fn(prisma).finally(() => prisma.$disconnect());
}

/**
 * «#10045» — how the panel names an order (TASK-2051). Read from the row: the
 * database assigns the number, so a scenario cannot derive it from the id.
 */
export async function orderNumberOf(orderId: string): Promise<string> {
  const row = await withPrisma((prisma) =>
    prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { number: true },
    }),
  );
  return `#${row.number}`;
}

/**
 * A scenario's checks with their state type erased, for the spec's registry:
 * each entry is typed by its own state, and the runner only passes that state
 * from `setup` back into the same entry's handlers.
 */
export function erased<State>(e2e: ScenarioE2E<State>): ScenarioE2E<unknown> {
  return e2e as unknown as ScenarioE2E<unknown>;
}
