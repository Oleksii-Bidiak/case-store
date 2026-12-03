import { z } from "zod";
import type { CreateProductDto, UpdateProductDto } from "@/entities/product";
import { dict } from "@/shared/config";
import { SLUG_PATTERN } from "@/shared/lib/slug";
import { ogImageField, seoTextFields } from "@/shared/lib/seo-fields-schema";
import {
  KEYWORDS_MAX_COUNT,
  KEYWORD_MAX_LENGTH,
  parseKeywords,
} from "@/shared/lib/seo";
import { UUID_PATTERN } from "@/shared/lib/uuid";
import { parseKop } from "@/shared/lib/money-kop";

const e = dict.productForm.errors;
const seoErrors = dict.seoFields.errors;

/**
 * The DTO's `@MaxLength` caps (`apps/store-api/src/product/dto/create-product
 * .dto.ts`; `description` is its `MAX_DESCRIPTION_LENGTH` from
 * `product.constants.ts`; `ogImage` is `OG_IMAGE_MAX_LENGTH` of
 * `IsOgImageField` in `apps/store-api/src/common/validators/seo-fields
 * .decorator.ts`) — the schema's `.max()` and the inputs' `maxLength` both read
 * them (TASK-1984, forms Rule 5d).
 */
export const PRODUCT_LIMITS = {
  name: 255,
  slug: 255,
  description: 20_000,
  sku: 50,
  ogImage: 2048,
} as const;

/** `@Min(0.01)` on `price` / `compareAtPrice` (create-product.dto.ts), in kopecks. */
const MIN_PRICE_KOP = 1;

/** Whole kopecks → the hryvnia amount the DTO takes (`499.9`), no float drift. */
const kopToAmount = (kop: number) => Number((kop / 100).toFixed(2));

/**
 * Is this rich-text value visually empty? Tiptap serializes a cleared document
 * as `<p></p>`, which is 7 non-blank characters that render as nothing. Without
 * this check a description the admin never typed would be persisted as markup,
 * and the storefront — which decides between the HTML and legacy plain-text
 * renderer by looking for tags — would draw an empty paragraph instead of its
 * "no description" state. Mirrors the same test in `RichTextPreview`.
 */
function isBlankRichText(html: string): boolean {
  return !html.replace(/<[^>]*>/g, "").trim();
}

/**
 * Validation schema for the admin product form.
 *
 * Form fields are bound to text inputs, so every numeric field is modelled as a
 * string on the INPUT side and transformed to a number on the OUTPUT side. This
 * keeps `react-hook-form` registration friction-free (inputs hold strings) while
 * `onSubmit` receives properly typed numbers.
 *
 *   - `ProductFormInput`  = `z.input`  — the shape the form fields hold.
 *   - `ProductFormValues` = `z.output` — the parsed values passed to `onSubmit`.
 */
