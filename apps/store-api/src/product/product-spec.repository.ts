import { Injectable } from '@nestjs/common';
import { Prisma, ProductAttributeValue, AttributeType } from '@prisma/client';
import { assertCollectionVersion } from '../common/concurrency';
import { PrismaService } from '../prisma';
import { SPECS_LOCK_RESOURCE, StoredSpecValue, specItems } from './product-list-locks';

/**
 * A spec-value row joined with its definition — the read shape consumed by the
 * product entity's spec/highlight hydration.
 */
export interface SpecValueWithDefinition extends ProductAttributeValue {
  definition: {
    key: string;
    label: string;
    type: AttributeType;
    unit: string | null;
    isFilterable: boolean;
    sortOrder: number;
  };
}

/** A validated spec value ready to persist (produced by ProductService). */
export interface SpecValueWrite {
  definitionId: string;
  value: string;
  valueNumber?: number | null;
}

/**
 * Repository for product structured-spec VALUES (TASK-191), co-located in the
 * product module (mirrors the file-per-concern split used elsewhere). Owns the
 * `ProductAttributeValue` Prisma access; the effective-definition resolution and
 * type validation live in {@link ProductService} (cross-module business logic).
 */
@Injectable()
export class ProductSpecRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Load a product's spec values joined with their definitions, ordered by the
   * definition's `sortOrder` then `label` for a stable render.
   */
  getSpecs(productId: string): Promise<SpecValueWithDefinition[]> {
    return this.prisma.productAttributeValue.findMany({
      where: { productId },
      include: {
        definition: {
          select: {
            key: true,
            label: true,
            type: true,
            unit: true,
            isFilterable: true,
            sortOrder: true,
          },
        },
      },
      orderBy: [{ definition: { sortOrder: 'asc' } }, { definition: { label: 'asc' } }],
    });
  }

  /**
   * Replace the FULL spec-value set for a product in one transaction (TASK-191):
   * delete all existing rows, then insert the provided (already-validated) ones.
   * Replace-all keeps the write idempotent and avoids partial states — the
   * service validates every row against the product's effective definition set
   * before calling this, so no partial write can occur.
   *
   * TASK-2537: only if the set is still the one the operator's page loaded —
   * `expectedVersion` is compared under the `product-specs` advisory lock
   * (`specsLockKey`), which every writer of these rows takes; a set that has moved
   * on is refused with 409 STALE_WRITE and nothing is written. The product row is
   * not touched, so the main form's `updatedAt` stays where it was. Returns the rows
   * as stored, for the new version.
   */
  async setSpecs(
    productId: string,
    values: SpecValueWrite[],
    expectedVersion: string,
  ): Promise<StoredSpecValue[]> {
    return this.prisma.$transaction(async (tx) => {
      await assertCollectionVersion(
        tx,
        [SPECS_LOCK_RESOURCE, productId],
        async (client) => specItems(await this.readStored(productId, client)),
        expectedVersion,
      );
      await tx.productAttributeValue.deleteMany({ where: { productId } });
      if (values.length > 0) {
        await tx.productAttributeValue.createMany({
          data: values.map((v) => ({
            productId,
            definitionId: v.definitionId,
            value: v.value,
            valueNumber:
              v.valueNumber === undefined || v.valueNumber === null
                ? null
                : new Prisma.Decimal(v.valueNumber),
          })),
        });
      }
      return this.readStored(productId, tx);
    });
  }

  /**
   * The rows the specs version is computed over (`specsVersionOf`), through the
   * caller's client — inside a transaction it sees what its lock let it see.
   */
  readStored(
    productId: string,
    client: Pick<Prisma.TransactionClient, 'productAttributeValue'> = this.prisma,
  ): Promise<StoredSpecValue[]> {
    return client.productAttributeValue.findMany({
      where: { productId },
      select: { definitionId: true, value: true },
    });
  }
}
