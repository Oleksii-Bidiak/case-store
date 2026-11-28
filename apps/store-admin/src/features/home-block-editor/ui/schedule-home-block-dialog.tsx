"use client";

/**
 * «Запланувати показ…» from a block's row menu (plan 186, TASK-662, ДН-4.4/4.7) —
 * every block, singletons included, can be hidden until a moment and then show up
 * by itself on its own place: `PUT /admin/home-blocks/:id` with
 * `{ status: SCHEDULED, scheduledAt }`. The publish cron flips it, the same one the
 * banners use.
 *
 * The field is seeded once per opening (forms.md Rule 1a) — from the block's own
 * `scheduledAt` when it already is scheduled.
 *
 * TASK-1906 / TASK-2537: the save carries the `updatedAt` of the version the
 * field was seeded from; a colleague's save in between (the tabs edited, the
 * block hidden) is a 409 and the panel above the buttons. A successful save
 * writes the answer into the list. TASK-2538: closing with a changed date
 * asks first.
 */

import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  fetchFreshHomeBlock,
  getAdminHomeBlockControllerFindAllQueryKey,
  homeBlockLabel,
  putHomeBlockInList,
  useAdminHomeBlockControllerUpdate,
  type HomeBlockEntity,
} from "@/entities/home-block";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldError,
  Input,
  Label,
  StaleWritePanel,
} from "@/shared/ui";
import { toast } from "@/shared/ui/toast";
import {
  formatDateTime,
  fromKyivDateTimeLocal,
  toKyivDateTimeLocal,
} from "@/shared/lib";
import { cn } from "@/shared/lib/utils";
import { dict } from "@/shared/config";
import { homeBlockSaveErrors, scheduleError } from "../model/home-block-form";
import { refusalMessage } from "@/shared/lib/refusal-message";
import { useDirtyDialogGuard } from "@/shared/lib/unsaved-changes";
import { useStaleWriteGuard } from "@/shared/lib/use-stale-write-guard";

const t = dict.homeBlockDialog;

/** The field's value for a block: its own moment when already scheduled. */
const seedValue = (block: HomeBlockEntity | null) =>
  block?.status === "SCHEDULED" && block.scheduledAt
    ? toKyivDateTimeLocal(block.scheduledAt)
    : "";

export interface ScheduleHomeBlockDialogProps {
  /** The block to schedule; `null` closes the dialog. */
  block: HomeBlockEntity | null;
  onOpenChange: (open: boolean) => void;
}

export function ScheduleHomeBlockDialog({
  block,
  onOpenChange,
}: ScheduleHomeBlockDialogProps) {
  const queryClient = useQueryClient();
  const update = useAdminHomeBlockControllerUpdate();

  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  // What the field started from, and that version's token (TASK-2537).
  const [baseValue, setBaseValue] = useState("");
  const [baseVersion, setBaseVersion] = useState("");

  const blockId = block?.id ?? null;
  const [seededFor, setSeededFor] = useState<string | null>(null);
  if (blockId !== seededFor) {
    setSeededFor(blockId);
    const seeded = seedValue(block);
    setValue(seeded);
    setBaseValue(seeded);
    setBaseVersion(block?.updatedAt ?? "");
    setError(null);
  }

  const isDirty = block !== null && value !== baseValue;
  const guardedOpenChange = useDirtyDialogGuard(isDirty, onOpenChange);

  const stale = useStaleWriteGuard<string>({
    isDirty,
    current: baseVersion,
    fetchFresh: async () => {
      if (!blockId) throw new Error("No block to schedule");
      const fresh = await fetchFreshHomeBlock(queryClient, blockId);
      setBaseVersion(fresh.updatedAt);
      return { version: fresh.updatedAt, values: seedValue(fresh) };
    },
    resetTo: (fresh) => {
      setValue(fresh.values ?? "");
      setBaseValue(fresh.values ?? "");
      setError(null);
    },
  });

  const inputId = useId();
  const hintId = useId();
  const errorId = useId();

  const name = block ? homeBlockLabel(block) : "";

  const handleSubmit = async () => {
    if (!block) return;
    const found = scheduleError(value);
    setError(found);
    if (found) return;
    const at = fromKyivDateTimeLocal(value);
    if (!at) return;
    try {
      const response = await update.mutateAsync({
        id: block.id,
        data: {
          status: "SCHEDULED",
          scheduledAt: at.toISOString(),
          expectedUpdatedAt: stale.token,
        },
      });
      putHomeBlockInList(queryClient, response.data);
      setBaseValue(value);
      setBaseVersion(response.data.updatedAt);
      stale.rebaseAfterSave(undefined);
    } catch (failure) {
      // A colleague saved first: the panel above the buttons.
      if (stale.onSaveError(failure)) return;
      // TASK-1984 Rule 6b: a refused date lands under the field; anything else
      // is a toast in the server's words.
      const { fields, placed } = homeBlockSaveErrors(failure);
      if (fields.scheduledAt) setError(fields.scheduledAt);
      if (!placed || !fields.scheduledAt) {
        toast.error(refusalMessage(failure) ?? t.toastFailed);
      }
      return;
    }
    void queryClient.invalidateQueries({
      queryKey: getAdminHomeBlockControllerFindAllQueryKey(),
    });
    toast.success(t.toastScheduled(name, formatDateTime(at)));
    onOpenChange(false);
  };

  return (
    <Dialog open={block !== null} onOpenChange={guardedOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t.scheduleTitle(name)}</DialogTitle>
          <DialogDescription>{t.scheduleDescription}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSubmit();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={inputId}>
              {t.scheduledAtLabel}
              <span aria-hidden="true"> *</span>
            </Label>
            <Input
              id={inputId}
              type="datetime-local"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              required
              aria-invalid={error ? true : undefined}
              aria-describedby={cn(hintId, error && errorId)}
            />
            <p id={hintId} className="text-xs text-muted-foreground">
              {t.scheduledAtHint}
            </p>
            <FieldError id={errorId}>{error}</FieldError>
          </div>
          {stale.panel ? <StaleWritePanel {...stale.panel} /> : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => guardedOpenChange(false)}
            >
              {t.cancel}
            </Button>
            <Button type="submit" disabled={update.isPending || stale.conflict}>
              {t.scheduleSubmit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
