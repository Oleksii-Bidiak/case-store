import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import {
  DeviceRepository,
  CreateDeviceBrandInput,
  UpdateDeviceBrandInput,
  CreateDeviceModelInput,
  UpdateDeviceModelInput,
  FindAdminBrandsParams,
} from './device.repository';
import { DeviceBrandEntity, DeviceModelEntity, DeviceModelListItemEntity } from './entities';
import {
  DeviceModelListQueryDto,
  DeviceBrandListQueryDto,
  PublicDeviceModelListQueryDto,
  ReorderDeviceBrandsDto,
} from './dto';
import { generateSlug } from '../common/utils';
import { reorderErrorToHttp } from '../common/reorder';
import type { Paginated, PaginationMeta } from '../common/pagination';
import { DEVICE_HUBS_REVALIDATE_TARGET, RevalidationNotifier } from '../publishing';

/**
 * `error` codes of the 409 a create / update answers when the slug is held by
 * another device brand / model (TASK-1984): the admin forms key off them to put
 * the refusal under the slug field. Keep the values stable.
 */
export const DEVICE_BRAND_SLUG_CONFLICT = 'DEVICE_BRAND_SLUG_CONFLICT';
export const DEVICE_MODEL_SLUG_CONFLICT = 'DEVICE_MODEL_SLUG_CONFLICT';

/**
 * DeviceService — business logic for the device-compatibility taxonomy
 * (TASK-190): slug auto-generation (mirrors `CategoryService`), slug-uniqueness
 * and brand-existence validation, and entity mapping. Never touches Prisma
 * directly — all reads/writes go through {@link DeviceRepository}.
 *
 * The admin brand list is a `Paginated` page even for an unpaginated read: its
 * `meta` lets the panel show a truthful row count without branching on the query,
 * and the reorder answer, which the panel writes straight into the list cache,
 * carries the identical shape.
 */
@Injectable()
export class DeviceService {
  constructor(
    private readonly deviceRepository: DeviceRepository,
    private readonly logger: PinoLogger,
    private readonly revalidation: RevalidationNotifier,
  ) {
    this.logger.setContext(DeviceService.name);
  }

  // ─── Device brands ────────────────────────────────────────────────────────

  /** Public — list active device brands for the picker/filter cascade. */
  async getBrands(activeOnly = true): Promise<DeviceBrandEntity[]> {
    const brands = await this.deviceRepository.findBrands(activeOnly);
    return brands.map((b) => DeviceBrandEntity.fromPrisma(b));
  }

  /**
   * Admin — list all device brands with their model counts, optionally searched by
   * name and paginated. Omitting `page`/`limit` returns the complete list — the mode
   * the drag-and-drop reorder UI requires (TASK-357).
   */
  async getBrandsWithCount(
    query: DeviceBrandListQueryDto = {},
  ): Promise<Paginated<DeviceBrandEntity>> {
    const params: FindAdminBrandsParams = {
      page: query.page,
      limit: query.limit,
      search: query.search,
    };
    const { brands, total } = await this.deviceRepository.findBrandsWithCount(params);

    return {
      items: brands.map((r) => DeviceBrandEntity.fromPrisma(r.brand, r.modelCount)),
      meta: this.buildOptionalMeta(total, query.page, query.limit),
    };
  }

  async findBrandById(id: string): Promise<DeviceBrandEntity> {
    const brand = await this.deviceRepository.findBrandById(id);
    if (!brand) {
      throw new NotFoundException('Device brand not found');
    }
    return DeviceBrandEntity.fromPrisma(brand);
  }

  async createBrand(input: CreateDeviceBrandInput): Promise<DeviceBrandEntity> {
    const slug = input.slug ?? generateSlug(input.name);
    const existing = await this.deviceRepository.findBrandBySlug(slug);
    if (existing) {
      throw new ConflictException({
        error: DEVICE_BRAND_SLUG_CONFLICT,
        message: 'A device brand with this slug already exists',
      });
    }
    const brand = await this.deviceRepository.createBrand({ ...input, slug });
    return DeviceBrandEntity.fromPrisma(brand);
  }

  /**
   * Update a device brand (admin). 409 STALE_WRITE when `expectedUpdatedAt` — the
   * `updatedAt` the form loaded — is no longer the row's (TASK-2537).
   */
  async updateBrand(
    id: string,
    input: UpdateDeviceBrandInput,
    expectedUpdatedAt: string,
  ): Promise<DeviceBrandEntity> {
    const brand = await this.deviceRepository.findBrandById(id);
    if (!brand) {
      throw new NotFoundException('Device brand not found');
    }
    if (input.slug !== undefined && input.slug !== brand.slug) {
      const existing = await this.deviceRepository.findBrandBySlug(input.slug);
      if (existing && existing.id !== id) {
        throw new ConflictException({
          error: DEVICE_BRAND_SLUG_CONFLICT,
          message: 'A device brand with this slug already exists',
        });
      }
    }
    const updated = await this.deviceRepository.updateBrand(id, input, expectedUpdatedAt);
    // The model hub shows the brand's name and links its slug (TASK-1954).
    await this.purgeDeviceHubs();
    return DeviceBrandEntity.fromPrisma(updated);
  }

