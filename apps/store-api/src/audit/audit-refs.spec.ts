import { collectRefIds, fieldRefType, ownRefType } from './audit-refs';

/**
 * Which ids of an audit row name a record the admin can show by name (TASK-2534).
 * The map is the whole contract: an id it does not claim stays a technical detail
 * in the panel, so a wrong claim (an image id read as a product) is worse than a
 * missing one — it would print «видалено» next to a record that exists.
 */
const P1 = '0b9d2f4e-1c2a-4b3d-9e8f-123456789abc';
const P2 = '7a1c0e2d-3b4a-4c5d-8e9f-abcdef012345';
const G1 = '3f2e9a10-55b1-4c6d-9e0f-1234567890ab';
const C1 = 'c0ffee00-1111-4222-8333-444455556666';
const U1 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

const row = (action: string, diff: unknown, entityId: string | null = null) => ({
  action,
  entityType: action.split('.')[0],
  entityId,
  diff,
});

describe('audit refs (TASK-2534)', () => {
  it('reads a bulk «У групу…»: ids are products, groupId is a product group', () => {
    const refs = collectRefIds(
      row('product.setGroupMany', { ids: { to: [P1, P2] }, groupId: { to: G1 } }),
    );

    expect(refs).toEqual([
      { type: 'product', id: P1 },
      { type: 'product', id: P2 },
      { type: 'productGroup', id: G1 },
    ]);
  });

  it('takes the type of `ids` from the first half of the action', () => {
    expect(fieldRefType('category.setStatusMany', 'ids')).toBe('category');
    expect(fieldRefType('product.setColorMany', 'ids')).toBe('product');
    // Reviews and messages have no name to show — their ids stay technical.
    expect(fieldRefType('review.moderateMany', 'ids')).toBeNull();
    expect(fieldRefType('contact.updateStatusMany', 'ids')).toBeNull();
  });

  it('reads `categoryId` of a blog post as a BLOG category, everywhere else as a catalogue one', () => {
    expect(fieldRefType('blog.update', 'categoryId')).toBe('blogCategory');
    expect(fieldRefType('product.update', 'categoryId')).toBe('category');
    expect(fieldRefType('carousel.create', 'categoryId')).toBe('category');
  });

  it('skips an array the sanitiser already folded into "[N items]"', () => {
    const refs = collectRefIds(
      row('product.setGroupMany', { ids: { to: '[120 items]' }, groupId: { to: G1 } }),
    );

    expect(refs).toEqual([{ type: 'productGroup', id: G1 }]);
  });

  it('walks nested items: carousel items, skipped products, a new parent category', () => {
    expect(
      collectRefIds(
        row(
          'carousel.setItems',
          { items: { to: [{ productId: P1, position: 0 }, { productId: P2 }] } },
          C1,
        ),
      ),
    ).toEqual([
      { type: 'carousel', id: C1 },
      { type: 'product', id: P1 },
      { type: 'product', id: P2 },
    ]);

    expect(
      collectRefIds(
        row('product.setStatusMany', {
          ids: { to: [P1] },
          isActive: { to: true },
          skipped: { to: [{ id: P2, blockers: 'price' }] },
        }),
      ),
    ).toEqual([
      { type: 'product', id: P1 },
      { type: 'product', id: P2 },
    ]);

    expect(
      collectRefIds(
        row('category.delete', { moveToNew: { to: { name: 'Нова', parentId: C1 } } }, C1),
      ),
    ).toEqual([{ type: 'category', id: C1 }]);
  });

  it('reads both halves of an own-audit pair and a plain value', () => {
    const refs = collectRefIds({
      action: 'permissionTemplate.apply',
      entityType: 'permissionTemplate',
      entityId: G1,
      diff: { targetUserId: U1, permissions: { from: [], to: ['orders:read'] } },
    });

    // The template itself has no lookup; the person it was applied to does.
    expect(refs).toEqual([{ type: 'staff', id: U1 }]);
  });

  it('never claims technical ids: reorder lists, version tokens, media, payments', () => {
    const refs = collectRefIds(
      row('category.reorder', {
        groups: { to: [{ parentId: C1, orderedIds: [C1] }] },
        expectedIds: { to: [C1] },
      }),
    );
    expect(refs).toEqual([]);

    expect(fieldRefType('productImage.attach', 'mediaAssetId')).toBeNull();
    expect(fieldRefType('order.recordPayout', 'paymentId')).toBeNull();
    expect(fieldRefType('order.recordPayout', 'returnId')).toBe('return');
  });

  it('ignores values that are not uuids', () => {
    expect(collectRefIds(row('product.update', { categoryId: { to: 'phones' } }, null))).toEqual(
      [],
    );
  });

  it('lists each id once per type', () => {
    const refs = collectRefIds(
      row('device.bulkUpdateCompat', {
        productIds: { to: [P1, P1] },
        deviceModelIds: { to: [P2] },
      }),
    );

    expect(refs).toEqual([
      { type: 'product', id: P1 },
      { type: 'deviceModel', id: P2 },
    ]);
  });

  describe('the row’s own entity', () => {
    it.each([
      ['product.update', 'product', 'product'],
      ['productGroup.update', 'productGroup', 'productGroup'],
      ['staff.updatePermissions', 'staff', 'staff'],
      ['user.changeEmail', 'user', 'user'],
      ['pickupPoints.update', 'pickupPoints', 'pickupPoint'],
      ['blog.update', 'blog', 'blogPost'],
      ['blog.updateCategory', 'blog', 'blogCategory'],
      ['device.updateModel', 'device', 'deviceModel'],
      ['device.createBrand', 'device', 'deviceBrand'],
      // `PATCH /addon-services/templates/category/:categoryId` keys the row by the category.
      ['addonService.setCategoryTemplate', 'addonService', 'category'],
      ['addonService.setProductDelta', 'addonService', 'product'],
      ['attributeDefinition.reorder', 'attributeDefinition', 'category'],
    ])('%s → %s row → %s', (action, entityType, expected) => {
      expect(ownRefType(action, entityType)).toBe(expected);
    });

    it.each([
      // The id of an image row is the product's on most routes and the image's on
      // upload — ambiguous, so it is not looked up at all.
      ['productImage.upload', 'productImage'],
      ['product.updateGroupDeviceCompat', 'product'],
      ['review.reply', 'review'],
      ['seoSettings.update', 'seoSettings'],
    ])('%s is not looked up', (action, entityType) => {
      expect(ownRefType(action, entityType)).toBeNull();
    });

    it('comes first and is not repeated by the diff', () => {
      const refs = collectRefIds(
        row('product.update', { name: { to: 'Чохол' }, groupId: { to: G1 } }, P1),
      );

      expect(refs).toEqual([
        { type: 'product', id: P1 },
        { type: 'productGroup', id: G1 },
      ]);
    });
  });
});
