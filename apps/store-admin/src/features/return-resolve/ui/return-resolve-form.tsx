"use client";

import { useId, useState, type ReactNode } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "@/shared/ui/toast";
import {
  RETURN_ERROR_CODE,
  ReturnDecision,
  ReturnEntityStatus,
  fetchFreshReturn,
  getAdminReturnControllerFindAllQueryKey,
  getAdminReturnControllerFindByIdQueryKey,
  nextResolveStep,
  returnDecisionLabel,
  returnRefusalOf,
  useAdminReturnControllerResolve,
  type AdminReturnResponseEnvelope,
  type ReturnEntity,
} from "@/entities/return";
import {
  getAdminOrderControllerFindByIdQueryKey,
  getAdminOrderMoneyControllerGetQueryKey,
} from "@/entities/order";
import { PERM } from "@/entities/permission";
import { useAuth } from "@/entities/session";
import {
  Button,
  Checkbox,
  FieldError,
  Label,
  StaleWritePanel,
  Textarea,
} from "@/shared/ui";
import { dict } from "@/shared/config";
import { apiErrorStatus } from "@/shared/lib";
import {
  applyServerFieldErrors,
  type ServerFieldMap,
} from "@/shared/lib/form-errors";
import { useStaleWriteGuard } from "@/shared/lib/use-stale-write-guard";
import { useUnsavedChangesGuard } from "@/shared/lib/unsaved-changes";
import { cn } from "@/shared/lib/utils";
import {
  OPERATOR_NOTES_MAX_LENGTH,
  canRestock,
  notesOnlyDto,
  resolveReturnSchema,
  resolveValuesToDto,
  type ResolveReturnFormValues,
} from "../model/resolve-schema";

const d = dict.returns;

/** `ResolveReturnDto` path → form field (TASK-1984 Rule 6b). */
const RESOLVE_FIELD_MAP: ServerFieldMap = { operatorNotes: "operatorNotes" };

interface ReturnResolveFormProps {
  rma: ReturnEntity;
  /**
   * The return's money card (R2, TASK-2046), composed by the page: drawn
   * between «Наступний крок» and the notes, because on a received REFUND return
   * the next step IS the payout. Another feature's UI, so it arrives as a node.
   */
  money?: ReactNode;
}

/**
 * «Наступний крок» + «Внутрішні примітки» of a return (TASK-340, wave 198
 * TASK-1056, ReturnsProposal Р3–Р5).
 *
 * One card that offers ONLY what is still a manual step from here:
 *
 *   REQUESTED → nothing yet: the decision comes first
 *   APPROVED  → «Повернути товар на склад (N шт.)» ☑ + «Товар отримано»
 *   RECEIVED  → nothing to press here. Under a REFUND decision the money goes
 *               out from the money card (`money`), payout by payout; a repair
 *               or a replacement returns no money
 *   REJECTED  → nothing: re-opening a refusal is a change of the decision
 *   REFUNDED  → nothing: it follows from the payouts.
 *
 * Since B-12 (TASK-2044) APPROVED and REJECTED are decisions
 * (`features/return-decide`); since R2 (TASK-2046) REFUNDED is derived from
 * the order money ledger — the old «Сума повернення» + «Гроші повернуто»
 * recorded a figure no other screen saw, and two of them could exceed what was
 * paid (TASK-951). The PATCH refuses both (`RETURN_USE_DECISION_ENDPOINT`,
 * `RETURN_REFUND_DERIVED`).
 *
 * Every action is `PATCH /admin/returns/:id` behind `returns:write`
 * (TASK-716) — a reader sees the step and the notes, and one line saying the
 * return is view-only. Nothing renders while the grant set is loading.
 *
 * The notes are shown ONCE; «Змінити» turns them into a field with its own
 * «Зберегти примітки» — a PATCH without a status, which the API applies on ANY
 * status with no transition. Where a step exists, the notes go with it too.
 */
export function ReturnResolveForm({ rma, money }: ReturnResolveFormProps) {
  const { can, arePermissionsLoading } = useAuth();
  if (arePermissionsLoading) return null;
  if (!can(PERM.returnsWrite)) {
    return (
      <div className="flex flex-col gap-6">
        <StepCard>
          <p className="text-sm text-muted-foreground">
            {dict.common.viewOnly}
          </p>
        </StepCard>
        {money}
        <NotesCard notes={rma.operatorNotes ?? null} />
      </div>
    );
  }
  return <ReturnResolveEditor rma={rma} money={money} />;
}

/* ── Cards ──────────────────────────────────────────────────────────────── */

function StepCard({
  children,
  active = false,
}: {
  children: ReactNode;
  active?: boolean;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className={cn(
        "flex flex-col gap-3 rounded-lg border bg-card p-4 shadow-card",
        active && "border-primary/40",
      )}
    >
      <h3 id={headingId} className="text-sm font-semibold text-foreground">
        {d.resolveHeading}
      </h3>
      {children}
    </section>
  );
}

