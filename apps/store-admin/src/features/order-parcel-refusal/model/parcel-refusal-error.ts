import { dict } from "@/shared/config";
import { apiErrorCode, apiErrorStatus } from "@/shared/lib";

const d = dict.orders;

/** The 409 codes `POST /admin/orders/:id/parcel-refused` answers with. */
const CONFLICT_MESSAGES: Record<string, string> = {
  // Somebody changed the order first — the same words as the status control.
  ORDER_STALE: dict.orderStatus.conflict.ORDER_STALE,
  ORDER_NOT_SHIPPED: d.parcelRefusalNotShipped,
};

/**
 * Why the refusal could not be recorded (TASK-2050), in the operator's words.
 *
 * `conflict` is true for every 409: the order is not what this card showed —
 * a colleague changed it, or it is no longer shipped — so the caller re-reads
 * it. A 409 with a code this map does not know still gets the conflict
 * sentence. A 403 names the missing right; every other failure gets the
 * generic copy. The server's English never reaches the operator.
 */
export function parcelRefusalErrorMessage(error: unknown): {
  message: string;
  conflict: boolean;
} {
  const status = apiErrorStatus(error);
  if (status === 409) {
    const code = apiErrorCode(error);
    return {
      message:
        (code ? CONFLICT_MESSAGES[code] : undefined) ??
        dict.orderStatus.conflictUnknown,
      conflict: true,
    };
  }
  if (status === 403) {
    return { message: dict.orderStatus.forbidden, conflict: false };
  }
  return { message: d.parcelRefusalFailed, conflict: false };
}
