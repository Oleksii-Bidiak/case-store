import { DeliveryMethod } from '@prisma/client';
import { buildDeliverySnapshot } from './delivery-snapshot';

/**
 * TASK-2054 (owner decision B-13): the Nova Poshta estimate is a reference for
 * the buyer — «≈ X ₴, оплата у відділенні» — never money the shop collects. It
 * lives in the snapshot, and only on a Nova Poshta snapshot.
 */
describe('buildDeliverySnapshot — Nova Poshta estimate (TASK-2054)', () => {
  const address = {
    firstName: 'Олена',
    lastName: 'Коваль',
    address1: 'Відділення №12',
    city: 'Київ',
    phone: '380501112233',
    npCityRef: 'city-ref-1',
    npWarehouseRef: 'wh-ref-1',
  };

  it('writes the estimate into a Nova Poshta snapshot', () => {
    expect(
      buildDeliverySnapshot(address, DeliveryMethod.NOVA_POSHTA, { npShippingEstimate: '95.00' }),
    ).toEqual({
      ...address,
      deliveryMethod: 'NOVA_POSHTA',
      carrier: 'NOVA_POSHTA',
      npShippingEstimate: '95.00',
    });
  });

  it('writes no key when there is no estimate', () => {
    const snapshot = buildDeliverySnapshot(address, DeliveryMethod.NOVA_POSHTA, {
      npShippingEstimate: undefined,
    });

    expect(snapshot).not.toHaveProperty('npShippingEstimate');
  });

  // MX review of TASK-2054: a zero estimate is no estimate — the snapshot is the
  // one place every reader (card, storefront, mail) takes it from.
  it.each(['0.00', '0', '-5.00', 'abc'])('writes no key for an estimate of %s', (estimate) => {
    const snapshot = buildDeliverySnapshot(address, DeliveryMethod.NOVA_POSHTA, {
      npShippingEstimate: estimate,
    });

    expect(snapshot).not.toHaveProperty('npShippingEstimate');
  });

  it('drops a stale estimate on a rebuild that does not pass one', () => {
    const stale = { ...address, npShippingEstimate: '60.00' };

    expect(buildDeliverySnapshot(stale, DeliveryMethod.NOVA_POSHTA)).not.toHaveProperty(
      'npShippingEstimate',
    );
  });

  it.each([DeliveryMethod.COURIER, DeliveryMethod.OTHER, DeliveryMethod.PICKUP])(
    'never carries the estimate onto a %s snapshot',
    (method) => {
      const snapshot = buildDeliverySnapshot({ ...address, npShippingEstimate: '60.00' }, method, {
        npShippingEstimate: '95.00',
      });

      expect(snapshot).not.toHaveProperty('npShippingEstimate');
    },
  );
});
