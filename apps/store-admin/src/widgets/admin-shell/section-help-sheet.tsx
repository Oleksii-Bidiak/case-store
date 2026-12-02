"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDownIcon } from "lucide-react";
import { useAuth } from "@/entities/session";
import { LaunchChecklistRestore } from "@/features/launch-checklist";
import {
  Badge,
  Button,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/shared/ui";
import { dict } from "@/shared/config";
import { cn } from "@/shared/lib/utils";
import {
  pinScenario,
  scenariosForPath,
  stepBlock,
  stepsOnPath,
  unpinScenario,
  usePinnedScenario,
  type Scenario,
  type ScenarioStep,
} from "@/shared/lib/scenario";
import { joinPhrases, resolveHelpSection } from "./model/help-content";
import { SCENARIOS } from "./model/scenarios";

interface SectionHelpSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Focus ring of the plain-text controls here and in the pinned panel. */
export const FOCUS_RING =
  "rounded-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

/**
 * «Довідка · <розділ>» (TASK-1034/1035) — what the current section is for and
 * what THIS person may do in it, read from the same permissions the nav and
 * every button use. The rights paragraph is the honest answer to "why is there
 * no refund button for me?": it names what is missing and who can grant it.
 *
 * «Сценарії» (TASK-2526) — the end-to-end jobs of B-14 as steps, those passing
 * through this screen first. The sheet always opens on «Про розділ»: the
 * content unmounts on close, so the tab is never remembered, and nothing
 * expands by itself. «Закріпити» on a scenario (TASK-2570) turns it into the
 * panel under the screen (`ScenarioPanel`) and closes the sheet.
 *
 * The «Повний посібник адміністратора» link from the artboard is NOT rendered:
 * `docs/admin-guide.md` is not served by the app and has no hosted URL in
 * config, and a dead link is worse than none (API/ops tail of TASK-1035).
 */
export function SectionHelpSheet({
  open,
  onOpenChange,
}: SectionHelpSheetProps) {
  const pathname = usePathname();
  const { isAdmin, can } = useAuth();
  const section = resolveHelpSection(pathname);

  const held = section.rights.filter((right) => can(right.permission));
  const missing = section.rights.filter((right) => !can(right.permission));

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {/* No SheetDescription: the sections below are the content, and a
          duplicate sr-only line would be read twice. */}
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-sm"
        aria-describedby={undefined}
      >
        <SheetHeader className="pr-12">
          <SheetTitle className="font-display text-lg">
            {dict.header.sectionHelpTitle(section.title)}
          </SheetTitle>
        </SheetHeader>

        <Tabs defaultValue="about" className="gap-4 px-4 pb-6">
          <TabsList aria-label={dict.header.sectionHelp} className="w-full">
            <TabsTrigger value="about">
              {dict.header.sectionHelpTabAbout}
            </TabsTrigger>
            <TabsTrigger value="scenarios">
              {dict.header.sectionHelpTabScenarios}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="about" className="flex flex-col gap-6">
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                {dict.header.sectionHelpWhat}
              </h3>
              <ul className="flex list-disc flex-col gap-2 pl-5 text-sm text-foreground">
                {section.what.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              {/* TASK-2528: the way back after «Сховати» on the dashboard. It
                  decides itself whether to show (admin, hidden, not done). */}
              {pathname === "/" ? (
                <LaunchChecklistRestore
                  onRestored={() => onOpenChange(false)}
                />
              ) : null}
            </section>

            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-foreground">
                {dict.header.sectionHelpRights}
              </h3>
              {section.rights.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {dict.header.sectionHelpNoRightNeeded}
                </p>
              ) : isAdmin ? (
                <p className="text-sm text-muted-foreground">
                  {dict.header.sectionHelpAllRights}
                </p>
              ) : (
                <>
                  {held.length > 0 && (
                    <p className="text-sm text-muted-foreground">
                      {dict.header.sectionHelpCan(
                        joinPhrases(held.map((right) => right.phrase)),
                      )}
                    </p>
                  )}
                  {missing.length > 0 && (
                    <p className="text-sm text-muted-foreground">
                      {dict.header.sectionHelpCannot(
                        joinPhrases(missing.map((right) => right.phrase)),
                        dict.nav.staff,
                      )}
                    </p>
                  )}
                </>
              )}
            </section>
          </TabsContent>

          <TabsContent value="scenarios" className="flex flex-col gap-6">
            <ScenarioGroups
              pathname={pathname}
              onNavigate={() => onOpenChange(false)}
            />
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}

/** «Для цього екрана» first, then «Усі сценарії»; an empty group is left out. */
function ScenarioGroups({
  pathname,
  onNavigate,
}: {
  pathname: string;
  onNavigate: () => void;
}) {
  const { here, rest } = scenariosForPath(SCENARIOS, pathname);
  return (
    <>
      {here.length > 0 ? (
        <ScenarioGroup
          heading={dict.header.scenariosHere}
          scenarios={here}
          pathname={pathname}
          onNavigate={onNavigate}
        />
      ) : null}
      {rest.length > 0 ? (
        <ScenarioGroup
          heading={dict.header.scenariosAll}
          scenarios={rest}
          pathname={pathname}
          onNavigate={onNavigate}
        />
      ) : null}
    </>
  );
}

function ScenarioGroup({
  heading,
  scenarios,
  pathname,
  onNavigate,
}: {
  heading: string;
  scenarios: readonly Scenario[];
  pathname: string;
  onNavigate: () => void;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="text-sm font-semibold text-foreground">
        {heading}
      </h3>
      <ul className="flex flex-col gap-3">
        {scenarios.map((scenario) => (
          <ScenarioItem
            key={scenario.id}
            scenario={scenario}
            pathname={pathname}
            onNavigate={onNavigate}
          />
        ))}
      </ul>
    </section>
  );
}

/** One scenario: a disclosure, collapsed by default, with its steps inside. */
function ScenarioItem({
  scenario,
  pathname,
  onNavigate,
}: {
  scenario: Scenario;
  pathname: string;
  onNavigate: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const stepsId = useId();
  const titleId = useId();
  const hereSteps = stepsOnPath(scenario, pathname);
  const here = new Set(hereSteps);
  const pinned = usePinnedScenario(SCENARIOS)?.scenario.id === scenario.id;

  // Pressing the pinned one unpins it and leaves the sheet open. Pinning
  // starts on the first step done on this screen (else the first step) and
  // closes the sheet, so the panel is what the person sees next.
  const togglePin = () => {
    if (pinned) {
      unpinScenario();
      return;
    }
    pinScenario(scenario.id, hereSteps[0] ?? 0);
    onNavigate();
  };

  return (
    <li className="flex flex-col gap-1 rounded-md border border-border p-3">
      <h4 id={titleId} className="text-sm font-semibold text-foreground">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={stepsId}
          onClick={() => setExpanded((value) => !value)}
          className={cn(
            "flex w-full items-start justify-between gap-2 text-left",
            FOCUS_RING,
          )}
        >
          {scenario.title}
          <ChevronDownIcon
            aria-hidden="true"
            className={cn(
              "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
              expanded && "rotate-180",
            )}
          />
        </button>
      </h4>
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs text-muted-foreground">{scenario.summary}</p>
        <Button
          type="button"
          size="sm"
          variant={pinned ? "secondary" : "outline"}
          aria-pressed={pinned}
          aria-describedby={titleId}
          onClick={togglePin}
        >
          {dict.header.scenarioPin}
        </Button>
      </div>
      <ol id={stepsId} hidden={!expanded} className="mt-2 flex flex-col gap-3">
        {scenario.steps.map((step, index) => (
          <ScenarioStepItem
            key={step.id}
            step={step}
            index={index}
            total={scenario.steps.length}
            isHere={here.has(index)}
            onNavigate={onNavigate}
          />
        ))}
      </ol>
    </li>
  );
}

function ScenarioStepItem({
  step,
  index,
  total,
  isHere,
  onNavigate,
}: {
  step: ScenarioStep;
  index: number;
  total: number;
  isHere: boolean;
  onNavigate: () => void;
}) {
  const { can, isOwner } = useAuth();
  const labelId = useId();
  const { right: missingRight, ownerOnly: lacksOwner } = stepBlock(
    step,
    can,
    isOwner,
  );

  return (
    <li
      aria-current={isHere ? "step" : undefined}
      className={cn(
        "flex flex-col gap-1.5 border-l-2 pl-3 text-sm",
        isHere ? "border-primary" : "border-border",
      )}
    >
      <p className="flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
        <span id={labelId}>{dict.header.scenarioStep(index + 1, total)}</span>
        {isHere ? <Badge>{dict.header.scenarioYouAreHere}</Badge> : null}
        {step.surface ? (
          <Badge variant="secondary">{dict.header.scenarioOutsidePanel}</Badge>
        ) : null}
      </p>
      <p className="text-foreground">{step.do}</p>
      <p className="text-muted-foreground">
        <span className="font-medium text-foreground">
          {dict.header.scenarioExpect}
        </span>{" "}
        {step.expect}
      </p>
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
      {/* Without the right the step promises nothing — no way into the screen. */}
      {step.surface || missingRight || lacksOwner ? null : (
        <Link
          href={step.entry}
          aria-describedby={labelId}
          onClick={onNavigate}
          className={cn(
            "w-fit text-sm text-primary underline-offset-4 hover:underline",
            FOCUS_RING,
          )}
        >
          {dict.header.scenarioOpenScreen}
        </Link>
      )}
    </li>
  );
}
