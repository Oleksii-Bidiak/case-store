import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma';
import { MEDIA_USAGE_KINDS, MediaUsage } from './media-usage.types';

/** Label shown for the site-settings singleton, which has no name of its own. */
const SITE_SETTINGS_LABEL = 'Site settings';

/**
 * Hard ceiling on how many URLs one {@link MediaUsageRepository.findUsage} call
 * may be asked about.
 *
 * Three of the fourteen sources are `LIKE '%…%'` scans built as an OR per URL,
 * so the predicate count grows with the page size. It is the media list's page
 * limit that feeds this, and capping both at the same number is what keeps a
 * `?limit=100000` from turning one admin request into a hundred-thousand-branch
 * query plan.
 */
export const MEDIA_USAGE_MAX_URLS = 100;

/**
 * Answers "where is this image actually used?" by asking the tables, every time
 * (TASK-441, plan 177).
 *
 * ─── WHY THERE IS NO `usedIn` COLUMN ─────────────────────────────────────────
 *
 * Plan 177 originally put `usedIn[]` on the `MediaAsset` model. It is computed
 * here instead, and that is a deliberate reversal.
 *
 * A stored list is only ever as current as the write paths that remember to
 * update it. Today fourteen columns can hold an image URL; each of them is
 * written by at least one service, several by more than one (a category cover is
 * set by the category form AND by the catalogue importer), and every FUTURE
 * place that records a URL — a new content type, a bulk edit, a data fix run by
 * hand in psql — makes the column quietly wrong without touching a line of media
 * code. Wrong in the dangerous direction, too: a stale-empty `usedIn` is what
 * lets a delete remove a file a live product page is still rendering.
 *
 * This project has already paid for that lesson once. Wave 174's defect class,
 * recorded as "a field of an index without all of its sources of mutation", was
 * exactly this shape. Deriving the answer from the rows themselves cannot go
 * stale, because there is nothing to keep in sync — only this list of columns,
 * and a missing column here is a missing TEST, which `media-usage.repository.spec.ts`
 * turns into a red build per source.
 *
 * ─── WHAT IT COSTS ───────────────────────────────────────────────────────────
 *
 * One query per source table (six), regardless of how many URLs are asked about,
 * plus the singleton read. The three rich-text columns are substring scans that
 * no index can serve; they are bounded by the size of those tables (hundreds of
 * products, dozens of pages and posts), not by the media library, which is the
 * table that actually grows. The list endpoint caps a page at
 * {@link MEDIA_USAGE_MAX_URLS} URLs so the OR-of-LIKEs cannot grow unbounded.
 *
 * The list and the delete gate deliberately share this ONE implementation: the
 * list shows "in use" from the same answer the delete refuses on, so the two can
 * never contradict each other. A cheaper second path for the list is exactly how
 * you end up refusing to delete something the grid showed as free.
 */
