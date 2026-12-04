import { ApiProperty } from '@nestjs/swagger';
import { ProductImageEntity } from './product-image.entity';
import { ProductBrandEntity } from './product-brand.entity';
import { ProductCompatibleDeviceEntity } from './product-compatible-device.entity';
import { ProductSpecEntity } from './product-spec.entity';
import { mapSharedProductFields, type ProductSource } from './product-source';

/**
 * Domain entity representing a product.
 *
 * This is a clean domain entity — not a Prisma model.
 * It is returned by ProductService methods and contains only
 * the data that should be exposed to the client.
 *
 * Decimal fields (price, compareAtPrice) are converted to strings
 * to avoid floating-point precision issues in JSON serialization.
 * Relation fields (variants, images, reviews, orderItems, cartItems)
 * are EXCLUDED from the base entity.
 */
export class ProductEntity {
  @ApiProperty({
    description: 'Product unique identifier',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  id!: string;

  @ApiProperty({ description: 'Product name', example: 'iPhone 15 Pro Case — Clear MagSafe' })
  name!: string;

  @ApiProperty({ description: 'URL-friendly slug', example: 'iphone-15-pro-case-clear-magsafe' })
  slug!: string;

  @ApiProperty({
    description: 'Product description (markdown)',
    example: 'Premium clear case...',
    type: String,
    nullable: true,
    required: false,
  })
  description!: string | null;

  @ApiProperty({
    description: 'Product price as string (avoids float precision)',
    example: '29.99',
  })
  price!: string;

  @ApiProperty({
    description: 'Original price for discount display',
    example: '39.99',
    type: String,
    nullable: true,
    required: false,
  })
  compareAtPrice!: string | null;

  @ApiProperty({
    description: 'Stock Keeping Unit',
    example: 'IP15-PRO-CASE-CLR',
    type: String,
    nullable: true,
    required: false,
  })
  sku!: string | null;

  @ApiProperty({
    description: 'Available (free-to-sell) stock quantity for this position',
    example: 150,
  })
  stock!: number;

  @ApiProperty({
    description:
      'Reserved quantity — units tied up in unshipped (PENDING/CONFIRMED/PROCESSING) ' +
      'orders, derived on read (TASK-254). Admin-only informational figure; `stock` ' +
      'already had these units subtracted at order creation. Optional on the input, ' +
      'always present on the output (defaults to 0 on mutation-echo reads).',
    example: 5,
  })
  reservedQty!: number;

  @ApiProperty({
    description:
      'Physical on-shelf quantity = stock + reservedQty (derived arithmetic, TASK-254). ' +
      'Admin-only informational figure. Always present on the output.',
    example: 155,
  })
  physicalQty!: number;

  @ApiProperty({
    description: 'Category ID the product belongs to',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  categoryId!: string;

  @ApiProperty({
    description: 'Group this position belongs to (siblings share a group), or null when standalone',
    example: '550e8400-e29b-41d4-a716-446655440000',
    type: String,
    nullable: true,
    required: false,
  })
  groupId!: string | null;

  @ApiProperty({
    description: 'Manufacturer / brand summary, or null when the product has no brand',
    type: ProductBrandEntity,
    nullable: true,
    required: false,
  })
  brand!: ProductBrandEntity | null;

  @ApiProperty({
    description: 'Attribute values for this position within its group (keyed by group axis names)',
    example: { color: 'blue', pack: 'single' },
    // TASK-304: @nestjs/swagger 11 dropped the 'object' string literal from

    // ApiPropertyOptions['type']; the Object constructor emits the identical

    // "type": "object" in the OpenAPI schema.

    type: Object,
    additionalProperties: true,
    required: false,
  })
  attributes!: Record<string, string>;

  @ApiProperty({ description: 'Sort order of this position within its group', example: 0 })
  positionOrder!: number;

  @ApiProperty({ description: 'Whether the product is active', example: true })
  isActive!: boolean;

  @ApiProperty({
    description: 'SEO meta title override (falls back to name when empty)',
    example: 'iPhone 15 Pro Clear MagSafe Case | Store',
    type: String,
    nullable: true,
    required: false,
  })
  metaTitle!: string | null;

  @ApiProperty({
    description: 'SEO meta description override (falls back to the product description when empty)',
    example: 'Shop the clear MagSafe-compatible case for iPhone 15 Pro.',
    type: String,
    nullable: true,
    required: false,
  })
  metaDescription!: string | null;

  @ApiProperty({
    description:
      'Internal content tags (TASK-437). NOT rendered as `<meta name="keywords">` — see ' +
      'IsKeywordsField. Empty array when the admin set none.',
    example: ['magsafe', 'ударостійкий'],
    type: [String],
    // Optional in the CONTRACT, never absent from a response: the column
    // defaults to [] and every fromPrisma falls back to []. Marked optional so a
    // client that never renders tags (the storefront must not) is not forced to
    // restate them in every fixture — the same convention the meta fields above
    // already follow (TASK-437).
    required: false,
  })
  keywords!: string[];

  @ApiProperty({
    description:
      'Open Graph image chosen for this product; wins over its first photo and over the ' +
      'global default (TASK-437). Null = use the automatic chain.',
    example: 'http://localhost:3001/uploads/content/iphone-15-case-og.webp',
    type: String,
    nullable: true,
    required: false,
  })
  ogImage!: string | null;

  @ApiProperty({ description: 'Creation timestamp', example: '2024-01-01T00:00:00.000Z' })
  createdAt!: Date;

  @ApiProperty({ description: 'Last update timestamp', example: '2024-01-01T00:00:00.000Z' })
  updatedAt!: Date;

  @ApiProperty({
    description: 'Average approved-review rating (1–5), or null when there are no reviews',
    example: 4.5,
    type: Number,
    nullable: true,
  })
  ratingAverage!: number | null;

  @ApiProperty({
    description: 'Number of approved reviews this product has',
    example: 128,
  })
  ratingCount!: number;

  @ApiProperty({
    description:
      'Primary (cover) image for list/card rendering, or null when the product has no images',
    type: ProductImageEntity,
    nullable: true,
    required: false,
  })
  primaryImage?: ProductImageEntity | null;

  @ApiProperty({
    description: 'Device models this position is compatible with (TASK-190)',
    type: [ProductCompatibleDeviceEntity],
    required: false,
  })
  compatibleDeviceModels!: ProductCompatibleDeviceEntity[];

  @ApiProperty({
    description: 'Structured specifications (TASK-191). Empty unless the caller hydrated them.',
    type: [ProductSpecEntity],
  })
  specs!: ProductSpecEntity[];

  @ApiProperty({
    description: 'The isFilterable subset of specs (capped) — PDP highlights strip.',
    type: [ProductSpecEntity],
  })
  highlights!: ProductSpecEntity[];

  // ─── Section tokens (TASK-2537) ────────────────────────────────────────────
  // The edit page saves the main form and the specs / compat sections as separate
  // requests, each guarded by its OWN token: `updatedAt` for the main form, these
  // for the lists. A section write never moves another section's token. Present on
  // the admin read and on the echoes of the writes that touch them; absent on the
  // other admin echoes (activate, delete, …), which do not load the lists.

  @ApiProperty({
    description:
      'The version of the structured-spec values (sha256 over the stored rows). Send it back ' +
      'as `expectedVersion` to `PUT /products/:id/specs`; if the specs changed since, that ' +
      'write is refused with 409 STALE_WRITE. Present on `GET /products/admin/:id`, on create ' +
      'and on the main and specs saves.',
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    pattern: '^[a-f0-9]{64}$',
    required: false,
  })
  specsVersion?: string;

  @ApiProperty({
    description:
      'The version of this position’s device-compatibility set (sha256 over the model ids). ' +
      'Send it back as `expectedVersion` to `PUT /products/:id/device-compat`; if the set ' +
      'changed since, that write is refused with 409 STALE_WRITE. Present on ' +
      '`GET /products/admin/:id`, on create and on the main and compat saves.',
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    pattern: '^[a-f0-9]{64}$',
    required: false,
  })
  deviceCompatVersion?: string;

  @ApiProperty({
    description:
      'The version of the compatibility of the WHOLE group (every live position and its set). ' +
      'Send it back as `expectedVersion` to `PUT /products/group/:groupId/device-compat`; if ' +
      'any position’s set, or the group’s membership, changed since, that write is refused ' +
      'with 409 STALE_WRITE. Null for a product with no group. Present where ' +
      '`deviceCompatVersion` is.',
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    pattern: '^[a-f0-9]{64}$',
    nullable: true,
    required: false,
    type: String,
  })
  groupDeviceCompatVersion?: string | null;

  /**
   * Create a ProductEntity from a Prisma Product model.
   * Converts Decimal fields to strings and strips out relation fields.
   *
   * `ratingAverage` / `ratingCount` are optional: list and detail queries
   * enrich the product with review aggregates, while admin/mutation paths
   * (create, update, findById) omit them and default to "no reviews".
   *
   * `reservedQty` is REQUIRED (TASK-408). It used to be optional and default to
   * 0, which made every mutation echo (create / update / activate / deactivate /
   * delete / device-compat / specs) report `physicalQty === stock` — and
   * `physicalQty` is exactly the number the admin form labels «фізично на
   * складі», so a product with units tied up in unshipped orders reported its
   * physical stock as its free stock right after every save. That is not
   * "self-healing on the next read": the operator read the wrong number at the
   * one moment they were looking at it. A required input is the guard — a new
   * mutation path cannot silently re-introduce the bug, it has to pass the
   * aggregate (`ProductRepository.getReservedQtyByProductId`) or fail to compile.
   */
  static fromPrisma(product: ProductSource & { reservedQty: number }): ProductEntity {
    const entity = Object.assign(new ProductEntity(), mapSharedProductFields(product));
    entity.stock = product.stock;
    entity.reservedQty = product.reservedQty;
    entity.physicalQty = entity.stock + entity.reservedQty;
    return entity;
  }
}
