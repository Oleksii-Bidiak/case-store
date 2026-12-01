import type { ScenarioRight, ScenarioStep } from "./types";

/**
 * Why the viewer cannot do a step, if they cannot (TASK-2526).
 *
 * `right` — the first of the step's rights the viewer lacks; `ownerOnly` —
 * the step is the owner's and the viewer is not. Both the help sheet and the
 * pinned panel use it to say so in words and to offer no way into the screen:
 * help without the right promises nothing.
 */
export function stepBlock(
  step: ScenarioStep,
  can: (permission: string) => boolean,
  isOwner: boolean,
): { right: ScenarioRight | null; ownerOnly: boolean } {
  const right =
    step.rights?.find((candidate) => !can(candidate.permission)) ?? null;
  const ownerOnly = step.ownerOnly === true && !isOwner;
  return { right, ownerOnly };
}

/** True when nothing stops the viewer from doing the step. */
export function canDoStep(
  step: ScenarioStep,
  can: (permission: string) => boolean,
  isOwner: boolean,
): boolean {
  const block = stepBlock(step, can, isOwner);
  return block.right === null && !block.ownerOnly;
}
