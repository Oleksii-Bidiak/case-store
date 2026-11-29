"use client";

import { Loader2Icon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useId, useRef } from "react";

import { dict } from "@/shared/config/dictionary";
import { cn } from "@/shared/lib/utils";
import { Button } from "./button";

export interface StaleWritePanelProps {
  /** Which answer is waiting for the fresh version, if any. */
  busy?: "reload" | "keepMine" | null;
  /** The fresh version could not be fetched; either button retries. */
  fetchFailed?: boolean;
  /** «Перечитати» — drop the draft, show the saved version. */
  onReload: () => void;
  /** «Залишити мої зміни» — keep the draft; the next save overwrites. */
  onKeepMine: () => void;
  className?: string;
}

/**
 * A save refused as stale (409 `STALE_WRITE`, TASK-2537): someone else saved
 * the record while the operator was editing. Dumb — the state lives in
 * `useStaleWriteGuard`, which hands these props over as its `panel`.
 *
 * `role="alert"` because it is the answer to the operator's «Зберегти» click
 * and replaces the error toast; it also takes focus when it appears, since
 * the guard disables «Зберегти» and focus would otherwise drop to the body
 * (the same reason as `StaleDraftPanel`, review R3).
 */
export function StaleWritePanel({
  busy = null,
  fetchFailed = false,
  onReload,
  onKeepMine,
  className,
}: StaleWritePanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  const hintId = useId();
  useEffect(() => {
    ref.current?.focus();
  }, []);

  const d = dict.canon;
  const isBusy = busy !== null;
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="alert"
      aria-busy={isBusy || undefined}
      data-slot="stale-write-panel"
      className={cn(
        "flex flex-col gap-3 rounded-md border border-warning/35 bg-warning/8 p-3 text-sm text-foreground outline-none",
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <TriangleAlertIcon
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-warning"
        />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-medium">{d.staleWriteTitle}</p>
          <p className="text-muted-foreground">{d.staleWriteBody}</p>
        </div>
      </div>

      {fetchFailed ? (
        <p className="text-destructive">{d.staleWriteFetchFailed}</p>
      ) : null}

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="max-md:min-h-11"
            disabled={isBusy}
            aria-describedby={hintId}
            onClick={onReload}
          >
            {busy === "reload" ? (
              <Loader2Icon
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            ) : null}
            {d.staleWriteReload}
          </Button>
          <Button
            type="button"
            className="max-md:min-h-11"
            disabled={isBusy}
            onClick={onKeepMine}
          >
            {busy === "keepMine" ? (
              <Loader2Icon
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            ) : null}
            {d.staleWriteKeepMine}
          </Button>
        </div>
        <p id={hintId} className="text-xs text-muted-foreground">
          {d.staleWriteReloadHint}
        </p>
      </div>
    </div>
  );
}
