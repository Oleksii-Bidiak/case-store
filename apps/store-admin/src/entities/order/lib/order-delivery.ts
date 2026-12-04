import type {
  OrderEntity,
  OrderEntityDeliveryMethod,
  OrderShippingAddressEntity,
} from "@/shared/api";
import { dict } from "@/shared/config";

/**
 * How an order travels, read the same way by the registry row and the order
 * card (plan 184 U, TASK-648).
 *
 * The order-level `deliveryMethod` is the truth (TASK-642 backfilled it); the
 * snapshot's own copy is the fallback for a payload that lacks it, and
 * NOVA_POSHTA — what every order was before the methods existed — the last.
 */
export function orderDeliveryMethod(
  order: Pick<OrderEntity, "deliveryMethod" | "shippingAddress">,
): OrderEntityDeliveryMethod {
  return (order.deliveryMethod ??
    order.shippingAddress?.deliveryMethod ??
    "NOVA_POSHTA") as OrderEntityDeliveryMethod;
}

/** «Нова Пошта», «Самовивіз», «Курʼєр», «Інша доставка». */
export function deliveryMethodLabel(method: string): string {
  return (
    (dict.orders.deliveryMethodLabels as Record<string, string>)[method] ??
    method
  );
}

/**
 * True when the booked shipping cost is a placeholder the operator will
 * replace — an OTHER order still at 0. Read from the method as well as the
 * snapshot flag: a phone order carries no `shippingCostPending` (TASK-1021),
 * only its method.
 *
 * A booked non-zero cost always wins, whatever the method or the flag — the
 * API's own rule (`isShippingCostPending` in `public-order.entity.ts`, applied
 * by the buyer's order page and the confirmation letter too). Otherwise an
 * OTHER order quoted at 90 ₴ read «не розрахована» here while «Разом» already
 * included the 90 ₴, and the buyer's page showed 90 ₴ for the same order.
 *
 * A Nova Poshta order at 0 with no flag is NOT pending — the buyer pays the
 * carrier at the branch (owner decision B-13); since TASK-2054 the API agrees.
 * See {@link npPaidAtBranch}.
 *
 * TASK-1019: a snapshot that names its method was built by the server's
 * snapshot builder, which sets the flag exactly while the cost is still to be
 * agreed — so there the flag alone decides, and an OTHER the operator agreed
 * to deliver for free (0, no flag) is a quote, not a gap. Only a legacy phone
 * order, whose snapshot has no method, is still read off the method.
 */
export function isShippingCostPending(
  order: Pick<
    OrderEntity,
    "deliveryMethod" | "shippingAddress" | "shippingCost"
  >,
): boolean {
  if (Number(order.shippingCost) !== 0) return false;
  if (order.shippingAddress?.deliveryMethod) {
    return order.shippingAddress.shippingCostPending === true;
  }
  return (
    orderDeliveryMethod(order) === "OTHER" ||
    order.shippingAddress?.shippingCostPending === true
  );
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/**
 * A Nova Poshta order booked at 0 (TASK-2054, owner decision B-13): the
 * recipient pays the carrier at the branch at NP's tariff, so nothing of it is
 * in «Разом» and the cash-on-delivery is the goods alone. `estimate` is the
 * reference the checkout kept ("95.00"), null when there was none. Null for any
 * other method, and for a legacy NP order whose estimate is in the total.
 */
export function npPaidAtBranch(
  order: Pick<
    OrderEntity,
    "deliveryMethod" | "shippingAddress" | "shippingCost"
  >,
): { estimate: string | null } | null {
  if (orderDeliveryMethod(order) !== "NOVA_POSHTA") return null;
  if (Number(order.shippingCost) !== 0) return null;
  return { estimate: text(order.shippingAddress?.npShippingEstimate) ?? null };
}

/** The snapshot's fields as trimmed strings, absent ones as `undefined`. */
export function deliverySnapshot(address: OrderShippingAddressEntity | null) {
  const a = address ?? ({} as Partial<OrderShippingAddressEntity>);
  return {
    firstName: text(a.firstName),
    lastName: text(a.lastName),
    phone: text(a.phone),
    city: text(a.city),
    address1: text(a.address1),
    address2: text(a.address2),
    npWarehouseName: text(a.npWarehouseName),
    pickupPointName: text(a.pickupPointName),
    pickupPointAddress: text(a.pickupPointAddress),
    pickupPointHours: text(a.pickupPointHours),
    pickupPointPhone: text(a.pickupPointPhone),
    // TASK-1979: the card links the point on a map.
    pickupPointMapUrl: text(a.pickupPointMapUrl),
  };
}
