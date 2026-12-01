import type { Scenario } from "./types";

function segments(path: string): string[] {
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  return bare.split("/").filter((segment) => segment.length > 0);
}

/** `[id]` — one dynamic segment of an app-dir pattern. */
const DYNAMIC = /^\[[^\]/]+\]$/;

/**
 * Does `pathname` open the screen of the app-dir `pattern`? Segment by segment:
 * `[x]` takes any one non-empty segment, the rest must be equal. A trailing
 * slash, a query and a hash are ignored. `"/"` matches only `"/"`.
 */
export function matchRoute(pattern: string, pathname: string): boolean {
  const want = segments(pattern);
  const have = segments(pathname);
  if (want.length !== have.length) return false;
  return want.every((segment, index) =>
    DYNAMIC.test(segment) ? true : segment === have[index],
  );
}

/**
 * Indexes of the steps of `scenario` done on the screen at `pathname` — the
 * «Ви тут» marks. A step outside the panel (`surface`) is never here.
 */
export function stepsOnPath(scenario: Scenario, pathname: string): number[] {
  const indexes: number[] = [];
  scenario.steps.forEach((step, index) => {
    if (!step.surface && matchRoute(step.route, pathname)) indexes.push(index);
  });
  return indexes;
}

/**
 * The registry split for one screen: the scenarios with at least one step
 * here, then all the others — each half in registry order.
 */
export function scenariosForPath(
  all: readonly Scenario[],
  pathname: string,
): { here: Scenario[]; rest: Scenario[] } {
  const here: Scenario[] = [];
  const rest: Scenario[] = [];
  for (const scenario of all) {
    (stepsOnPath(scenario, pathname).length > 0 ? here : rest).push(scenario);
  }
  return { here, rest };
}
