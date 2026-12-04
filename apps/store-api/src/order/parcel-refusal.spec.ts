import { OrderStatus } from '@prisma/client';
import { parcelRefusalDenial } from './parcel-refusal';

describe('parcelRefusalDenial (TASK-2050)', () => {
  it('allows a shipped order — the parcel is with the carrier', () => {
    expect(parcelRefusalDenial({ status: OrderStatus.SHIPPED })).toBeNull();
  });

  it('refuses a delivered order — the buyer took the parcel, that is a return', () => {
    expect(parcelRefusalDenial({ status: OrderStatus.DELIVERED })).toBe('NOT_SHIPPED');
  });

  it.each([
    OrderStatus.PENDING,
    OrderStatus.CONFIRMED,
    OrderStatus.PROCESSING,
    OrderStatus.CANCELLED,
    OrderStatus.REFUNDED,
  ])('refuses an order that is %s — nothing is at the pickup point', (status) => {
    expect(parcelRefusalDenial({ status })).toBe('NOT_SHIPPED');
  });
});
