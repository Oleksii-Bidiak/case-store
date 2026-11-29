import { PERM, type PermissionKey } from "@/entities/permission";

/** `useAuth().can` — passed in so the model stays a pure function. */
export type CanFn = (permission: string) => boolean;

interface RefLink {
  href: (id: string) => string;
  /** The permission that opens the page — no link without it. */
  permission: PermissionKey;
}

/**
 * Where a referenced record lives in the panel, by the API's `AuditRefType`
 * (TASK-2534). A type without a page of its own (a characteristic, a pickup
 * point) is named, not linked.
 *
 * Every link is gated by the read permission of its TARGET: the log itself is
 * owner/admin-only today (`audit:read` is non-grantable), but the sentence and
 * the table render in other places too, and a link to a page that answers «немає
 * доступу» is worse than plain text.
 */
const REF_LINKS: Record<string, RefLink | undefined> = {
  product: { href: (id) => `/products/${id}`, permission: PERM.productsRead },
  productGroup: {
    href: (id) => `/product-groups/${id}/edit`,
    permission: PERM.productsRead,
  },
  category: {
    href: (id) => `/categories/${id}/edit`,
    permission: PERM.categoriesRead,
  },
  brand: { href: (id) => `/brands/${id}/edit`, permission: PERM.brandsRead },
  blogCategory: {
    href: (id) => `/blog/categories/${id}/edit`,
    permission: PERM.blogRead,
  },
  blogPost: { href: (id) => `/blog/${id}/edit`, permission: PERM.blogRead },
  banner: { href: (id) => `/banners/${id}/edit`, permission: PERM.bannersRead },
  deviceModel: {
    href: (id) => `/devices/models/${id}/edit`,
    permission: PERM.devicesRead,
  },
  deviceBrand: {
    href: (id) => `/devices/brands/${id}/edit`,
    permission: PERM.devicesRead,
  },
  addonService: {
    href: (id) => `/addon-services/${id}/edit`,
    permission: PERM.addonsRead,
  },
  carousel: {
    href: (id) => `/carousels/${id}/edit`,
    permission: PERM.carouselsRead,
  },
  user: { href: (id) => `/users/${id}`, permission: PERM.customersRead },
  staff: { href: (id) => `/staff/${id}`, permission: PERM.staffRead },
  order: { href: (id) => `/orders/${id}`, permission: PERM.ordersRead },
  return: { href: (id) => `/returns/${id}`, permission: PERM.returnsRead },
  discount: {
    href: (id) => `/discounts/${id}/edit`,
    permission: PERM.discountsRead,
  },
};

/**
 * The ref type an entry's OWN `entityType` names, for an entry the API sent no
 * ref for (a return, or an older API) — only where the audit `entityId` is that
 * record's id (see `resolveEntityId` in store-api).
 */
const ENTITY_REF_TYPES: Record<string, string | undefined> = {
  order: "order",
  return: "return",
  product: "product",
  staff: "staff",
  user: "user",
  category: "category",
  brand: "brand",
  discount: "discount",
  blog: "blogPost",
  banner: "banner",
};

export function refTypeOfEntity(entityType: string): string | undefined {
  return ENTITY_REF_TYPES[entityType];
}

/** The link to a live record of `type`, when the viewer may open it. */
export function refHref(
  type: string,
  id: string,
  can: CanFn,
): string | undefined {
  const link = REF_LINKS[type];
  return link && can(link.permission) ? link.href(id) : undefined;
}
