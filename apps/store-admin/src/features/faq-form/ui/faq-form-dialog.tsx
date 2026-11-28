"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/shared/ui/toast";
import {
  fetchFreshFaqItem,
  getAdminFaqControllerFindAllQueryKey,
  getAdminFaqControllerFindByIdQueryKey,
  useAdminFaqControllerCreate,
  useAdminFaqControllerUpdate,
  type FaqItemEntity,
} from "@/entities/faq";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui";
import { dict } from "@/shared/config";
import { refusalMessage } from "@/shared/lib/refusal-message";
import { useDirtyDialogGuard } from "@/shared/lib/unsaved-changes";
import {
  faqFormValuesToDto,
  mapFaqToFormValues,
  type FaqFormValues,
} from "../model/faq-schema";
import { placeFaqSaveError, type FaqFormSetError } from "../model/save-error";
import { FaqForm, type FaqFormLock, type FaqSaveLock } from "./faq-form";

interface FaqFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The item to edit; absent = a new question. */
  item?: FaqItemEntity | null;
  /** No `faq:write`: «Переглянути» — the same dialog, nothing to save. */
  readOnly?: boolean;
}

/**
 * The FAQ form as a dialog over the list (FaqProposal ЧП4–ЧП8; owner decision
 * 2026-10-01 — short forms open in place, like blog categories). Full screen
 * below md (the shared `DialogContent` does that). Creates or updates, refreshes
 * the list and closes; a refusal stays open with a toast.
 *
 * TASK-2537 / TASK-2538: an edit carries the item's `updatedAt` the draft
 * started from; a colleague's save in between is a 409 and the panel above
 * the buttons. Esc, the overlay, ✕ and «Скасувати» ask before dropping a
 * draft. The `item` prop is the list's row; the version fetched for the panel
 * (or written by this dialog) is held here (`fetched`) until the list catches
 * up.
 */
export function FaqFormDialog({
  open,
  onOpenChange,
  item,
  readOnly = false,
}: FaqFormDialogProps) {
  const queryClient = useQueryClient();
  const create = useAdminFaqControllerCreate();
  const update = useAdminFaqControllerUpdate();
  const isEdit = Boolean(item);

  const [fetched, setFetched] = useState<FaqItemEntity | null>(null);
  const source =
    item && fetched?.id === item.id && fetched.updatedAt > item.updatedAt
      ? fetched
      : item;

  const [isDirty, setIsDirty] = useState(false);
  const guardedOpenChange = useDirtyDialogGuard(open && isDirty, onOpenChange);

  const lock: FaqFormLock | undefined = item
    ? {
        current: source?.updatedAt ?? item.updatedAt,
        fetchFresh: async () => {
          const fresh = await fetchFreshFaqItem(queryClient, item.id);
          setFetched(fresh);
          void queryClient.invalidateQueries({
            queryKey: getAdminFaqControllerFindAllQueryKey(),
          });
          return {
            version: fresh.updatedAt,
            values: mapFaqToFormValues(fresh),
          };
        },
      }
    : undefined;

  const invalidate = () => {
    void queryClient.invalidateQueries({
      queryKey: getAdminFaqControllerFindAllQueryKey(),
    });
    if (item) {
      void queryClient.invalidateQueries({
        queryKey: getAdminFaqControllerFindByIdQueryKey(item.id),
      });
    }
  };

  const handleSubmit = (
    values: FaqFormValues,
    setError: FaqFormSetError,
    save: FaqSaveLock,
  ) => {
    const data = faqFormValuesToDto(values);
    if (item) {
      update.mutate(
        {
          id: item.id,
          data: { ...data, expectedUpdatedAt: save.expectedUpdatedAt },
        },
        {
          onSuccess: (response) => {
            // The list's row is this dialog's next `item`: the version just
            // written goes in now, so a quick reopen starts from it.
            setFetched(response.data);
            invalidate();
            toast.success(dict.faq.toastUpdated);
            onOpenChange(false);
          },
          // TASK-1984 Rule 6b: a refused field lands under it; anything else
          // is a toast in the server's words. A colleague's save first: the
          // panel.
          onError: (error) => {
            if (save.onSaveError(error)) return;
            if (placeFaqSaveError(error, setError)) return;
            toast.error(refusalMessage(error) ?? dict.faq.toastUpdateFailed);
          },
        },
      );
      return;
    }
    create.mutate(
      { data },
      {
        onSuccess: () => {
          invalidate();
          toast.success(dict.faq.toastCreated);
          onOpenChange(false);
        },
        onError: (error) => {
          if (placeFaqSaveError(error, setError)) return;
          toast.error(refusalMessage(error) ?? dict.faq.toastCreateFailed);
        },
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={guardedOpenChange}>
      <DialogContent className="sm:max-w-140">
        <DialogHeader>
          <DialogTitle>
            {/* Without `faq:write` the dialog does not say «Редагувати». */}
            {readOnly
              ? dict.faqForm.question
              : isEdit
                ? dict.faq.editHeading
                : dict.faq.createHeading}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {dict.faq.subheadingLead} /info {dict.faq.subheadingTail}
          </DialogDescription>
        </DialogHeader>
        {/* Keyed by the item, so each open starts from that item's values. */}
        <FaqForm
          key={item?.id ?? "new"}
          id={item?.id}
          defaultValues={source ? mapFaqToFormValues(source) : undefined}
          lock={lock}
          onSubmit={handleSubmit}
          onDirtyChange={setIsDirty}
          isPending={create.isPending || update.isPending}
          submitLabel={isEdit ? dict.faqForm.submit : dict.faq.createSubmit}
          onCancel={() => guardedOpenChange(false)}
          readOnly={readOnly}
        />
      </DialogContent>
    </Dialog>
  );
}