@Injectable()
export class MediaUsageRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every current reference to each of `urls`, keyed by URL.
   *
   * URLs with no usage are present in the map with an empty array, so a caller
   * never has to distinguish "not asked" from "not used".
   */
  async findUsage(
    urls: string[],
    tx?: Prisma.TransactionClient,
  ): Promise<Map<string, MediaUsage[]>> {
    // TASK-2517: the asset delete asks inside its transaction, after the asset lock, so
    // the answer sees a logo pick that committed while it waited.
    const db = tx ?? this.prisma;
    const result = new Map<string, MediaUsage[]>(urls.map((url) => [url, []]));
    if (urls.length === 0) {
      return result;
    }
    if (urls.length > MEDIA_USAGE_MAX_URLS) {
      // Deliberately a throw and not a silent slice: truncating would report
      // "not used" for the URLs that fell off the end, and that answer is the
      // one that deletes a file a live page is still rendering.
      throw new Error(
        `findUsage called with ${urls.length} urls, over the ${MEDIA_USAGE_MAX_URLS} cap`,
      );
    }

    const add = (url: string, usage: MediaUsage): void => {
      result.get(url)?.push(usage);
    };

    // Matching one of the URLs we were asked about, in a column that holds a
    // WHOLE url. `in` rather than a scan: these are exact values.
    const exact = { in: urls };

    // The rich-text columns are matched with `contains`, which compiles to
    // `LIKE '%…%'`: no index serves it, and it can in principle match a little
    // more than intended (an unescaped `_` in a URL is a single-character
    // wildcard). Acceptable, and only in this direction — a wider SQL match can
    // only make us refuse a delete that would have been safe, never allow one
    // that is not. The exact `includes` re-check in JS below then drops the false
    // positives from what we REPORT, so an operator is never sent to an article
    // that does not really contain the image.

    const [products, categories, brands, banners, posts, pages, seo, productImages] =
      await Promise.all([
        db.product.findMany({
          where: {
            OR: [{ ogImage: exact }, ...urls.map((url) => ({ description: { contains: url } }))],
          },
          select: { id: true, name: true, ogImage: true, description: true },
        }),
        // Live categories only (TASK-653): a deleted category is never restored
        // (decision B-2), so its image must not block deleting the media file.
        db.category.findMany({
          where: { deletedAt: null, OR: [{ image: exact }, { ogImage: exact }] },
          select: { id: true, name: true, image: true, ogImage: true },
        }),
        db.brand.findMany({
          where: { logo: exact },
          select: { id: true, name: true, logo: true },
        }),
        db.banner.findMany({
          where: { imageUrl: exact },
          select: { id: true, title: true, imageUrl: true },
        }),
        db.blogPost.findMany({
          where: {
            OR: [
              { coverImageUrl: exact },
              { ogImage: exact },
              ...urls.map((url) => ({ content: { contains: url } })),
            ],
          },
          select: {
            id: true,
            title: true,
            coverImageUrl: true,
            ogImage: true,
            content: true,
          },
        }),
        db.page.findMany({
          where: {
            OR: [{ ogImage: exact }, ...urls.map((url) => ({ content: { contains: url } }))],
          },
          select: { id: true, title: true, ogImage: true, content: true },
        }),
        db.seoSettings.findFirst({
          select: { id: true, defaultOgImage: true, logoUrl: true },
        }),
        db.productImage.findMany({
          where: { url: exact },
          select: { url: true, product: { select: { id: true, name: true } } },
        }),
      ]);

    for (const image of productImages) {
      add(image.url, {
        kind: MEDIA_USAGE_KINDS.PRODUCT_IMAGE,
        entityId: image.product.id,
        label: image.product.name,
      });
    }

    for (const product of products) {
      for (const url of urls) {
        if (product.ogImage === url) {
          add(url, {
            kind: MEDIA_USAGE_KINDS.PRODUCT_OG_IMAGE,
            entityId: product.id,
            label: product.name,
          });
        }
        if (product.description?.includes(url)) {
          add(url, {
            kind: MEDIA_USAGE_KINDS.PRODUCT_DESCRIPTION,
            entityId: product.id,
            label: product.name,
          });
        }
      }
    }

    for (const category of categories) {
      for (const url of urls) {
        if (category.image === url) {
          add(url, {
            kind: MEDIA_USAGE_KINDS.CATEGORY_IMAGE,
            entityId: category.id,
            label: category.name,
          });
        }
        if (category.ogImage === url) {
          add(url, {
            kind: MEDIA_USAGE_KINDS.CATEGORY_OG_IMAGE,
            entityId: category.id,
            label: category.name,
          });
        }
      }
    }

    for (const brand of brands) {
      if (brand.logo) {
        add(brand.logo, {
          kind: MEDIA_USAGE_KINDS.BRAND_LOGO,
          entityId: brand.id,
          label: brand.name,
        });
      }
    }

    for (const banner of banners) {
      if (banner.imageUrl) {
        add(banner.imageUrl, {
          kind: MEDIA_USAGE_KINDS.BANNER_IMAGE,
          entityId: banner.id,
          label: banner.title,
        });
      }
    }

    for (const post of posts) {
      for (const url of urls) {
        if (post.coverImageUrl === url) {
          add(url, {
            kind: MEDIA_USAGE_KINDS.BLOG_COVER_IMAGE,
            entityId: post.id,
            label: post.title,
          });
        }
        if (post.ogImage === url) {
          add(url, {
            kind: MEDIA_USAGE_KINDS.BLOG_OG_IMAGE,
            entityId: post.id,
            label: post.title,
          });
        }
        if (post.content?.includes(url)) {
          add(url, {
            kind: MEDIA_USAGE_KINDS.BLOG_CONTENT,
            entityId: post.id,
            label: post.title,
          });
        }
      }
    }

    for (const page of pages) {
      for (const url of urls) {
        if (page.ogImage === url) {
          add(url, {
            kind: MEDIA_USAGE_KINDS.PAGE_OG_IMAGE,
            entityId: page.id,
            label: page.title,
          });
        }
        if (page.content?.includes(url)) {
          add(url, {
            kind: MEDIA_USAGE_KINDS.PAGE_CONTENT,
            entityId: page.id,
            label: page.title,
          });
        }
      }
    }

    if (seo) {
      if (seo.defaultOgImage) {
        add(seo.defaultOgImage, {
          kind: MEDIA_USAGE_KINDS.SEO_DEFAULT_OG_IMAGE,
          entityId: seo.id,
          label: SITE_SETTINGS_LABEL,
        });
      }
      if (seo.logoUrl) {
        add(seo.logoUrl, {
          kind: MEDIA_USAGE_KINDS.SEO_STORE_LOGO,
          entityId: seo.id,
          label: SITE_SETTINGS_LABEL,
        });
      }
    }

    return result;
  }

  /** Every current reference to one URL — inside the caller's transaction when given. */
  async findUsageForUrl(url: string, tx?: Prisma.TransactionClient): Promise<MediaUsage[]> {
    const map = await this.findUsage([url], tx);
    return map.get(url) ?? [];
  }

  /**
   * A SQL condition that is true when the URL in `urlColumn` is referenced from
   * NOWHERE — the «Не використовуються» view of the library (TASK-1730).
   *
   * THE SAME QUESTION AS {@link findUsage}, ASKED IN SQL. The view has to filter
   * and count the whole table, so it cannot call `findUsage` page by page; but a
   * second definition of "used" is precisely how the list ends up calling free
   * something the delete then refuses. So this mirrors `findUsage` source for
   * source and condition for condition — and `test/media-library.int-spec.ts`
   * proves the two agree on a real database, one row per source column. Adding a
   * source means adding it in BOTH places, and that spec fails until you do.
   *
   * Rich-text columns use `strpos(column, url) > 0`, an exact case-sensitive
   * substring test — the same thing `findUsage`'s JS `includes` re-check decides
   * on — rather than `LIKE`: no wildcard in a URL (`_` is a common one) can widen
   * or narrow the match, and no escaping is needed.
   *
   * Category references count only on live categories (TASK-653), as in
   * `findUsage`. Products are NOT filtered by `deleted_at`, also as in
   * `findUsage`: the two must disagree on nothing, and that decision belongs to
   * the delete gate, not to a view.
   *
   * `urlColumn` is SQL the caller wrote (`Prisma.sql\`m.url\``), never input;
   * the fragment has no bound values of its own.
   */
  unreferencedPredicate(urlColumn: Prisma.Sql): Prisma.Sql {
    const sources: Prisma.Sql[] = [
      Prisma.sql`SELECT 1 FROM product_images pi WHERE pi.url = ${urlColumn}`,
      Prisma.sql`SELECT 1 FROM products p
        WHERE p.og_image = ${urlColumn} OR strpos(p.description, ${urlColumn}) > 0`,
      Prisma.sql`SELECT 1 FROM categories c
        WHERE c.deleted_at IS NULL AND (c.image = ${urlColumn} OR c.og_image = ${urlColumn})`,
      Prisma.sql`SELECT 1 FROM brands b WHERE b.logo = ${urlColumn}`,
      Prisma.sql`SELECT 1 FROM banners bn WHERE bn.image_url = ${urlColumn}`,
      Prisma.sql`SELECT 1 FROM blog_posts bp
        WHERE bp.cover_image_url = ${urlColumn} OR bp.og_image = ${urlColumn}
           OR strpos(bp.content, ${urlColumn}) > 0`,
      Prisma.sql`SELECT 1 FROM pages pg
        WHERE pg.og_image = ${urlColumn} OR strpos(pg.content, ${urlColumn}) > 0`,
      Prisma.sql`SELECT 1 FROM seo_settings ss
        WHERE ss.default_og_image = ${urlColumn} OR ss.logo_url = ${urlColumn}`,
    ];

    return Prisma.sql`(${Prisma.join(
      sources.map((source) => Prisma.sql`NOT EXISTS (${source})`),
      ' AND ',
    )})`;
  }
}
