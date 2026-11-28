import { ConflictException } from '@nestjs/common';

/**
 * Stable, machine-readable error codes of the media library (TASK-2517).
 *
 * They travel in the HTTP error envelope's `error` field (see `HttpExceptionFilter`,
 * which surfaces `resp.error`); the admin panel keys its messages off them — keep the
 * string values stable.
 */
export const MediaErrorCode = {
  /**
   * The asset is still referenced (a product, a category tile, an article, the store
   * logo …) and cannot be deleted. The message lists where; the admin reads the full
   * structured list from `GET /admin/media/:id`.
   */
  IN_USE: 'MEDIA_IN_USE',
} as const;

export type MediaErrorCode = (typeof MediaErrorCode)[keyof typeof MediaErrorCode];

/** 409 MEDIA_IN_USE, carrying the human-readable list of usages as its message. */
export function mediaInUseError(message: string): ConflictException {
  return new ConflictException({ error: MediaErrorCode.IN_USE, message });
}