function NotesCard({
  notes,
  onEdit,
  editor,
}: {
  notes: string | null;
  /** Present when the notes can be changed — for a writer, on any status. */
  onEdit?: () => void;
  /** The field, while editing. */
  editor?: ReactNode;
}) {
  // A plain section, not a labelled region: the field inside is labelled
  // «Внутрішні примітки» too, and two controls with one name is one too many.
  return (
    <section className="flex flex-col gap-2 rounded-lg border bg-card p-4 shadow-card">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">
          {d.operatorNotes}
        </h3>
        {onEdit && !editor ? (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={onEdit}
          >
            {d.notesEdit}
          </Button>
        ) : null}
      </div>
      {editor ?? (
        <>
          <p
            className={cn(
              "text-sm break-words whitespace-pre-line",
              notes ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {notes ?? d.notesEmpty}
          </p>
          <p className="text-xs text-muted-foreground">{d.operatorNotesHint}</p>
        </>
      )}
    </section>
  );
}

/* ── Editor ─────────────────────────────────────────────────────────────── */

/** The form as a return reads — the step is chosen by a button, never seeded. */
function toResolveForm(rma: ReturnEntity): ResolveReturnFormValues {
  return {
    status: "",
    operatorNotes: rma.operatorNotes ?? "",
    restock: rma.restockedAt === null,
  };
}

function ReturnResolveEditor({ rma, money }: ReturnResolveFormProps) {
  const queryClient = useQueryClient();
  const resolve = useAdminReturnControllerResolve();
  const [editingNotes, setEditingNotes] = useState(false);

  const next = nextResolveStep(rma.status);
  const units = rma.items.reduce((sum, item) => sum + item.quantity, 0);

  const form = useForm<ResolveReturnFormValues>({
    resolver: zodResolver(resolveReturnSchema),
    // forms.md Rule 2a — the entity id is stable for the life of this page, and
    // `keepDirtyValues` protects a half-written note from a background refetch.
    values: toResolveForm(rma),
    resetOptions: { keepDirtyValues: true },
  });

  // `useWatch` rather than `form.watch`: the latter returns a fresh function the
  // React Compiler cannot memoize.
  const restock = useWatch({ control: form.control, name: "restock" });
  const { errors, dirtyFields } = form.formState;
  // The draft is the note and the restock tick. `status` is not: it is set only
  // by a step button, on its way into the request.
  const anyDirty = Boolean(dirtyFields.operatorNotes || dirtyFields.restock);
  // TASK-2538 / TASK-1745: a half-written note is not lost to a menu click.
  useUnsavedChangesGuard(anyDirty);

  // TASK-2537: both writes — a step and the notes alone — carry the version the
  // operator started from; a colleague's save in between is a 409 STALE_WRITE.
  const stale = useStaleWriteGuard<ResolveReturnFormValues>({
    isDirty: anyDirty,
    current: rma.updatedAt,
    fetchFresh: async () => {
      const fresh = await fetchFreshReturn(queryClient, rma.id);
      return { version: fresh.updatedAt, values: toResolveForm(fresh) };
    },
    resetTo: (fresh) => {
      form.reset(fresh.values, { keepDirtyValues: false });
      // The colleague's note is shown as saved, not inside a field.
      setEditingNotes(false);
    },
  });
  const blocked = resolve.isPending || stale.conflict;
  const conflictPanel = stale.panel ? (
    <StaleWritePanel {...stale.panel} />
  ) : null;

  const pendingStatus = resolve.isPending ? resolve.variables?.data.status : "";
  // A notes-only PATCH carries no status at all.
  const savingNotes =
    resolve.isPending && resolve.variables?.data.status === undefined;

  /**
   * The saved return, straight into the page's cache: the lock token must move
   * before the refetch lands, or an edit begun in between would be judged
   * against the version this very save replaced.
   */
  const storeSaved = (saved: ReturnEntity | undefined) => {
    if (!saved) return;
    queryClient.setQueryData<AdminReturnResponseEnvelope>(
      getAdminReturnControllerFindByIdQueryKey(rma.id),
      { data: saved },
    );
    stale.rebaseAfterSave(saved.updatedAt);
  };

  const invalidateReturn = () => {
    void queryClient.invalidateQueries({
      queryKey: getAdminReturnControllerFindByIdQueryKey(rma.id),
    });
    void queryClient.invalidateQueries({
      queryKey: getAdminReturnControllerFindAllQueryKey(),
    });
    // «Товар отримано» moves the order too (restock, recompute → new
    // updatedAt): the money card must not pay out with the stale one (TASK-2350).
    void queryClient.invalidateQueries({
      queryKey: getAdminOrderMoneyControllerGetQueryKey(rma.orderId),
    });
    void queryClient.invalidateQueries({
      queryKey: getAdminOrderControllerFindByIdQueryKey(rma.orderId),
    });
  };

  /** One reading of a refused PATCH, for a step and for the notes alike. */
  const onResolveError = (error: unknown, fallback: string) => {
    // A colleague saved first: the panel asks what to do with the draft.
    if (stale.onSaveError(error)) return;
    const status = apiErrorStatus(error);
    const refusal = returnRefusalOf(error);
    if (status === 409 || refusal?.refetch) {
      // The server's state machine is authoritative — refetch and say so
      // plainly. A coded refusal names what moved (TASK-1966); a bare
      // transition refusal keeps the old line.
      void queryClient.invalidateQueries({
        queryKey: getAdminReturnControllerFindByIdQueryKey(rma.id),
      });
      toast.error(
        refusal && refusal.code !== RETURN_ERROR_CODE.TRANSITION_INVALID
          ? refusal.message
          : d.resolveConflict,
      );
      return;
    }
    if (refusal) {
      // A 403, or a coded 400 the form cannot place under a field.
      toast.error(refusal.message);
      return;
    }
    if (status === 400) {
      // TASK-956 → TASK-1984 Rule 6b: a DTO refusal names its field in
      // `fieldErrors` (no regex over the English message) — put it under that
      // field. Anything else gets a sentence that is true.
      const { mapped, unmapped } = applyServerFieldErrors(
        error,
        form.setError,
        RESOLVE_FIELD_MAP,
        { operatorNotes: d.operatorNotesTooLong },
      );
      if (mapped.includes("operatorNotes")) setEditingNotes(true);
      if (mapped.length > 0 && unmapped.length === 0) return;
      toast.error(d.resolveBadRequest);
      return;
    }
    toast.error(fallback);
  };

  const onSubmit = (values: ResolveReturnFormValues) => {
    resolve.mutate(
      {
        returnId: rma.id,
        data: resolveValuesToDto(values, rma.restockedAt, stale.token),
      },
      {
        onSuccess: (response) => {
          storeSaved(response?.data);
          invalidateReturn();
          // Saved, so nothing is a draft any more — the note and the tick
          // went with the step.
          form.reset(
            response?.data ? toResolveForm(response.data) : undefined,
            {
              keepDirtyValues: false,
            },
          );
          setEditingNotes(false);
          toast.success(d.resolveSuccess);
        },
        onError: (error) => onResolveError(error, d.resolveFailed),
      },
    );
  };

  const saveNotes = async () => {
    if (blocked) return;
    form.clearErrors();
    // The step not chosen is not part of this write — only the notes have to
    // be valid.
    if (!(await form.trigger("operatorNotes"))) return;
    const notes = form.getValues("operatorNotes");
    resolve.mutate(
      { returnId: rma.id, data: notesOnlyDto(notes, stale.token) },
      {
        onSuccess: (response) => {
          storeSaved(response?.data);
          invalidateReturn();
          // Saved, so no longer dirty: the refetch may now refill the field.
          form.resetField("operatorNotes", { defaultValue: notes.trim() });
          setEditingNotes(false);
          toast.success(d.notesSaved);
        },
        onError: (error) => onResolveError(error, d.notesSaveFailed),
      },
    );
  };

  /**
   * TASK-1745: «Скасувати» — an explicit discard, so it does not ask. Back to
   * the saved note, out of the field; a conflict over this draft closes with
   * it (the form turns clean).
   */
  const cancelNotes = () => {
    form.resetField("operatorNotes", {
      defaultValue: rma.operatorNotes ?? "",
    });
    form.clearErrors("operatorNotes");
    setEditingNotes(false);
  };

  const submitStep = (status: string) => {
    if (blocked) return;
    form.clearErrors();
    form.setValue("status", status, { shouldDirty: true });
    void form.handleSubmit(onSubmit, (fieldErrors) => {
      // A note refused by the schema is only visible in its editor.
      if (fieldErrors.operatorNotes) setEditingNotes(true);
      // The status has no field of its own — the step button is the action,
      // so its refusal is a toast (Rule 6c), never a silent no-op.
      if (fieldErrors.status?.message) toast.error(fieldErrors.status.message);
    })();
  };

  const actionButton = (status: string, label: string) => {
    const busy = pendingStatus === status;
    return (
      <Button
        type="button"
        className="w-full"
        disabled={blocked}
        aria-busy={busy || undefined}
        onClick={() => submitStep(status)}
      >
        {busy ? (
          <>
            <Loader2
              aria-hidden="true"
              className="animate-spin motion-reduce:animate-none"
            />
            {d.saving}
          </>
        ) : (
          label
        )}
      </Button>
    );
  };

  const notesError = errors.operatorNotes?.message;

  let step: ReactNode;
  if (rma.status === ReturnEntityStatus.REQUESTED) {
    step = <p className="text-sm text-muted-foreground">{d.nextRequested}</p>;
  } else if (rma.status === ReturnEntityStatus.REJECTED) {
    step = <p className="text-sm text-muted-foreground">{d.nextRejected}</p>;
  } else if (
    rma.status === ReturnEntityStatus.RECEIVED &&
    rma.decision === ReturnDecision.REFUND
  ) {
    // The goods are here; what is left is money — on the money card below.
    step = (
      <p className="text-sm text-muted-foreground">
        {d.nextReceived(rma.restockedAt !== null)}
      </p>
    );
  } else if (
    rma.status === ReturnEntityStatus.RECEIVED &&
    rma.decision === ReturnDecision.REPLACEMENT
  ) {
    // TASK-2049: the goods are here; what is left is the replacement order.
    step = (
      <p className="text-sm text-muted-foreground">
        {d.nextReceivedReplacement(Boolean(rma.replacementOrderId))}
      </p>
    );
  } else if (rma.status === ReturnEntityStatus.RECEIVED) {
    // A repair (or a legacy row): the goods are here, no money goes back.
    step = (
      <p className="text-sm text-muted-foreground">
        {d.nextReceivedNoRefund(
          rma.decision === null ? null : returnDecisionLabel(rma.decision),
        )}
      </p>
    );
  } else if (next === ReturnEntityStatus.RECEIVED) {
    const restockAvailable = canRestock(
      ReturnEntityStatus.RECEIVED,
      rma.restockedAt,
    );
    step = (
      <>
        <p className="text-sm text-muted-foreground">{d.nextApproved}</p>
        {restockAvailable ? (
          <div className="flex flex-col gap-1">
            <span className="flex items-center gap-2">
              <Checkbox
                id="return-restock"
                checked={restock}
                onCheckedChange={(checked) =>
                  form.setValue("restock", checked === true, {
                    shouldDirty: true,
                  })
                }
                aria-describedby="return-restock-hint"
              />
              <Label htmlFor="return-restock">{d.restockUnits(units)}</Label>
            </span>
            <p
              id="return-restock-hint"
              className="pl-6 text-xs text-muted-foreground"
            >
              {d.resolveRestockHint}
            </p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            {d.resolveRestockAlreadyDone}
          </p>
        )}
        {actionButton(ReturnEntityStatus.RECEIVED, d.markReceived)}
      </>
    );
  } else {
    step = (
      <p className="text-sm text-muted-foreground">{d.resolveNoTransitions}</p>
    );
  }

  return (
    <form
      onSubmit={(event) => event.preventDefault()}
      className="flex flex-col gap-6"
      noValidate
    >
      <StepCard active={next !== null}>
        {step}
        {/* A refused step with the notes closed — said under the step. */}
        {editingNotes ? null : conflictPanel}
      </StepCard>
      {money}
      <NotesCard
        notes={rma.operatorNotes ?? null}
        onEdit={() => setEditingNotes(true)}
        editor={
          editingNotes ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="return-operator-notes" className="sr-only">
                {d.operatorNotes}
              </Label>
              {/* TASK-794: the DTO's limit, stopped at the keyboard and
                  explained if it is ever reached another way. */}
              <Textarea
                id="return-operator-notes"
                rows={3}
                maxLength={OPERATOR_NOTES_MAX_LENGTH}
                placeholder={d.operatorNotesPlaceholder}
                aria-describedby={
                  notesError
                    ? "return-operator-notes-error"
                    : next !== null
                      ? "return-operator-notes-hint"
                      : undefined
                }
                aria-invalid={notesError ? true : undefined}
                {...form.register("operatorNotes")}
              />
              {notesError ? (
                <FieldError
                  id="return-operator-notes-error"
                  className="text-xs"
                >
                  {notesError}
                </FieldError>
              ) : next !== null ? (
                // Only where a step exists can the notes also travel with it.
                <p
                  id="return-operator-notes-hint"
                  className="text-xs text-muted-foreground"
                >
                  {d.notesEditHint}
                </p>
              ) : null}
              {/* A refused save is answered where it was asked. */}
              {conflictPanel}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={blocked}
                  aria-busy={savingNotes || undefined}
                  onClick={() => void saveNotes()}
                >
                  {savingNotes ? (
                    <>
                      <Loader2
                        aria-hidden="true"
                        className="animate-spin motion-reduce:animate-none"
                      />
                      {d.saving}
                    </>
                  ) : (
                    d.notesSave
                  )}
                </Button>
                {/* TASK-1745: the way out of «Змінити» without saving. */}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={resolve.isPending}
                  onClick={cancelNotes}
                >
                  {dict.common.cancel}
                </Button>
              </div>
            </div>
          ) : undefined
        }
      />
    </form>
  );
}
