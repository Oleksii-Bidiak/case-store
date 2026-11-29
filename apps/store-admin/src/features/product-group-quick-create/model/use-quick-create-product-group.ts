"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getProductGroupControllerFindAllQueryKey,
  useProductGroupControllerCreate,
} from "@/entities/product-group";
import {
  placeProductGroupSaveError,
  productGroupNameSchema,
} from "@/features/product-group-form";
import { toast } from "@/shared/ui/toast";
import { dict } from "@/shared/config";
import { refusalMessage } from "@/shared/lib/refusal-message";

export interface QuickCreatedProductGroup {
  id: string;
  name: string;
}

export interface QuickCreateProductGroupApi {
  /**
   * Creates a group from its name alone. Resolves with the new group, or `null`
   * when it was refused — the reason is then in `nameError` (a name problem)
   * or in a toast (anything else). Never rejects.
   */
  create: (name: string) => Promise<QuickCreatedProductGroup | null>;
  isPending: boolean;
  /** The message for the name field, or `null`. */
  nameError: string | null;
  /** Drop the message — on the next keystroke, or when the caller reopens. */
  clearError: () => void;
}

/**
 * A product group made from nothing but its name (TASK-2531): the move-to-group
 * dialog offers «Створити групу «…»» when the typed name matches no group, so
 * assembling a new colour family no longer means leaving the product list.
 *
 * The payload is `{ name }` only. `isActive` is left to the API's default
 * (`true`), which is also what «Нова група» starts with; axes are added later
 * on the group's own page, where they are explained.
 *
 * The name goes through the form's own rule (`productGroupNameSchema`) and a
 * 400 through the form's own field map (`placeProductGroupSaveError`), so the
 * dialog and the group page refuse the same names with the same words.
 */
export function useQuickCreateProductGroup(): QuickCreateProductGroupApi {
  const queryClient = useQueryClient();
  const mutation = useProductGroupControllerCreate();
  const [nameError, setNameError] = React.useState<string | null>(null);

  const create = async (
    raw: string,
  ): Promise<QuickCreatedProductGroup | null> => {
    const parsed = productGroupNameSchema.safeParse(raw);
    if (!parsed.success) {
      setNameError(parsed.error.issues[0]?.message ?? null);
      return null;
    }
    setNameError(null);

    try {
      const response = await mutation.mutateAsync({
        data: { name: parsed.data },
      });
      void queryClient.invalidateQueries({
        queryKey: getProductGroupControllerFindAllQueryKey(),
      });
      return { id: response.data.id, name: response.data.name };
    } catch (error) {
      // The form's field map, minus the form: collect what lands on `name`.
      const onName: { message?: string } = {};
      const placed = placeProductGroupSaveError(error, (field, option) => {
        if (field === "name") onName.message ??= option.message;
      });
      if (placed && onName.message !== undefined) {
        setNameError(onName.message);
      } else {
        toast.error(
          refusalMessage(error) ?? dict.productGroups.toastCreateFailed,
        );
      }
      return null;
    }
  };

  return {
    create,
    isPending: mutation.isPending,
    nameError,
    clearError: () => setNameError(null),
  };
}
