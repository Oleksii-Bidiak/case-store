"use client";

import { useId, useState, type FormEvent } from "react";
import { PackageXIcon } from "lucide-react";
import {
  ORDER_REFUSAL_REASONS,
  OrderEntityStatus,
  orderRefusalReasonLabel,
  type OrderEntity,
  type OrderRefusalReason,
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
  Label,
  RadioCard,
  RadioCardGroup,
  Textarea,
} from "@/shared/ui";
import { dict } from "@/shared/config";
import { useDirtyDialogGuard } from "@/shared/lib/unsaved-changes";
import {
  useOrderParcelRefusal,
  type ParcelRefusalInput,
} from "../model/use-order-parcel-refusal";

const d = dict.orders;

/** The API's cap on the remark (`RefuseParcelDto.note`). */
const NOTE_MAX_LENGTH = 500;

interface OrderParcelRefusalActionProps {
  order: Pick<OrderEntity, "id" | "status">;
}

/**
 * «Відмова / не забрав» on the order card (TASK-2050).
 *
 * Offered only on a SHIPPED order — the one status the endpoint accepts — and
 * only to `orders:write`, which it requires: a button that can only 403 or 409
 * reads as a broken page. The write cancels the order, so it asks first: why
 * the parcel did not reach the buyer (required) and an optional remark, where
 * the operator notes what the delivery cost both ways.
 *
 * It sends the order's lock token — the one the status control sends — taken
 * when the dialog opens, so a refusal decided against a version a colleague has
 * since changed is refused as stale instead of landing on top of it.
 */
export function OrderParcelRefusalAction({
  order,
}: OrderParcelRefusalActionProps) {
  const { can, arePermissionsLoading } = useAuth();
  const [open, setOpen] = useState(false);

  if (arePermissionsLoading || !can(PERM.ordersWrite)) return null;
  if (order.status !== OrderEntityStatus.SHIPPED) return null;

  return (
    <ParcelRefusalControl
      orderId={order.id}
      open={open}
      onOpenChange={setOpen}
    />
  );
}

function ParcelRefusalControl({
  orderId,
  open,
  onOpenChange,
}: {
  orderId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { expectedUpdatedAt, refuseParcel, isPending } =
    useOrderParcelRefusal(orderId);

  return (
    <>
      <Button
        type="button"
        variant="outline"
        // Without the lock token there is nothing to decide against yet.
        disabled={!expectedUpdatedAt || isPending}
        onClick={() => onOpenChange(true)}
      >
        <PackageXIcon aria-hidden="true" />
        {d.parcelRefusalAction}
      </Button>
      {/* The dialog lives inside the body: only the body knows whether it
          holds a draft, and so whether closing it has to ask. */}
      {open && expectedUpdatedAt ? (
        <ParcelRefusalDialogBody
          expectedUpdatedAt={expectedUpdatedAt}
          isPending={isPending}
          onSubmit={refuseParcel}
          onClose={() => onOpenChange(false)}
        />
      ) : null}
    </>
  );
}

function ParcelRefusalDialogBody({
  expectedUpdatedAt,
  isPending,
  onSubmit,
  onClose,
}: {
  expectedUpdatedAt: string;
  isPending: boolean;
  onSubmit: (input: ParcelRefusalInput, onSettled: () => void) => void;
  onClose: () => void;
}) {
  const ids = useId();
  // Mount-time snapshot: the decision is taken on the version it was opened on.
  const [openedAt] = useState(expectedUpdatedAt);
  const [reason, setReason] = useState<OrderRefusalReason | null>(null);
  const [note, setNote] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);

  const dirty = reason !== null || note.trim() !== "";
  // Esc, the overlay, ✕ and «Скасувати» ask before dropping a draft.
  const guardedOpenChange = useDirtyDialogGuard(dirty, (next) => {
    if (!next) onClose();
  });

  const reasonId = `${ids}-reason`;
  const noteId = `${ids}-note`;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (reason === null) {
      setReasonError(d.parcelRefusalReasonRequired);
      return;
    }
    onSubmit({ reason, note, expectedUpdatedAt: openedAt }, onClose);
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
            <DialogTitle>{d.parcelRefusalTitle}</DialogTitle>
            <DialogDescription>{d.parcelRefusalDescription}</DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-2">
            <span id={reasonId} className="text-sm font-medium">
              {d.parcelRefusalReasonLegend}
            </span>
            <RadioCardGroup
              aria-labelledby={reasonId}
              aria-required="true"
              aria-invalid={reasonError ? true : undefined}
              aria-describedby={reasonError ? `${reasonId}-error` : undefined}
              value={reason ?? ""}
              onValueChange={(value) => {
                setReason(value as OrderRefusalReason);
                setReasonError(null);
              }}
            >
              {ORDER_REFUSAL_REASONS.map((option) => (
                <RadioCard
                  key={option}
                  value={option}
                  title={orderRefusalReasonLabel(option)}
                />
              ))}
            </RadioCardGroup>
            <FieldError id={`${reasonId}-error`}>{reasonError}</FieldError>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={noteId}>{d.parcelRefusalNoteLabel}</Label>
            <Textarea
              id={noteId}
              value={note}
              maxLength={NOTE_MAX_LENGTH}
              aria-describedby={`${noteId}-hint`}
              onChange={(event) => setNote(event.target.value)}
            />
            <p id={`${noteId}-hint`} className="text-xs text-muted-foreground">
              {d.parcelRefusalNoteHint}
            </p>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => guardedOpenChange(false)}
            >
              {dict.common.cancel}
            </Button>
            <Button type="submit" variant="destructive" disabled={isPending}>
              {d.parcelRefusalSubmit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
