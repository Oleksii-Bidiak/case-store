import type { AuditEntry, AuditRef } from "@/entities/audit";
import { dict } from "@/shared/config";
import {
  auditChanges,
  auditChangesLine,
  auditValueText,
  type AuditChange,
} from "./audit-changes";

const d = dict.auditLog;

const P1 = "0b9d2f4e-1c2a-4b3d-9e8f-123456789abc";
const P2 = "7a1c0e2d-3b4a-4c5d-8e9f-abcdef012345";
const GROUP = "3f2e9a10-55b1-4c6d-9e0f-1234567890ab";
const CAT = "c0ffee00-1111-4222-8333-444455556666";
const BRAND = "b4a2d000-1111-4222-8333-444455556666";

const ALL = () => true;

const PERMISSION_LABELS = new Map([
  ["orders:read", "Переглядати замовлення"],
  ["products:write", "Редагувати товари"],
]);

function entry(overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    id: "1",
    actorId: "u",
    actorEmail: "a@b.c",
    actorRole: "MANAGER",
    action: "order.updateStatus",
    entityType: "order",
    entityId: "7c1e4b2a-0000-4000-8000-000000000001",
    summary: null,
    diff: null,
    createdAt: "2026-09-25T11:32:00.000Z",
    refs: [],
    ...overrides,
  };
}

const ref = (
  id: string,
  type: string,
  name: string | null,
  deleted = false,
): AuditRef => ({ id, type, name, deleted });

/** A row's «Стало» as plain text. */
const toText = (change: AuditChange | undefined) =>
  change ? auditValueText(change.to) : undefined;

const UUID_ANYWHERE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe("auditChanges — «Поле · Було · Стало»", () => {
  it("names fields and values in words, keeping «Було» unknown when unrecorded", () => {
    const { rows, technical } = auditChanges(
      entry({
        diff: {
          status: { to: "SHIPPED" },
          price: { from: "1599.00", to: "1299.00" },
          expectedUpdatedAt: { to: "2026-09-25T11:00:00.000Z" },
        },
      }),
    );
    expect(rows.map((change) => change.label)).toEqual([
      d.fieldLabels.status,
      d.fieldLabels.price,
    ]);
    expect(rows[0].from).toBeNull();
    expect(toText(rows[0])).toBe("Відправлено");
    expect(auditValueText(rows[1].from ?? [])).toMatch(/1\s?599\s?₴/);
    expect(technical.map((field) => field.field)).toEqual([
      "expectedUpdatedAt",
    ]);
  });

  it("prints booleans, lists and empties plainly", () => {
    const { rows } = auditChanges(
      entry({
        action: "staff.updatePermissions",
        entityType: "staff",
        diff: {
          isActive: { to: false },
          permissions: { from: [], to: ["orders:read", "products:write"] },
          phone: { to: null },
        },
      }),
      ALL,
      PERMISSION_LABELS,
    );
    expect(rows.map(toText)).toEqual([
      d.valueNo,
      "Переглядати замовлення, Редагувати товари",
      "—",
    ]);
    expect(auditValueText(rows[1].from ?? [])).toBe("—");
  });

  // Permission keys are machine words: a key the catalogue cannot name (a
  // revoked key, the catalogue not loaded) keeps the whole field technical.
  it("keeps permission keys out of the table when any has no name", () => {
    const changes = (labels?: ReadonlyMap<string, string>) =>
      auditChanges(
        entry({
          action: "staff.updatePermissions",
          entityType: "staff",
          diff: {
            permissions: { from: ["orders:read"], to: ["reviews:write"] },
          },
        }),
        ALL,
        labels,
      );
    for (const result of [changes(), changes(PERMISSION_LABELS)]) {
      expect(result.rows).toEqual([]);
      expect(result.technical.map((field) => field.field)).toEqual([
        "permissions",
      ]);
    }
  });

  it("puts at most three changes under the sentence", () => {
    const line = auditChangesLine(
      ["a", "b", "c", "d", "e"].map((field) => ({
        field,
        label: field,
        from: null,
        to: [{ text: "1" }],
      })),
    );
    expect(line).toBe(`a → 1 · b → 1 · c → 1 · ${d.moreChanges(2)}`);
  });

  // TASK-2562: own-audit routes write context fields as plain values.
  it("reads a plain-value field as «Стало» with «Було» unknown (TASK-2562)", () => {
    const { rows } = auditChanges(
      entry({
        action: "user.changeEmail",
        entityType: "user",
        diff: {
          email: { from: "a@x.ua", to: "b@x.ua" },
          reason: "Клієнт втратив доступ до пошти",
        },
      }),
    );
    expect(rows.find((change) => change.field === "reason")).toEqual({
      field: "reason",
      label: "Причина",
      from: null,
      to: [{ text: "Клієнт втратив доступ до пошти" }],
    });
    expect(auditChangesLine(rows)).toContain(
      d.changeTo("Причина", "Клієнт втратив доступ до пошти"),
    );
  });

  it("reads plain numbers and booleans in words too (TASK-2562)", () => {
    const { rows } = auditChanges(
      entry({ diff: { isActive: true, stock: 12 } }),
    );
    expect(rows.map(toText)).toEqual([d.valueYes, "12"]);
  });
});

