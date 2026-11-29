"use client";

import { useId, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  getAdminOrderReturnControllerFindForOrderQueryKey,
  getAdminReturnControllerFindAllQueryKey,
  fetchFreshReturn,
  getAdminReturnControllerFindByIdQueryKey,
  useAdminReturnControllerReduceCredit,
  type AdminReturnResponseEnvelope,
  type ReturnEntity,
} from "@/entities/return";
import {
  getAdminOrderControllerFindAllQueryKey,
  getAdminOrderControllerFindByIdQueryKey,
  getAdminOrderControllerGetHistoryQueryKey,
  getAdminOrderMoneyControllerGetQueryKey,
} from "@/entities/order";
import { PERM } from "@/entities/permission";
import { useAuth } from "@/entities/session";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldError,
  FormAlert,
  Input,
  Label,
  StaleWritePanel,
  Textarea,
} from "@/shared/ui";
import { dict } from "@/shared/config";
import { formatKop, kopToInput, parseKop } from "@/shared/lib";
import { useDirtyDialogGuard } from "@/shared/lib/unsaved-changes";
import { useStaleWriteGuard } from "@/shared/lib/use-stale-write-guard";
import {
  checkReduceReason,
  checkReducedCredit,
  placeReduceRefusal,
} from "../model/reduce-credit";

const r = dict.returnMoney;
const m = dict.orderMoney;

/** Same ceiling as `ReduceReturnCreditDto.reason` (`@MaxLength(500)`). */
const REASON_MAX_LENGTH = 500;

interface ReduceCreditActionProps {
  /** `updatedAt` is the lock token the reduce is decided against (TASK-2537). */
  rma: Pick<ReturnEntity, "id" | "orderId" | "updatedAt">;
  /** «До повернення» now, kopecks — the server's figure. */
  creditKop: number;
  /** Paid out on this return so far — the floor. */
  paidOutKop: number;
}

/**
 * «Зменшити» «До повернення» (R2, TASK-2046) — `PATCH /admin/returns/:id/credit`.
 *
 * The amount owed back is the returned lines less their promo share, computed
 * by the server when the decision became REFUND. An operator may only LOWER it
 * (a scratch, a missing accessory) and must say why: the reason is kept on the
 * return as `creditReason` and in the action log. Not below what was already
 * paid out — that money has gone; a payout is reversed first.
 *
 * The order's balance and the return's derived status follow on the server, so
 * the return, the order card, its money and the lists are refreshed. A refusal
 * from a stale page (a payout landed, the decision changed) is said and the
 * page re-read.
 *
 * Absent without `returns:write`, and when there is nothing left to lower
 * (everything owed is already paid out).
 */
