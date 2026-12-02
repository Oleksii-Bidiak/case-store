"use client";

import { useId, type ReactNode } from "react";
import Link from "next/link";
import type { LaunchChecklistDto } from "@/entities/dashboard";
import { CATALOG_SCENARIO } from "@/features/product-form/scenario";
import { LAUNCH_SCENARIO } from "@/features/site-contact-form/scenario";
import { STAFF_SCENARIO } from "@/features/staff-create/scenario";
import {
  LAUNCH_STEPS,
  launchDoneCount,
  scenarioStepIndex,
  useSetLaunchChecklistHidden,
  type LaunchStep,
} from "@/features/launch-checklist";
import { Button, ErrorState } from "@/shared/ui";
import { Callout } from "@/shared/ui/callout";
import { Stepper } from "@/shared/ui/stepper";
import { dict } from "@/shared/config";
import { pinScenario } from "@/shared/lib/scenario";

/**
 * The scenarios the steps link into. Imported from their own `scenario.ts`
 * entries (a widget may import features; it does not reach into the admin
 * shell's registry), so the dashboard loads none of those features' UI.
 */
const LINKED_SCENARIOS = [LAUNCH_SCENARIO, CATALOG_SCENARIO, STAFF_SCENARIO];

const d = dict.dashboard;

/** The card chrome and its header row, shared by the loaded and failed states. */
function LaunchCard({
  aside,
  children,
}: {
  aside?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-lg border border-border bg-card p-6 shadow-card"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3
          id={headingId}
          className="text-sm font-medium text-muted-foreground"
        >
          {d.launchTitle}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** «Відкрити екран» and «Показати в сценарії», each named with its step. */
function StepActions({ step }: { step: LaunchStep }) {
  const index = scenarioStepIndex(LINKED_SCENARIOS, step.scenario);
  // The name reads «Відкрити екран «Пробне замовлення»» — sixteen actions,
  // each distinguishable in a screen reader's list of links and buttons.
  const label = <span className="sr-only">{` «${step.label.text}»`}</span>;
  return (
    <>
      <Button asChild variant="link" size="xs" className="h-auto px-0">
        <Link href={step.entry}>
          {d.launchOpenScreen}
          {label}
        </Link>
      </Button>
      {/* Pinning only shows the panel under the screen — nothing navigates. */}
      {index >= 0 ? (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="h-auto px-0"
          onClick={() => pinScenario(step.scenario.scenarioId, index)}
        >
          {d.launchShowInScenario}
          {label}
        </Button>
      ) : null}
    </>
  );
}

interface DashboardLaunchChecklistProps {
  /** The checklist as the server counts it — the dashboard fetches it. */
  checklist: LaunchChecklistDto;
  /**
   * Called once «Сховати» succeeded. The button leaves the page with the card,
   * so the dashboard moves keyboard focus somewhere that stays.
   */
  onHidden?: () => void;
}

/**
 * «Запуск магазину» (TASK-2528) — the eight steps from an empty shop to the
 * first sale, each marked done by the SERVER from the shop's own data, never
 * ticked by hand. The dashboard renders it for the owner and admins only, and
 * not at all once it is hidden or every step is done.
 *
 * Not a tutorial that cannot be turned off (owner's requirement, plan 178):
 * nothing opens by itself, «Сховати» removes the list for the whole shop, and
 * «Довідка розділу» of the dashboard brings it back.
 */
export function DashboardLaunchChecklist({
  checklist,
  onHidden,
}: DashboardLaunchChecklistProps) {
  const { setHidden, isPending } = useSetLaunchChecklistHidden();
  const { steps } = checklist;

  return (
    <LaunchCard
      aside={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isPending}
          onClick={() =>
            setHidden(
              true,
              { success: d.launchHidden, error: d.launchHideError },
              onHidden,
            )
          }
        >
          {d.launchHide}
        </Button>
      }
    >
      <p className="mb-3 text-sm text-foreground">
        {d.launchProgress(launchDoneCount(steps), LAUNCH_STEPS.length)}
      </p>
      <Stepper
        aria-label={d.launchStepsAria}
        announceTodo
        className="md:grid-cols-2"
        steps={LAUNCH_STEPS.map((step) => ({
          id: step.key,
          title: step.label.text,
          state: steps[step.key] ? "done" : "todo",
          actions: <StepActions step={step} />,
        }))}
      />
      <Callout variant="muted" className="mt-4">
        {d.launchPaymentNote}
      </Callout>
    </LaunchCard>
  );
}

/** The list failed to load — said in its own card, with «Повторити». */
export function DashboardLaunchChecklistError({
  onRetry,
  isRetrying,
}: {
  onRetry: () => void;
  isRetrying: boolean;
}) {
  return (
    <LaunchCard>
      <ErrorState
        message={d.launchLoadError}
        onRetry={onRetry}
        isRetrying={isRetrying}
      />
    </LaunchCard>
  );
}
