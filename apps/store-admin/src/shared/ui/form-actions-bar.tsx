"use client";

import * as React from "react";

import { cn } from "@/shared/lib/utils";
import { useUnsavedChangesGuard } from "@/shared/lib/unsaved-changes";
import { dict } from "@/shared/config";
import { Button } from "./button";
import {
  StaleWritePanel,
  type StaleWritePanelProps,
} from "./stale-write-panel";

/**
 * FormActionsBar — sticky submit-row wrapper for long admin forms (TASK-258).
 *
 * Below `md` it sticks to the bottom of the nearest scrolling ancestor —
 * admin-shell's `<main className="overflow-y-auto p-4 lg:p-6">` (TASK-257) —
 * with a translucent/blurred background so content scrolling underneath does
 * not visually collide with the buttons. `-mx-4 px-4` cancels `<main>`'s `p-4`
 * mobile padding so the bar bleeds edge-to-edge across the whole sticky range
 * (`<main>` is `p-4` at every width below `lg`, and the bar is only sticky
 * below `md`). At `md`+ it is a plain static block — the desktop form-submit
 * row renders exactly as before.
 *
 * NOTE: the sticky behavior relies on `<main>` staying the nearest scrolling
 * ancestor between the form and the viewport; if a future refactor changes
 * that container's overflow behavior, the bar silently stops sticking.
 *
 * ── `variant="sticky"` (wave 198, Product Ф1 / Category КТ5) ────────────────
 * One «Зберегти» for a whole sectioned form, pinned to the bottom at EVERY
 * width, saying which sections have unsaved changes. It is `sticky` inside
 * `<main>`, not `fixed` to the viewport: `<main>` already starts where the
 * sidebar ends, so the bar inherits the 256 px offset on desktop and 0 on a
 * phone without hard-coding the shell's width here. The negative side margins
 * bleed it over `<main>`'s padding (`p-4` / `lg:p-6`), the same trick as
 * above. Place it as the LAST child of the form so its sticky range is the
 * whole form.
 *
 * The bottom needs the same bleed (TASK-1993): a sticky edge is inset by the
 * scroll container's padding, so `bottom-0` stuck 16/24 px above `<main>`'s
 * edge. `-bottom-4 lg:-bottom-6` cancels that inset while scrolling, and
 * `-mb-4 lg:-mb-6` lets the bar cover `<main>`'s bottom padding at the end of
 * the scroll instead of leaving a strip below it. Both track `p-4 lg:p-6`.
 * The `-mb` shrinks the form box, so a block placed after the form needs that
 * space back (`pt-4 lg:pt-6`, see seo-settings-view), and a form inside a
 * padded card caps the bleed at the card's padding via `className`
 * (search-synonyms-form: `lg:-mb-4`).
 */
interface StickyBarProps {
  variant: "sticky";
  /** Section titles with unsaved edits; listed in «Незбережені зміни: …». */
  dirtySections?: readonly string[];
  /** Replaces the generated line. */
  summary?: React.ReactNode;
  /** «Скасувати зміни». Shown only while there is something to discard. */
  onDiscard?: () => void;
  /** The primary button's text — rendered as `type="submit"`. */
  saveLabel?: string;
  /** Submits a form the bar is not inside (`<button form=…>`). */
  formId?: string;
  isSaving?: boolean;
  saveDisabled?: boolean;
  /**
   * Opt-in (TASK-2538): while `dirtySections` is non-empty, guard the page —
   * an in-app link or closing the tab asks «Вийти без збереження?» first
   * (`useUnsavedChangesGuard`). Off by default so existing forms are
   * unchanged until they are wired.
   */
  guardUnsaved?: boolean;
  /**
   * A save refused as stale (TASK-2537): pass `useStaleWriteGuard().panel`.
   * Non-null renders `StaleWritePanel` at the top of the bar and disables
   * the save button until the operator answers.
   */
  conflict?: StaleWritePanelProps | null;
}

type FormActionsBarProps = React.ComponentProps<"div"> &
  ({ variant?: "default" } | StickyBarProps);

export function FormActionsBar(props: FormActionsBarProps) {
  if (props.variant === "sticky") return <StickyFormActionsBar {...props} />;
  const { className, variant: _variant, ...rest } = props;
  void _variant;
  return (
    <div
      data-slot="form-actions-bar"
      className={cn(
        "max-md:sticky max-md:bottom-0 max-md:z-10 max-md:-mx-4 max-md:border-t max-md:border-border max-md:bg-background/95 max-md:px-4 max-md:py-3 max-md:backdrop-blur supports-[backdrop-filter]:max-md:bg-background/80",
        className,
      )}
      {...rest}
    />
  );
}

function StickyFormActionsBar({
  variant: _variant,
  dirtySections = [],
  summary,
  onDiscard,
  saveLabel,
  formId,
  isSaving = false,
  saveDisabled = false,
  guardUnsaved = false,
  conflict = null,
  className,
  children,
  ...rest
}: React.ComponentProps<"div"> & StickyBarProps) {
  void _variant;
  const dirty = dirtySections.length > 0;
  useUnsavedChangesGuard(guardUnsaved && dirty);
  const line =
    summary ??
    (dirty ? dict.canon.unsavedChanges(dirtySections.join(", ")) : null);
  return (
    <div
      data-slot="form-actions-bar"
      data-variant="sticky"
      className={cn(
        "sticky -bottom-4 z-20 -mx-4 -mb-4 flex flex-wrap items-center gap-3 border-t bg-background px-4 py-2.5 shadow-bar lg:-bottom-6 lg:-mx-6 lg:-mb-6 lg:px-6 lg:py-3",
        className,
      )}
      {...rest}
    >
      {conflict ? (
        <StaleWritePanel {...conflict} className="basis-full" />
      ) : null}
      {line ? (
        <p className="flex min-w-0 items-center gap-2 text-sm text-foreground">
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full bg-primary"
          />
          <span className="min-w-0">{line}</span>
        </p>
      ) : null}
      <div className="ml-auto flex items-center gap-2">
        {children}
        {onDiscard && (dirty || summary) ? (
          <Button
            type="button"
            variant="outline"
            disabled={isSaving}
            onClick={onDiscard}
          >
            {dict.canon.discardChanges}
          </Button>
        ) : null}
        {saveLabel ? (
          <Button
            type="submit"
            form={formId}
            disabled={isSaving || saveDisabled || conflict !== null}
          >
            {saveLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
