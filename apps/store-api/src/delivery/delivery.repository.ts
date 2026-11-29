import { Injectable } from '@nestjs/common';
import { DeliverySetting } from '@prisma/client';
import { PrismaService } from '../prisma';
import { ensureSingleton, guardedUpdate, readSingleton } from '../common/concurrency';

/**
 * Well-known fixed ID for the singleton delivery-settings row.
 *
 * There is EXACTLY ONE row in `delivery_settings`, always identified by this
 * constant. Distinct from `SiteContactRepository.SINGLETON_ID` (`...0001`) and
 * `SeoSettingsRepository.SINGLETON_ID` (`...0002`) so the three singletons never
 * collide in logs or seed output (plan 116 Decision 1).
 *
 * Note this is a plain `String @id` written by the repository, NOT the
 * `@default("singleton")` sketched in plan 068 — it follows the two existing
 * singletons rather than inventing a third convention.
 */
export const SINGLETON_ID = '00000000-0000-0000-0000-000000000003';

/**
 * Fields that may be written to the singleton delivery-settings row.
 * All are optional — only provided fields are updated.
 */
export interface UpsertDeliverySettingInput {
  senderCityRef?: string | null;
  senderCityName?: string | null;
  senderWarehouseRef?: string | null;
  defaultWeightKg?: number;
  // ─── Delivery methods (TASK-643) ───────────────────────────────────────────
  npEnabled?: boolean;
  pickupEnabled?: boolean;
  courierEnabled?: boolean;
  otherEnabled?: boolean;
  courierCityName?: string | null;
  /** UAH, at most two decimals (validated by the DTO); Prisma stores it as Decimal(10,2). */
  courierPrice?: number;
  /** UAH, or null to remove the free-courier threshold. */
  courierFreeFrom?: number | null;
}

/**
 * DeliveryRepository — the ONLY place in the delivery module that touches
 * Prisma. `DeliveryService` depends on this, never on `PrismaClient`
 * (AGENTS.md, Clean Architecture).
 */
@Injectable()
export class DeliveryRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Read the singleton delivery-settings row.
   * Returns `null` when it has not been written yet — the caller falls back to
   * `NP_SENDER_CITY_REF` and then the built-in Kyiv default.
   */
  findSettings(): Promise<DeliverySetting | null> {
    return this.prisma.deliverySetting.findUnique({ where: { id: SINGLETON_ID } });
  }

  /**
   * The admin form's read: the singleton, created bare (schema defaults — the same values
   * the form showed for a never-written row) when it does not exist yet, so its
   * `updatedAt` is always a real version to echo back (TASK-2537). The checkout's origin
   * lookup keeps {@link findSettings}: a missing row there still means "fall back".
   */
  findOrCreateSettings(): Promise<DeliverySetting> {
    return readSingleton(this.prisma.deliverySetting, SINGLETON_ID);
  }

  /**
   * Write the provided fields — only if the row still carries the `updatedAt` the form was
   * loaded with (TASK-2537): of two admin tabs saving the settings, the later one gets 409
   * STALE_WRITE instead of silently undoing the first. A missing row is created first, so
   * a save from a form that never saw it is a 409, not a 404.
   */
  updateSettings(
    data: UpsertDeliverySettingInput,
    expectedUpdatedAt: Date,
  ): Promise<DeliverySetting> {
    return this.prisma.$transaction(async (tx) => {
      await ensureSingleton(tx.deliverySetting, SINGLETON_ID);
      await guardedUpdate(tx.deliverySetting, { id: SINGLETON_ID, expectedUpdatedAt }, data);
      return tx.deliverySetting.findUniqueOrThrow({ where: { id: SINGLETON_ID } });
    });
  }
}
