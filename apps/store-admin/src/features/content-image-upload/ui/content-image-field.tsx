"use client";

import type { ReactNode } from "react";
import { SingleImageUpload } from "@/shared/ui";
import { dict } from "@/shared/config";
import {
  CONTENT_IMAGE_ACCEPT,
  type ImageUploadCopy,
} from "@/shared/lib/image-upload-error";

export interface ContentImageFieldProps {
  /**
   * DOM id of the field's group. The visible label is `${id}-label` and the
   * error (when `fieldError` is set) is `${id}-error`.
   */
  id: string;
  /** Field label — the entity's own wording («Зображення обкладинки»…). */
  label: string;
  copy: ImageUploadCopy;
  /** Current field value: an uploaded URL, or "". */
  value: string;
  onSelectFile: (file: File) => void;
  /** Clears the field. Does NOT delete the stored file — see below. */
  onRemove: () => void;
  isUploading: boolean;
  uploadError: string | null;
  /** zod/RHF validation message for the field. */
  fieldError?: string;
  /**
   * Ids of the form's own hint / error elements for this field, for a form
   * that renders them outside (TASK-2002). Such a form leaves `fieldError`
   * unset, so the error is not shown twice.
   */
  describedBy?: string;
  /**
   * The media-library picker for this field (TASK-441) — normally
   * `<MediaPicker onPick={asset => setValue(name, asset.url)} />`.
   *
   * A SLOT and not a built-in: the form owns `setValue`, so only the form can
   * say where a picked URL goes. It sits in the upload button's row. The
   * picker renders nothing for an operator holding neither media key — see
   * `canPick`.
   */
  picker?: ReactNode;
  /**
   * Whether this session may upload through the route the form wired in
   * (TASK-728). Defaults to true — every content form's upload route needs the
   * same key as the form itself. The OG fields of product, page and SEO
   * settings upload through the media library (`media:write`), which their
   * editor may lack; for them the uploader is NOT RENDERED (a control that can
   * only answer 403 is not offered).
   */
  canUpload?: boolean;
  /**
   * Whether the `picker` slot renders anything for this session — the form
   * passes `can(PERM.mediaRead) || can(PERM.mediaWrite)`, the same check
   * `MediaPicker` makes before returning null. Default true. With neither
   * `canUpload` nor `canPick` the field is read-only: the current image (or
   * the empty state) and a hint naming the permission it takes to change it.
   */
  canPick?: boolean;
}

/**
 * One image field for a content form: upload a file, or pick one from the
 * media library (TASK-424, TASK-441).
 *
 * NO LINK BOX. The field used to take a pasted URL as well; owner decision
 * 2026-11-12 (TASK-2477) removed it — an image is a file uploaded to this
 * store's own server. A hot-linked picture can vanish or be swapped by its
 * owner and nothing on our side would notice. The API enforces the same rule
 * (`IsOwnUploadUrl`: `${PUBLIC_BASE_URL}/uploads/…` only), so a value that
 * reached a form some other way is still refused on save.
 *
 * With no text input left, the label names a `role="group"` (via
 * `aria-labelledby`) rather than an input, and the field error is announced
 * (`role="alert"`) and referenced by the group's `aria-describedby`.
 *
 * REMOVING IS NOT DELETING. `onRemove` clears the form field; the stored file
 * stays in `/uploads/`. The same upload may be referenced by another row, and
 * nothing is saved until the operator submits the form — a delete fired from
 * here would destroy the image of a form the operator then abandons.
 * Reclaiming orphaned uploads is the media library's job (plan 177).
 */
export function ContentImageField({
  id,
  label,
  copy,
  value,
  onSelectFile,
  onRemove,
  isUploading,
  uploadError,
  fieldError,
  describedBy,
  picker,
  canUpload = true,
  canPick = true,
}: ContentImageFieldProps) {
  const labelId = `${id}-label`;
  const errorId = `${id}-error`;
  const readOnly = !canUpload && !canPick;
  const describedByIds =
    [fieldError ? errorId : undefined, describedBy].filter(Boolean).join(" ") ||
    undefined;

  return (
    <div
      id={id}
      role="group"
      aria-labelledby={labelId}
      aria-describedby={describedByIds}
      className="flex flex-col gap-2"
    >
      <span id={labelId} className="text-sm leading-none font-medium">
        {label}
      </span>

      <SingleImageUpload
        imageUrl={value.trim() ? value : null}
        accept={CONTENT_IMAGE_ACCEPT}
        labels={{
          alt: copy.alt,
          empty: copy.empty,
          upload: copy.upload,
          replace: copy.replace,
          delete: copy.remove,
          deleteTitle: copy.removeTitle,
          deleteDescription: copy.removeDescription,
          cancel: dict.common.cancel,
          confirmDelete: copy.remove,
        }}
        hint={
          readOnly
            ? dict.mediaPicker.fieldNoAccess
            : canUpload
              ? copy.hint
              : dict.mediaPicker.fieldPickOnly
        }
        error={canUpload ? uploadError : null}
        isUploading={isUploading}
        onSelectFile={onSelectFile}
        onDelete={onRemove}
        actions={picker}
        canSelectFile={canUpload}
        canDelete={!readOnly}
      />

      {fieldError && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {fieldError}
        </p>
      )}
    </div>
  );
}
