import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BrandRepository,
  CreateBrandInput,
  UpdateBrandInput,
  FindAllAdminParams,
} from './brand.repository';
import { BrandEntity } from './entities';
import { CreateBrandDto, UpdateBrandDto, BrandListQueryDto } from './dto';
import { generateSlug } from '../common/utils';
import type { Paginated } from '../common/pagination';
import { CategoryRepository } from '../category';
import { BRAND_LIST_PREFIX, CacheService, brandListCategoryKey } from '../cache';

/** Fallback TTL (seconds) when REDIS_CACHE_TTL_SECONDS is not configured. */
const DEFAULT_CACHE_TTL_SECONDS = 300;

/**
 * The `error` code of the 409 a create / update answers when the slug is held by
 * another brand (TASK-1984): the admin form keys off it to put the refusal under
 * the slug field. Keep the value stable.
 */
export const BRAND_SLUG_CONFLICT = 'BRAND_SLUG_CONFLICT';

/**
 * Business logic for brands (TASK-189). Thin over the repository: slug
 * auto-generation + uniqueness validation on write, existence checks on
 * mutation. Never touches PrismaClient directly.
 */
@Injectable()
export class BrandService {
  private readonly cacheTtlSeconds: number;

  constructor(
    private readonly brandRepository: BrandRepository,
    private readonly categoryRepository: CategoryRepository,
    private readonly cache: CacheService,
    private readonly config: ConfigService,
  ) {
    this.cacheTtlSeconds =
      this.config.get<number>('REDIS_CACHE_TTL_SECONDS') ?? DEFAULT_CACHE_TTL_SECONDS;
  }

  /**
   * List active brands (public storefront filter + strip). No pagination.
   *
   * With `categoryId` (TASK-414) the list is narrowed to brands that have a
   * purchasable product in that category's SUBTREE — the same self+descendants
   * rollup the product listing uses (TASK-236), so the filter dropdown and the
   * grid it filters always agree. An unknown category id resolves to a subtree
   * of just itself and therefore returns an empty list, which is the honest
   * answer rather than a silent fallback to "every brand".
   *
   * Cache-aside, keyed per category. Two sides invalidate it, because the list
   * is derived from BOTH: `ProductService` on every catalogue write (filing a
   * product under a brand changes which brands a category offers), and every
   * brand mutation below (the query also reads `brand.isActive` and
   * `brand.name`, which only these mutations touch).
   */
  async findAllActive(categoryId?: string): Promise<BrandEntity[]> {
    const cacheKey = brandListCategoryKey(categoryId);
    const cached = await this.cache.get<BrandEntity[]>(cacheKey);
    if (cached) {
      return cached;
    }

    const categoryIds = categoryId
      ? await this.categoryRepository.findSubtreeIds(categoryId)
      : undefined;
    const brands = await this.brandRepository.findAllActive(categoryIds);
    const list = brands.map((brand) => BrandEntity.fromPrisma(brand));

    await this.cache.set(cacheKey, list, this.cacheTtlSeconds);
    return list;
  }

  /**
   * Paginated admin listing (all statuses) with optional status filter + search.
   */
  async findAllAdmin(query: BrandListQueryDto): Promise<Paginated<BrandEntity>> {
    const params: FindAllAdminParams = {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      isActive: query.isActive,
      search: query.search,
    };

    const { brands, total } = await this.brandRepository.findAllAdmin(params);
    const totalPages = Math.ceil(total / params.limit);

    return {
      items: brands.map(({ brand, productCount }) => BrandEntity.fromPrisma(brand, productCount)),
      meta: { total, page: params.page, limit: params.limit, totalPages },
    };
  }

  /**
   * Get a brand by ID (admin). Throws NotFoundException when not found.
   */
  async findById(id: string): Promise<BrandEntity> {
    const brand = await this.brandRepository.findById(id);
    if (!brand) {
      throw new NotFoundException('Brand not found');
    }
    return BrandEntity.fromPrisma(brand);
  }

  /**
   * Create a brand (admin). Auto-generates the slug from `name` when not
   * provided and rejects a duplicate slug with a 409.
   */
  async create(dto: CreateBrandDto): Promise<BrandEntity> {
    const slug = dto.slug ?? generateSlug(dto.name);

    const existingBySlug = await this.brandRepository.findBySlug(slug);
    if (existingBySlug) {
      throw new ConflictException({
        error: BRAND_SLUG_CONFLICT,
        message: 'A brand with this slug already exists',
      });
    }

    const input: CreateBrandInput = {
      name: dto.name,
      slug,
      logo: dto.logo,
      isActive: dto.isActive,
    };

    const brand = await this.brandRepository.create({ ...input, slug });
    await this.purgeBrandLists();
    return BrandEntity.fromPrisma(brand);
  }

  /**
   * Update a brand (admin). Validates slug uniqueness when the slug changes.
   * Throws NotFoundException when the brand is missing, ConflictException on a
   * duplicate slug, 409 STALE_WRITE when `expectedUpdatedAt` — the `updatedAt` the form
   * loaded — is no longer the row's (TASK-2537); nothing is written then.
   */
  async update(
    id: string,
    dto: Omit<UpdateBrandDto, 'expectedUpdatedAt'>,
    expectedUpdatedAt: string,
  ): Promise<BrandEntity> {
    const brand = await this.brandRepository.findById(id);
    if (!brand) {
      throw new NotFoundException('Brand not found');
    }

    if (dto.slug !== undefined && dto.slug !== brand.slug) {
      const existingBySlug = await this.brandRepository.findBySlug(dto.slug);
      if (existingBySlug && existingBySlug.id !== id) {
        throw new ConflictException({
          error: BRAND_SLUG_CONFLICT,
          message: 'A brand with this slug already exists',
        });
      }
    }

    const input: UpdateBrandInput = {
      name: dto.name,
      slug: dto.slug,
      logo: dto.logo,
      isActive: dto.isActive,
    };

    const updated = await this.brandRepository.update(id, input, expectedUpdatedAt);
    await this.purgeBrandLists();
    return BrandEntity.fromPrisma(updated);
  }

  /**
   * Toggle a brand's active status (admin). Throws NotFoundException when the
   * brand is missing, and 409 STALE_WRITE when `expectedUpdatedAt` — the list row's
   * `updatedAt` — is no longer current (TASK-2673).
   */
  async setActive(id: string, isActive: boolean, expectedUpdatedAt: string): Promise<BrandEntity> {
    const brand = await this.brandRepository.findById(id);
    if (!brand) {
      throw new NotFoundException('Brand not found');
    }
    const updated = await this.brandRepository.setActive(id, isActive, expectedUpdatedAt);
    await this.purgeBrandLists();
    return BrandEntity.fromPrisma(updated);
  }

  /**
   * Drop every per-category brand-list entry.
   *
   * Wholesale rather than per-category on purpose: the cached VALUE is computed
   * over a category subtree, so one brand change can affect the entry of every
   * ancestor category. Working out which ones would cost a tree walk to save a
   * cache that refills on the next request.
   */
  private async purgeBrandLists(): Promise<void> {
    await this.cache.delByPrefix(BRAND_LIST_PREFIX);
  }
}