export const productSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, e.nameRequired)
    .max(PRODUCT_LIMITS.name, e.nameMax),

  slug: z
    .string()
    .trim()
    .max(PRODUCT_LIMITS.slug, e.slugMax)
    .regex(SLUG_PATTERN, dict.seoFields.errors.slugPattern)
    .optional()
    .or(z.literal("")),

  // Rich-text HTML since TASK-361. The cap counts MARKUP as well as prose and
  // mirrors the API's MAX_DESCRIPTION_LENGTH — keep the two in step.
  description: z
    .string()
    .trim()
    .max(PRODUCT_LIMITS.description, e.descriptionMax)
    .optional()
    .or(z.literal("")),

  // TASK-1984 (forms Rule 5e): parsed by the money helper, never `Number(x)`
  // alone — «Infinity» and «1e3» are refused here instead of by the API's
  // `@IsNumber()`. The bound is the DTO's `@Min(0.01)` (create/update-product
  // .dto.ts). Stricter on purpose (Rule 5f): at most two decimals (the column is
  // money, a third decimal would be rounded away silently) and `parseKop`'s
  // int4-kopeck ceiling (~21.4 M ₴), far above any product price.
  price: z
    .string()
    .trim()
    .min(1, e.priceRequired)
    .refine((v) => parseKop(v) !== null, e.priceNumber)
    .refine((v) => (parseKop(v) ?? 0) >= MIN_PRICE_KOP, e.pricePositive)
    .transform((v) => kopToAmount(parseKop(v) ?? 0)),

  compareAtPrice: z
    .string()
    .trim()
    .optional()
    .refine(
      (v) => v === undefined || v === "" || parseKop(v) !== null,
      e.compareNumber,
    )
    .refine(
      (v) => v === undefined || v === "" || (parseKop(v) ?? 0) >= MIN_PRICE_KOP,
      e.comparePositive,
    )
    .transform((v) =>
      v === undefined || v === "" ? undefined : kopToAmount(parseKop(v) ?? 0),
    ),

  sku: z
    .string()
    .trim()
    .max(PRODUCT_LIMITS.sku, e.skuMax)
    .optional()
    .or(z.literal("")),

  stock: z
    .string()
    .trim()
    .optional()
    .refine((v) => v === undefined || v === "" || /^\d+$/.test(v), e.stockInt)
    .transform((v) => (v === undefined || v === "" ? 0 : Number(v))),

  // Shape only, like groupId/brandId below and the API's @IsUUID('loose'): the
  // category was read off the database, never typed (TASK-808).
  categoryId: z.string().regex(UUID_PATTERN, e.categoryRequired),

  // "" represents "no group" — mapped to undefined in the DTO.
  groupId: z
    .string()
    .optional()
    .refine(
      (v) => v === undefined || v === "" || UUID_PATTERN.test(v),
      e.groupInvalid,
    ),

  // "" represents "no brand" — mapped to undefined in the DTO (TASK-189).
  brandId: z
    .string()
    .optional()
    .refine(
      (v) => v === undefined || v === "" || UUID_PATTERN.test(v),
      e.brandInvalid,
    ),

  positionOrder: z
    .string()
    .trim()
    .optional()
    .refine(
      (v) => v === undefined || v === "" || /^\d+$/.test(v),
      e.positionInt,
    )
    .transform((v) => (v === undefined || v === "" ? 0 : Number(v))),

  // Key-value attribute pairs (e.g. color/blue). Blank keys are dropped on map.
  attributes: z
    .array(z.object({ key: z.string().trim(), value: z.string().trim() }))
    .optional(),

  // No `isActive` field (TASK-361). Product visibility is not a form field any
  // more — `ProductPublishPanel` owns it through the activate/deactivate
  // endpoints, so a stale checkbox can never unpublish a product on save.

  // SEO overrides (TASK-241). Optional free text; blank is dropped on map so the
  // storefront PDP falls back to the auto-derived title/description (resolveSeo).
  ...seoTextFields(),

  // TASK-437 — internal tags, bound as one comma-separated text field and
  // validated on the PARSED list, so "a, , a" is one tag rather than three.
  keywords: z
    .string()
    .optional()
    .refine(
      (raw) => parseKeywords(raw).length <= KEYWORDS_MAX_COUNT,
      seoErrors.keywordsCount(KEYWORDS_MAX_COUNT),
    )
    .refine(
      (raw) => parseKeywords(raw).every((k) => k.length <= KEYWORD_MAX_LENGTH),
      seoErrors.keywordLength(KEYWORD_MAX_LENGTH),
    ),

  // `ogImageField` checks the URL rule only; the cap is the DTO's
  // `IsOgImageField` → `@MaxLength(OG_IMAGE_MAX_LENGTH)` (Rule 5d).
  ogImage: ogImageField().refine(
    (value) => value === undefined || value.length <= PRODUCT_LIMITS.ogImage,
    seoErrors.ogImageMax(PRODUCT_LIMITS.ogImage),
  ),
});

export type ProductFormInput = z.input<typeof productSchema>;
export type ProductFormValues = z.output<typeof productSchema>;

/**
 * The update payload without its lock token: the page adds
 * `expectedUpdatedAt` from the form's stale-write guard (TASK-2537).
 */