describe("auditChanges — names instead of ids (TASK-2534)", () => {
  it("names a bulk «У групу…» group with a link; the ids stay technical", () => {
    const { rows, technical } = auditChanges(
      entry({
        action: "product.setGroupMany",
        entityType: "product",
        entityId: null,
        diff: { ids: { to: [P1, P2] }, groupId: { to: GROUP } },
        refs: [
          ref(P1, "product", "Чохол A"),
          ref(P2, "product", "Чохол B"),
          ref(GROUP, "productGroup", "Чохли MagSafe"),
        ],
      }),
      ALL,
    );

    expect(rows).toEqual([
      {
        field: "groupId",
        label: d.fieldLabels.groupId,
        from: null,
        to: [{ text: "Чохли MagSafe", href: `/product-groups/${GROUP}/edit` }],
      },
    ]);
    expect(technical.map((field) => field.field)).toEqual(["ids"]);
  });

  it("names category and brand of a product.update, linking only what the viewer may open", () => {
    const can = (permission: string) => permission === "categories:read";
    const { rows } = auditChanges(
      entry({
        action: "product.update",
        entityType: "product",
        entityId: P1,
        diff: { categoryId: { to: CAT }, brandId: { to: BRAND } },
        refs: [
          ref(P1, "product", "Чохол A"),
          ref(CAT, "category", "Чохли"),
          ref(BRAND, "brand", "Spigen"),
        ],
      }),
      can,
    );

    expect(rows.map((change) => change.to)).toEqual([
      [{ text: "Чохли", href: `/categories/${CAT}/edit` }],
      [{ text: "Spigen", href: undefined }],
    ]);
  });

  it("marks a deleted record and never links it", () => {
    const { rows } = auditChanges(
      entry({
        action: "homeBlock.update",
        entityType: "homeBlock",
        diff: { carouselId: { to: GROUP }, productId: { to: P1 } },
        refs: [
          ref(GROUP, "carousel", null, true),
          ref(P1, "product", "Скло", true),
        ],
      }),
      ALL,
    );

    expect(rows.map((change) => change.to)).toEqual([
      [{ text: d.refDeleted }],
      [{ text: d.refDeletedName("Скло") }],
    ]);
  });

  it("lists named records, then «ще N»", () => {
    const ids = Array.from(
      { length: 7 },
      (_, index) => `0b9d2f4e-1c2a-4b3d-9e8f-12345678900${index}`,
    );
    const { rows } = auditChanges(
      entry({
        action: "device.bulkUpdateCompat",
        entityType: "device",
        entityId: null,
        diff: { productIds: { to: ids }, mode: { to: "add" } },
        refs: ids.map((id, index) => ref(id, "product", `Чохол ${index + 1}`)),
      }),
    );

    expect(toText(rows[0])).toBe(
      `Чохол 1, Чохол 2, Чохол 3, Чохол 4, Чохол 5, ${d.moreChanges(2)}`,
    );
    expect(toText(rows[1])).toBe(dict.bulkCompat.modeAdd);
  });

  it("names nested records: carousel items, skipped products", () => {
    const { rows } = auditChanges(
      entry({
        action: "carousel.setItems",
        entityType: "carousel",
        diff: {
          items: { to: [{ productId: P1, position: 0 }, { productId: P2 }] },
        },
        refs: [ref(P1, "product", "Чохол A"), ref(P2, "product", "Чохол B")],
      }),
    );
    expect(toText(rows[0])).toBe("Чохол A, Чохол B");
  });

  it("prints a «[N items]» list as a count", () => {
    const { rows } = auditChanges(
      entry({
        action: "device.bulkUpdateCompat",
        entityType: "device",
        diff: { productIds: { to: "[120 items]" } },
      }),
    );
    expect(toText(rows[0])).toBe("120 позицій");
  });

  it("formats kopecks, an instant and a money-journal kind", () => {
    const { rows } = auditChanges(
      entry({
        action: "order.recordReceipt",
        entityType: "order",
        diff: {
          amountKop: { to: 129950 },
          occurredAt: { to: "2026-09-25T09:15:00.000Z" },
          kind: { to: "BANK_TRANSFER" },
          note: { to: "Оплата з рахунку" },
        },
      }),
    );
    expect(toText(rows[0])).toMatch(/1\s?299,5\d?\s?₴/);
    expect(toText(rows[1])).toMatch(/^25\.09\.2026/);
    expect(toText(rows[2])).not.toBe("BANK_TRANSFER");
    expect(toText(rows[3])).toBe("Оплата з рахунку");
  });

  it("summarises an object in the table and keeps its raw shape in details", () => {
    const { rows, technical } = auditChanges(
      entry({
        action: "product.update",
        entityType: "product",
        diff: { attributes: { to: { color: "red", material: "TPU" } } },
      }),
    );
    expect(toText(rows[0])).toBe(d.changedCount(2));
    expect(technical).toEqual([
      { field: "attributes", value: '{"to":{"color":"red","material":"TPU"}}' },
    ]);
  });

  it("does not print the target user id of a template apply when it has no name", () => {
    const { rows, technical } = auditChanges(
      entry({
        action: "permissionTemplate.apply",
        entityType: "permissionTemplate",
        diff: {
          targetUserId: "3f2a9c1e-0b7d-4e5f-9a1b-2c3d4e5f6a7b",
          permissions: { from: ["orders:read"], to: ["orders:read"] },
        },
      }),
      ALL,
      PERMISSION_LABELS,
    );
    expect(rows.map((change) => change.field)).toEqual(["permissions"]);
    expect(technical.map((field) => field.field)).toEqual(["targetUserId"]);
  });

  // The invariant of TASK-2534, over every shape the log is known to hold: no
  // raw key and no uuid in the table — they all land in the technical details.
  it("never lets an unnamed field, an unresolved id or a version token into the table", () => {
    const { rows, technical } = auditChanges(
      entry({
        action: "product.update",
        entityType: "product",
        entityId: P1,
        diff: {
          categoryId: { to: CAT }, // no ref → unresolved
          deviceModelIds: { to: [P2] }, // no ref
          expectedVersion: { to: "a1b2c3" },
          orderedIds: { to: [P1] },
          mediaAssetId: { to: P2 },
          paymentId: { to: P2 },
          emailVerified: { from: true, to: false }, // no label
          type: { to: "PERCENTAGE" }, // enum without a translation
          name: { to: "Чохол" },
        },
      }),
      ALL,
    );

    expect(rows.map((change) => change.field)).toEqual(["name"]);
    for (const change of rows) {
      expect(change.label).not.toBe(change.field);
      expect(auditValueText(change.to)).not.toMatch(UUID_ANYWHERE);
    }
    expect(technical.map((field) => field.field).sort()).toEqual(
      [
        "categoryId",
        "deviceModelIds",
        "emailVerified",
        "expectedVersion",
        "mediaAssetId",
        "orderedIds",
        "paymentId",
        "type",
      ].sort(),
    );
  });
});
