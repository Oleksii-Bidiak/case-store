"use client";

import { useId, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ChevronDownIcon, X } from "lucide-react";
import { useAuth } from "@/entities/session";
import { Badge, Button } from "@/shared/ui";
import { dict } from "@/shared/config";
import { cn } from "@/shared/lib/utils";
import { useGuardedNavigate } from "@/shared/lib/unsaved-changes";
import {
  canDoStep,
  matchRoute,
  setPinnedStep,
  stepBlock,
  unpinScenario,
  usePinnedScenario,
  type ScenarioStep,
} from "@/shared/lib/scenario";
import { SCENARIOS } from "./model/scenarios";
import { FOCUS_RING } from "./section-help-sheet";

/**
 * «Вести мене» (TASK-2570, B-14) — the scenario pinned from «Довідка →
 * Сценарії», shown as a bar under the screen while the person works.
 *
 * A plain row of the shell column AFTER `<main>`, not a fixed overlay: `<main>`
 * shrinks by its height, so the panel cannot cover a screen action, and a
 * sticky `FormActionsBar` sticks to the bottom of `<main>` above it. The shell
 * does not remount on navigation, so focus stays on «Далі» across screens.
 *
 * The step is the stored index — only «Далі» moves it, an address never does
 * (several steps share the order card). «Ви тут» says the address is the
 * step's screen; otherwise «Відкрити екран» links to it. Nothing opens by
 * itself: «×» unpins, and only «Довідка → Сценарії» → «Закріпити» brings the
 * panel back. Escape does not close it — dialogs above own that key.
 */
export function ScenarioPanel() {
  const pinned = usePinnedScenario(SCENARIOS);
  if (!pinned) return null;
  // Keyed by scenario: pinning another one starts collapsed again.
  return (
    <PinnedScenarioPanel
      key={pinned.scenario.id}
      title={pinned.scenario.title}
      steps={pinned.scenario.steps}
      index={pinned.step}
    />
  );
}

function PinnedScenarioPanel({
  title,
  steps,
  index,
}: {
  title: string;
  steps: readonly ScenarioStep[];
  index: number;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const navigate = useGuardedNavigate();
  const { can, isOwner } = useAuth();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);

  const step = steps[index];
  const total = steps.length;
  const isLast = index === total - 1;
  const isHere = !step.surface && matchRoute(step.route, pathname);
  const { right: missingRight, ownerOnly: lacksOwner } = stepBlock(
    step,
    can,
    isOwner,
  );
  // Without the right the step promises nothing — no way into the screen.
  const showLink =
    !step.surface &&
    !isHere &&
    pathname !== step.entry &&
    !missingRight &&
    !lacksOwner;

  const goNext = () => {
    const nextIndex = index + 1;
    const next = steps[nextIndex];
    if (!next) return;
    const advance = () => {
      setPinnedStep(nextIndex);
      // «Далі» disappears on the last step — hand focus to «×» first.
      if (nextIndex === total - 1) closeRef.current?.focus();
    };
    // A step the viewer cannot do is read in place: «Далі» does not open a
    // screen whose action they are not given.
    if (
      next.surface ||
      matchRoute(next.route, pathname) ||
      !canDoStep(next, can, isOwner)
    ) {
      advance();
      return;
    }
    // A function target: a dirty form's «Залишитись» must not move the step.
    navigate(() => {
      advance();
      router.push(next.entry);
    });
  };

  const badge = isHere ? (
    <Badge>{dict.header.scenarioYouAreHere}</Badge>
  ) : step.surface ? (
    <Badge variant="secondary">{dict.header.scenarioOutsidePanel}</Badge>
  ) : null;

  return (
    <aside
      aria-label={dict.header.scenarioPanelLabel(title)}
      className="shrink-0 border-t bg-background px-4 py-2.5 shadow-bar lg:px-6"
    >
      <div className="flex items-start gap-3">
        <div
          aria-live="polite"
          aria-current={isHere ? "step" : undefined}
          className="flex min-w-0 flex-1 flex-col gap-1"
        >
          <p className="flex min-h-9 min-w-0 items-center gap-2 text-sm md:flex-wrap">
            <span className="min-w-0 truncate font-semibold text-foreground md:whitespace-normal">
              {title}
            </span>
            <span className="shrink-0 text-muted-foreground max-md:hidden">
              {dict.header.scenarioStep(index + 1, total)}
            </span>
            <span className="shrink-0 text-muted-foreground md:hidden">
              {dict.header.scenarioStepShort(index + 1, total)}
            </span>
            {badge ? <span className="max-md:hidden">{badge}</span> : null}
          </p>
          <div
            id={detailsId}
            data-expanded={expanded}
            className={cn(
              "flex flex-col gap-1 text-sm",
              !expanded && "max-md:hidden",
            )}
          >
            {badge ? <span className="md:hidden">{badge}</span> : null}
            <p className="text-foreground">{step.do}</p>
            {missingRight ? (
              <p className="text-xs text-muted-foreground">
                {dict.header.scenarioNeedsRight(missingRight.phrase)}
              </p>
            ) : null}
            {lacksOwner ? (
              <p className="text-xs text-muted-foreground">
                {dict.header.scenarioOwnerOnly}
              </p>
            ) : null}
            {showLink ? (
              <Link
                href={step.entry}
                className={cn(
                  "w-fit text-sm text-primary underline-offset-4 hover:underline",
                  FOCUS_RING,
                )}
              >
                {dict.header.scenarioOpenScreen}
              </Link>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-label={
              expanded
                ? dict.header.scenarioPanelCollapse
                : dict.header.scenarioPanelExpand
            }
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronDownIcon
              aria-hidden="true"
              className={cn(
                "transition-transform motion-reduce:transition-none",
                expanded && "rotate-180",
              )}
            />
          </Button>
          {isLast ? null : (
            <Button type="button" onClick={goNext}>
              {dict.header.scenarioNext}
            </Button>
          )}
          <Button
            ref={closeRef}
            type="button"
            variant="ghost"
            size="icon"
            aria-label={dict.header.scenarioUnpin}
            onClick={unpinScenario}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      </div>
    </aside>
  );
}