export type ProductUpdateFields = Omit<UpdateProductDto, "expectedUpdatedAt">;

/**
 * Map parsed form values to a create/update payload, dropping blank optional
 * strings so the backend treats them as "not provided" (e.g. an empty slug is
 * auto-generated rather than failing the slug-format validator).
 *
 * SEO-override handling differs by mode (mirrors `categoryFormValuesToDto`):
 * - CREATE (`isUpdate` false): blank `metaTitle`/`metaDescription` → `undefined`
 *   (omitted; backend leaves the column unset).
 * - UPDATE (`isUpdate` true): blank → `null` (explicit clear). With `undefined`
 *   Prisma would treat the field as "no change", so a once-set override could
 *   never be blanked back to the auto-derived value (TASK-245).
 *
 * Stock (TASK-2704): CREATE always sends it. UPDATE sends it only with
 * `expectedStock` — the stock the form loaded — and leaves it out otherwise: a
 * sale or a return moves the stock without moving the product's version, so a
 * save that re-sent the stock it loaded would put a sold unit back on sale.
 */
export function productFormValuesToDto(
  values: ProductFormValues,
): CreateProductDto;
export function productFormValuesToDto(
  values: ProductFormValues,
  options: { isUpdate: true; expectedStock?: number },
): ProductUpdateFields;
export function productFormValuesToDto(
  values: ProductFormValues,
  options: { isUpdate?: boolean; expectedStock?: number } = {},
): CreateProductDto | ProductUpdateFields {
  const slug = values.slug?.trim();
  const description = values.description?.trim();
  const hasDescription = Boolean(description) && !isBlankRichText(description!);
  const sku = values.sku?.trim();
  const groupId = values.groupId?.trim();
  const brandId = values.brandId?.trim();
  const metaTitle = values.metaTitle?.trim();
  const metaDescription = values.metaDescription?.trim();
  const ogImage = values.ogImage?.trim();

  // Collapse the key-value pairs into an attribute object, dropping blank keys
  // and de-duplicating on key (last value wins).
  const attributes: Record<string, string> = {};
  for (const pair of values.attributes ?? []) {
    const key = pair.key.trim();
    if (key) {
      attributes[key] = pair.value.trim();
    }
  }

  return {
    name: values.name,
    slug: slug ? slug : undefined,
    // Same clear-semantics as the SEO overrides below: blank means "clear it" on
    // UPDATE (explicit null, or Prisma would read `undefined` as "no change" and
    // the old text would survive) and "omit it" on CREATE.
    description: hasDescription
      ? description
      : options.isUpdate
        ? null
        : undefined,
    price: values.price,
    compareAtPrice: values.compareAtPrice,
    sku: sku ? sku : undefined,
    ...(!options.isUpdate
      ? { stock: values.stock }
      : options.expectedStock !== undefined
        ? { stock: values.stock, expectedStock: options.expectedStock }
        : {}),
    categoryId: values.categoryId,
    groupId: groupId ? groupId : undefined,
    brandId: brandId ? brandId : undefined,
    attributes,
    positionOrder: values.positionOrder,
    // `isActive` is deliberately absent: omitted on CREATE the backend makes a
    // hidden draft, and omitted on UPDATE Prisma leaves the flag alone.
    // Blank clears the override on UPDATE (explicit null so Prisma writes it,
    // reverting to auto-derived SEO), and is simply omitted on CREATE (same
    // rule as parentId on the category form, TASK-245).
    metaTitle: metaTitle ? metaTitle : options.isUpdate ? null : undefined,
    metaDescription: metaDescription
      ? metaDescription
      : options.isUpdate
        ? null
        : undefined,
    // TASK-437 — a list clears by being EMPTY, not by being null, so the same
    // array is correct for both verbs: `[]` on update wipes the tags, `[]` on
    // create matches the column default.
    keywords: parseKeywords(values.keywords),
    ogImage: ogImage ? ogImage : options.isUpdate ? null : undefined,
  };
}