  /**
   * Reorder the (single, global) device-brand list (admin, TASK-295) and return the
   * refreshed ADMIN list — with model counts — so the panel resyncs in one round-trip,
   * exactly as the category reorder does.
   *
   * NO REVALIDATION, deliberately: the storefront reads brands CLIENT-SIDE through the
   * public `GET /api/devices/brands` — there is no cached server render of this list to
   * purge. The one cached device surface, the model hub (TASK-1954, tag `device-hubs`),
   * shows a brand's name but never the brand ORDER, so a reorder does not touch it. The
   * structured log line below is the audit trail.
   */
  async reorderBrands(
    dto: ReorderDeviceBrandsDto,
    actorId?: string,
  ): Promise<Paginated<DeviceBrandEntity>> {
    let brands;
    let total;
    try {
      ({ brands, total } = await this.deviceRepository.reorderBrands(
        dto.orderedIds,
        dto.expectedIds,
      ));
    } catch (error) {
      throw reorderErrorToHttp(error);
    }

    this.logger.info(
      { event: 'device-brand.reorder', orderedIds: dto.orderedIds, actorId },
      'Device brands reordered',
    );

    // The reorder always answers with the COMPLETE list, so its `meta` is the unpaginated
    // one — shape parity with `getBrandsWithCount`, which the panel relies on when it writes
    // this response straight into the list query's cache.
    return {
      items: brands.map((r) => DeviceBrandEntity.fromPrisma(r.brand, r.modelCount)),
      meta: this.buildOptionalMeta(total),
    };
  }

  /**
   * Toggle a brand's visibility (admin). 409 STALE_WRITE when `expectedUpdatedAt` — the
   * list row's `updatedAt` — is no longer current (TASK-2673). Purges the model hubs
   * like {@link updateBrand}: a hub shows its brand (TASK-2696).
   */
  async setBrandActive(
    id: string,
    isActive: boolean,
    expectedUpdatedAt: string,
  ): Promise<DeviceBrandEntity> {
    const brand = await this.deviceRepository.findBrandById(id);
    if (!brand) {
      throw new NotFoundException('Device brand not found');
    }
    const updated = await this.deviceRepository.updateBrand(id, { isActive }, expectedUpdatedAt);
    await this.purgeDeviceHubs();
    return DeviceBrandEntity.fromPrisma(updated);
  }

  // ─── Device models ────────────────────────────────────────────────────────

  /**
   * Public — list active device models (optionally scoped to a brand/search) as
   * the light {@link DeviceModelListItemEntity} projection (TASK-702): the
   * compat-landing SEO copy stays on the landing and admin routes. `sort` picks the
   * order (TASK-1952 / TASK-2070); omitted keeps newest-first.
   */
  async getModels(query: PublicDeviceModelListQueryDto): Promise<DeviceModelListItemEntity[]> {
    const models = await this.deviceRepository.findPublicModels({
      limit: query.limit ?? 200,
      deviceBrandId: query.deviceBrandId,
      search: query.search,
      sort: query.sort,
    });
    return models.map((m) => DeviceModelListItemEntity.fromRow(m));
  }

