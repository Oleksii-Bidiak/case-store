import { OrderStatus } from '@prisma/client';

/**
 * «Відмова / не забрав» (TASK-2050) — the rule for when the operator may record that
 * a parcel was refused at the pickup point or never collected.
 *
 * Only a SHIPPED order has a parcel with the carrier. Before shipment there is
 * nothing to refuse (a plain cancel restocks it); a DELIVERED order was taken by the
 * buyer, so sending it back is a return, not a refusal. The action cancels the order
 * and leaves the stock alone — the units come back with «Посилку повернуто на склад»
 * ({@link parcelReturnRefusal}, TASK-2575) once the parcel is physically in the shop.
 */

export type ParcelRefusalDenial =
  /** The order is not SHIPPED: no parcel is waiting for the buyer. */
  'NOT_SHIPPED';

export interface ParcelRefusalFacts {
  status: OrderStatus;
}

/** Why the refusal may not be recorded, or null when it may. */
export function parcelRefusalDenial(facts: ParcelRefusalFacts): ParcelRefusalDenial | null {
  return facts.status === OrderStatus.SHIPPED ? null : 'NOT_SHIPPED';
}
