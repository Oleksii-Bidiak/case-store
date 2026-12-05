// Order Module — public API
export { OrderModule } from './order.module';
export { OrderService } from './order.service';
export { OrderEntity, OrderItemEntity } from './entities';
// TASK-332: the transition table is part of this module's public contract. The
// admin UI and the payment module both need to reason about what an order may do
// next, and both must consult THIS table rather than re-deriving one of their own
// — a second copy of the rules is a second set of rules.
export {
  ORDER_TRANSITIONS,
  allowedTransitions,
  canTransition,
  // TASK-431: the payment table is public for the same reason — the payment
  // module writes `paymentStatus` too, and a second copy of these rules would be
  // a second set of rules.
  PAYMENT_TRANSITIONS,
  canTransitionPayment,
} from './order-state-machine';
// TASK-643: the delivery × payment matrix is public for the same reason as the
// transition tables — the delivery module serves it to the storefront, and a
// second copy of the rule would be a second rule.
export {
  DELIVERY_PAYMENT_MATRIX,
  allowedPaymentMethods,
  isPaymentAllowedForDelivery,
} from './delivery-payment-matrix';
export { flatShippingCost, isCourierFree, resolveDeliveryMethod } from './shipping-cost';
// R2 A3: the seam a LIQPAY_REFUND payout reaches the payment module through.
export {
  PROVIDER_REFUND_PORT,
  type LedgerRefundRequest,
  type ProviderRefundPort,
} from './provider-refund.port';
export type { FlatPricedDeliveryMethod, FlatShippingInput } from './shipping-cost';
export {
  OrderErrorCode,
  DeliveryOrderErrorCode,
  deliveryPaymentNotAllowedError,
  moneyRefundExceedsPaidError,
  // TASK-2442: the filter passes `lines` through for this class only.
  CheckoutLineErrorCode,
  OrderLinesRefusedException,
  // TASK-2375: the filter passes `balanceChange` through for this class only.
  OrderBalanceChangeUnconfirmedException,
} from './order.errors';
// Statuses whose stock is still in the warehouse — the product module derives
// reserved quantities from the same set the auto-restock guard uses (TASK-254).
export { PRE_SHIPMENT_STATUSES } from './order.constants';
export { CreateOrderDto, UpdateOrderStatusDto, OrderListQueryDto, AddressDto } from './dto';
// The public order-number format — the per-number lookup throttle keys on it.
export {
  ORDER_NUMBER_PATTERN,
  normalizeOrderNumber,
  parseOrderNumber,
  type ParsedOrderNumber,
} from './dto/order-lookup.dto';
export type {
  OrderWithItems,
  OrderItemRow,
  CreateOrderParams,
  DeliveryCarrier,
  ShippingAddressData,
  ProviderRefundRequest,
  ProviderRefundRequestInput,
} from './order.types';