  /** Admin — paginated device model list across all statuses (or an explicit filter). */
  async getModelsPaginated(query: DeviceModelListQueryDto): Promise<Paginated<DeviceModelEntity>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const { models, total } = await this.deviceRepository.findModels({
      page,
      limit,
      deviceBrandId: query.deviceBrandId,
      search: query.search,
      isActive: query.isActive,
    });
    return {
      items: models.map((m) => DeviceModelEntity.fromPrisma(m)),
      meta: this.buildMeta(total, page, limit),
    };
  }

  async findModelById(id: string): Promise<DeviceModelEntity> {
    const model = await this.deviceRepository.findModelById(id);
    if (!model) {
      throw new NotFoundException('Device model not found');
    }
    return DeviceModelEntity.fromPrisma(model);
  }

  async createModel(input: CreateDeviceModelInput): Promise<DeviceModelEntity> {
    // Validate the owning brand exists.
    const brand = await this.deviceRepository.findBrandById(input.deviceBrandId);
    if (!brand) {
      throw new NotFoundException('Device brand not found');
    }
    const slug = input.slug ?? generateSlug(input.name);
    const existing = await this.deviceRepository.findModelBySlug(slug);
    if (existing) {
      throw new ConflictException({
        error: DEVICE_MODEL_SLUG_CONFLICT,
        message: 'A device model with this slug already exists',
      });
    }
    const model = await this.deviceRepository.createModel({ ...input, slug });
    // The storefront may have ISR-cached a 404 for this slug (TASK-1954).
    await this.purgeDeviceHubs();
    const withBrand = await this.deviceRepository.findModelById(model.id);
    return DeviceModelEntity.fromPrisma(withBrand ?? model);
  }

  /**
   * Update a device model (admin). 409 STALE_WRITE when `expectedUpdatedAt` — the
   * `updatedAt` the form loaded — is no longer the row's (TASK-2537); no redirect then.
   */
  async updateModel(
    id: string,
    input: UpdateDeviceModelInput,
    expectedUpdatedAt: string,
  ): Promise<DeviceModelEntity> {
    const model = await this.deviceRepository.findModelById(id);
    if (!model) {
      throw new NotFoundException('Device model not found');
    }
    if (input.deviceBrandId !== undefined && input.deviceBrandId !== model.deviceBrandId) {
      const brand = await this.deviceRepository.findBrandById(input.deviceBrandId);
      if (!brand) {
        throw new NotFoundException('Device brand not found');
      }
    }
    const slugChanging = input.slug !== undefined && input.slug !== model.slug;
    if (slugChanging) {
      const existing = await this.deviceRepository.findModelBySlug(input.slug!);
      if (existing && existing.id !== id) {
        throw new ConflictException({
          error: DEVICE_MODEL_SLUG_CONFLICT,
          message: 'A device model with this slug already exists',
        });
      }
    }
    // TASK-699: the model slug is the second segment of the public compatibility
    // landing `/catalog/<категорія>/<модель>`, so a rename records a 308 in the
    // SlugRedirect ledger — but only for a model that was visible BEFORE this write
    // (plan 147 §Design Decision 3, as for categories): a hidden model's URL never
    // answered. The PRE-write snapshot matters when one call both renames and hides.
    const slugRename =
      model.isActive && slugChanging ? { oldSlug: model.slug, newSlug: input.slug! } : undefined;
    // The echo is the row as THIS write left it (re-read inside its transaction), so the
    // form's next token is ours and not a colleague's later save (TASK-2537).
    const updated = await this.deviceRepository.updateModel(
      id,
      input,
      slugRename,
      expectedUpdatedAt,
    );
    // Name, SEO copy, series or slug of a model hub (TASK-1954) just changed.
    await this.purgeDeviceHubs();
    return DeviceModelEntity.fromPrisma(updated);
  }

  /**
   * Toggle a model's visibility (admin). 409 STALE_WRITE when `expectedUpdatedAt` — the
   * list row's `updatedAt` — is no longer current (TASK-2673).
   */
  async setModelActive(
    id: string,
    isActive: boolean,
    expectedUpdatedAt: string,
  ): Promise<DeviceModelEntity> {
    const model = await this.deviceRepository.findModelById(id);
    if (!model) {
      throw new NotFoundException('Device model not found');
    }
    const updated = await this.deviceRepository.updateModel(
      id,
      { isActive },
      undefined,
      expectedUpdatedAt,
    );
    // A hidden model's hub must 404, a re-shown one must answer again (TASK-1954).
    await this.purgeDeviceHubs();
    return DeviceModelEntity.fromPrisma(updated);
  }

  /**
   * Purge the storefront's ISR model hubs `/devices/<модель>` (TASK-1954) — the
   * one server-rendered, cached surface devices have. Best-effort: the notifier
   * already swallows its own failures, and the `catch` is the same
   * belt-and-braces guard the catalogue writers carry, so an unreachable
   * storefront can never fail an admin write.
   */
  private async purgeDeviceHubs(): Promise<void> {
    try {
      await this.revalidation.revalidate(DEVICE_HUBS_REVALIDATE_TARGET);
    } catch {
      // Swallowed: purging the storefront is never allowed to fail the write.
    }
  }

  private buildMeta(total: number, page: number, limit: number): PaginationMeta {
    return { total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  /**
   * Metadata for a list whose pagination is OPT-IN (TASK-357). With no `limit` the
   * whole list came back in one response, so it is reported as a single page of size
   * `total` rather than inventing a page size the caller never asked for. An EMPTY
   * unpaginated list makes that size 0, so `totalPages` is short-circuited instead of
   * dividing by zero.
   */
  private buildOptionalMeta(total: number, page?: number, limit?: number): PaginationMeta {
    const effectiveLimit = limit ?? total;

    return {
      total,
      page: page ?? 1,
      limit: effectiveLimit,
      totalPages: effectiveLimit === 0 ? 0 : Math.ceil(total / effectiveLimit),
    };
  }
}
