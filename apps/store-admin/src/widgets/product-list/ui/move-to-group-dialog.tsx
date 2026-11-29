"use client";

/**
 * MoveToGroupDialog — the target picker for the product list's bulk
 * «Перемістити до групи» (TASK-423).
 *
 * A dialog rather than a second `Select` in the bulk bar, for one reason: the
 * action needs a TARGET, and the bar is a row of verbs. Making the operator pick
 * a group first and then press a verb also makes the count visible at the moment
 * of commitment, which is the part of a bulk action worth being sure about.
 *
 * The picker is the zero-dependency `Combobox` — the group list is unbounded (a
 * catalogue of colour families runs to dozens), and a drop-down of dozens can
 * only be scrolled. «Без групи» is a real entry, because taking a set of
 * positions back OUT of a group is the other half of this action.
 *
 * A name that matches no group is offered as «Створити групу «…»» (TASK-2531)
 * to an operator who may write products: picking it creates the group and
 * picks it, and nothing moves until «Перемістити». Undoing the move leaves the
 * created group in place (see `features/product-bulk-undo`).
 */

import * as React from "react";

import { useQuickCreateProductGroup } from "@/features/product-group-quick-create";
import {
  Button,
  Combobox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FieldError,
  Label,
  type ComboboxOption,
} from "@/shared/ui";
import { dict } from "@/shared/config";

const t = dict.products.bulk;

/** Sentinel for the «Без групи» entry — distinguishes "ungroup" from "unpicked". */
const UNGROUP = "__ungroup__";
/** Sentinel for «Створити групу «…»» — never a group id, never written. */
const CREATE = "__create__";
const ERROR_ID = "bulk-group-picker-error";

export interface MoveToGroupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** How many products the move will write — shown in the description. */
  selectedCount: number;
  groups: { id: string; name: string }[];
  isLoadingGroups?: boolean;
  isPending?: boolean;
  /**
   * Offer «Створити групу «…»» for a name that matches no group. True only
   * with `products:write` — the permission the API's POST checks.
   */
  canCreate?: boolean;
  /** `null` = take the products out of their group. */
  onConfirm: (groupId: string | null) => void;
}

export function MoveToGroupDialog({
  open,
  onOpenChange,
  selectedCount,
  groups,
  isLoadingGroups = false,
  isPending = false,
  canCreate = false,
  onConfirm,
}: MoveToGroupDialogProps) {
  const [text, setText] = React.useState("");
  const [picked, setPicked] = React.useState<ComboboxOption | null>(null);
  /** The trimmed name being created, while its POST is in flight. */
  const [creating, setCreating] = React.useState<string | null>(null);
  const quick = useQuickCreateProductGroup();

  // A dialog that remembers last time's target is a dialog that writes the wrong
  // group to the next selection. Reset on the transition into open.
  //
  // Adjusted during render rather than in an effect: an effect would paint the
  // previous target for one frame before clearing it, and `react-hooks/
  // set-state-in-effect` rejects the synchronous setState outright. This is the
  // render-time guard from docs/conventions/forms.md rule 1a.
  const [wasOpen, setWasOpen] = React.useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setText("");
      setPicked(null);
      quick.clearError();
    }
  }

  const options: ComboboxOption[] = [
    { value: UNGROUP, label: t.groupNone },
    ...groups.map((group) => ({ value: group.id, label: group.name })),
  ];

  const typed = text.trim();
  const needle = typed.toLowerCase();
  const visible =
    needle === "" || (picked !== null && text === picked.label)
      ? options
      : options.filter((option) => option.label.toLowerCase().includes(needle));

  // Only for a name nothing on the list already carries — «Без групи» included,
  // so the sentinel's label can never become a real group by accident. Not while
  // the list loads: until it arrives, "no match" is not known.
  const offerCreate =
    canCreate &&
    picked === null &&
    !isLoadingGroups &&
    needle !== "" &&
    !options.some((option) => option.label.trim().toLowerCase() === needle);
  const shown: ComboboxOption[] = offerCreate
    ? [
        ...visible,
        {
          value: CREATE,
          label:
            creating !== null
              ? t.groupCreating(creating)
              : t.groupCreateOption(typed),
          disabled: creating !== null,
        },
      ]
    : visible;

  async function createAndPick() {
    const name = text;
    setCreating(name.trim());
    const group = await quick.create(name);
    setCreating(null);
    if (group === null) return;
    setPicked({ value: group.id, label: group.name });
    setText(group.name);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Held open while a group is being created: its answer picks the target
        // of THIS dialog, and must not land in the next one.
        if (!next && creating !== null) return;
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t.groupDialogTitle}</DialogTitle>
          <DialogDescription>
            {t.groupDialogDescription(selectedCount)}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="bulk-group-picker">{t.groupDialogLabel}</Label>
          <Combobox
            id="bulk-group-picker"
            value={text}
            options={shown}
            isLoading={isLoadingGroups}
            placeholder={t.groupDialogPlaceholder}
            loadingText={dict.common.loading}
            emptyText={t.groupDialogEmpty}
            aria-invalid={quick.nameError !== null || undefined}
            aria-describedby={quick.nameError !== null ? ERROR_ID : undefined}
            onInputChange={(next) => {
              setText(next);
              quick.clearError();
              // Typing after a pick invalidates it: the box no longer names what
              // would be written, and «Перемістити» must not act on a stale id.
              setPicked(null);
            }}
            onSelect={(option) => {
              if (option.value === CREATE) {
                void createAndPick();
                return;
              }
              setPicked(option);
              setText(option.label);
            }}
          />
          <FieldError id={ERROR_ID}>{quick.nameError}</FieldError>
          {creating !== null && (
            <p role="status" className="text-sm text-muted-foreground">
              {t.groupCreating(creating)}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={isPending || creating !== null}
            onClick={() => onOpenChange(false)}
          >
            {dict.common.cancel}
          </Button>
          <Button
            type="button"
            // Nothing picked ⇒ nothing to write. The button stays disabled rather
            // than defaulting to a group, because the default would be a silent
            // guess about which family these products belong to.
            disabled={isPending || creating !== null || picked === null}
            onClick={() => {
              if (picked === null) return;
              onConfirm(picked.value === UNGROUP ? null : picked.value);
            }}
          >
            {t.groupSubmit}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