export function ReduceCreditAction({
  rma,
  creditKop,
  paidOutKop,
}: ReduceCreditActionProps) {
  const { can } = useAuth();
  const [open, setOpen] = useState(false);

  if (!can(PERM.returnsWrite) || creditKop <= paidOutKop) return null;

  return (
    <>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto p-0"
        aria-label={r.reduceActionAria}
        onClick={() => setOpen(true)}
      >
        {r.reduceAction}
      </Button>
      {/* The dialog lives inside the body: only the body knows whether it
          holds a draft, and so whether closing it has to ask (TASK-2538). */}
      {open ? (
        <ReduceDialog
          rma={rma}
          creditKop={creditKop}
          paidOutKop={paidOutKop}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/** The figures a decision is taken on, and the version they were read from. */
interface ReduceBasis {
  currentKop: number;
  paidOutKop: number;
  version: string;
}

const initialAmount = (currentKop: number) =>
  currentKop > 0 ? kopToInput(currentKop) : "0";

function ReduceDialog({
  rma,
  creditKop,
  paidOutKop,
  onClose,
}: ReduceCreditActionProps & { onClose: () => void }) {
  const queryClient = useQueryClient();
  const reduce = useAdminReturnControllerReduceCredit();
  const ids = useId();
  // Mount-time snapshot: the decision is taken on the figures — and against
  // the version of the return — it was opened on. Only «Перечитати» moves it.
  const [basis, setBasis] = useState<ReduceBasis>(() => ({
    currentKop: creditKop,
    paidOutKop,
    version: rma.updatedAt,
  }));
  const [rawAmount, setRawAmount] = useState(() =>
    initialAmount(basis.currentKop),
  );
  const [reason, setReason] = useState("");
  const [amountError, setAmountError] = useState<string | null>(null);
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const dirty =
    rawAmount !== initialAmount(basis.currentKop) || reason.trim() !== "";
  // Esc, the overlay, ✕ and «Скасувати» ask before dropping a draft.
  const guardedOpenChange = useDirtyDialogGuard(dirty, (next) => {
    if (!next) onClose();
  });

  const refresh = (fresh: ReturnEntity | null) => {
    const returnKey = getAdminReturnControllerFindByIdQueryKey(rma.id);
    if (fresh) {
      queryClient.setQueryData<AdminReturnResponseEnvelope>(returnKey, {
        data: fresh,
      });
    } else {
      void queryClient.invalidateQueries({ queryKey: returnKey });
    }
    // The credit moves the order's balance (and may make the return REFUNDED,
    // which may make the order REFUNDED) — every screen that shows them.
    for (const queryKey of [
      getAdminReturnControllerFindAllQueryKey(),
      getAdminOrderReturnControllerFindForOrderQueryKey(rma.orderId),
      getAdminOrderMoneyControllerGetQueryKey(rma.orderId),
      getAdminOrderControllerFindByIdQueryKey(rma.orderId),
      getAdminOrderControllerFindAllQueryKey(),
      getAdminOrderControllerGetHistoryQueryKey(rma.orderId),
    ]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };

  // TASK-2537: a payout or another reduce landed in another tab — the server
  // answers 409 STALE_WRITE; the panel asks what to do with this draft.
  const stale = useStaleWriteGuard<ReduceBasis>({
    isDirty: dirty,
    current: basis.version,
    fetchFresh: async () => {
      const fresh = await fetchFreshReturn(queryClient, rma.id);
      return {
        version: fresh.updatedAt,
        values: {
          currentKop: fresh.creditKop ?? 0,
          paidOutKop: fresh.paidOutKop ?? 0,
          version: fresh.updatedAt,
        },
      };
    },
    resetTo: (fresh) => {
      if (!fresh.values) return;
      setBasis(fresh.values);
      setRawAmount(initialAmount(fresh.values.currentKop));
      setReason("");
      setAmountError(null);
      setReasonError(null);
      setFormError(null);
      // The money card behind the dialog shows the same figures.
      refresh(null);
    },
  });

  const typedKop = parseKop(rawAmount);
  const amountId = `${ids}-amount`;
  const reasonId = `${ids}-reason`;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const amount = checkReducedCredit(rawAmount, basis);
    const why = checkReduceReason(reason);
    setAmountError(amount.ok ? null : amount.message);
    setReasonError(why.ok ? null : why.message);
    if (!amount.ok || !why.ok) return;

    reduce.mutate(
      {
        returnId: rma.id,
        data: {
          creditKop: amount.kop,
          reason: why.reason,
          expectedUpdatedAt: stale.token,
        },
      },
      {
        onSuccess: (response) => {
          onClose();
          toast.success(r.reduceToast);
          refresh(response.data);
        },
        onError: (error) => {
          // A colleague wrote first: the panel, not a banner or a toast.
          if (stale.onSaveError(error)) return;
          // TASK-1984 Rule 6: a refusal about the amount (a bound moved) or a
          // 400 on either input goes under that input; a stale action closes
          // with a toast; only the rest is the dialog's banner.
          const placed = placeReduceRefusal(error);
          if (placed.refetch) refresh(null);
          if (placed.close) {
            onClose();
            if (placed.banner) toast.error(placed.banner);
            return;
          }
          if (placed.fields.amount) setAmountError(placed.fields.amount);
          if (placed.fields.reason) setReasonError(placed.fields.reason);
          setFormError(placed.banner);
        },
      },
    );
  };

  return (
    <Dialog open onOpenChange={guardedOpenChange}>
      <DialogContent>
        <form
          onSubmit={handleSubmit}
          noValidate
          className="flex flex-col gap-4"
        >
          <DialogHeader>
            <DialogTitle>{r.reduceTitle}</DialogTitle>
            <DialogDescription>
              {r.reduceDescription(
                formatKop(basis.currentKop),
                formatKop(basis.paidOutKop),
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={amountId}>{r.reduceAmountLabel}</Label>
            <Input
              id={amountId}
              inputMode="decimal"
              autoComplete="off"
              value={rawAmount}
              aria-invalid={amountError ? true : undefined}
              aria-describedby={
                amountError ? `${amountId}-error` : `${amountId}-hint`
              }
              onChange={(event) => {
                setRawAmount(event.target.value);
                setAmountError(null);
              }}
            />
            <p
              id={`${amountId}-hint`}
              className="text-xs text-muted-foreground"
            >
              {m.amountHint}
            </p>
            <FieldError id={`${amountId}-error`}>{amountError}</FieldError>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={reasonId} required>
              {r.reduceReasonLabel}
            </Label>
            <Textarea
              id={reasonId}
              value={reason}
              maxLength={REASON_MAX_LENGTH}
              aria-required="true"
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={
                reasonError ? `${reasonId}-error` : `${reasonId}-hint`
              }
              onChange={(event) => {
                setReason(event.target.value);
                setReasonError(null);
              }}
            />
            <p
              id={`${reasonId}-hint`}
              className="text-xs text-muted-foreground"
            >
              {r.reduceReasonHint}
            </p>
            <FieldError id={`${reasonId}-error`}>{reasonError}</FieldError>
          </div>

          <FormAlert>{formError}</FormAlert>

          {stale.panel ? <StaleWritePanel {...stale.panel} /> : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={reduce.isPending}
              onClick={() => guardedOpenChange(false)}
            >
              {m.cancel}
            </Button>
            <Button type="submit" disabled={reduce.isPending || stale.conflict}>
              {typedKop !== null
                ? r.reduceSubmit(formatKop(typedKop))
                : r.reduceSubmitBare}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
