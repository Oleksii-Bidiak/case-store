import type { AuditEntry } from "@/entities/audit";
import { dict } from "@/shared/config";
import {
  auditObjectName,
  auditSentence,
  auditSentenceText,
} from "./audit-sentence";

const d = dict.auditLog;

const ORDER_ID = "7c1e4b2a-0000-4000-8000-000000000001";
const PRODUCT_ID = "0b9d2f4e-1c2a-4b3d-9e8f-123456789abc";
const P2 = "7a1c0e2d-3b4a-4c5d-8e9f-abcdef012345";
const GROUP_ID = "3f2e9a10-55b1-4c6d-9e0f-1234567890ab";

const ALL = () => true;

function entry(overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    id: "1",
    actorId: "u",
    actorEmail: "a@b.c",
    actorRole: "MANAGER",
    action: "order.updateStatus",
    entityType: "order",
    entityId: ORDER_ID,
    summary: null,
    diff: null,
    createdAt: "2026-09-25T11:32:00.000Z",
    refs: [],
    ...overrides,
  };
}

describe("auditSentence — «що зроблено + з чим» (TASK-1068)", () => {
  it("reads the verb, the noun and the short number, linking the object", () => {
    expect(auditSentence(entry(), ALL)).toEqual({
      verb: "Змінено статус",
      raw: false,
      object: {
        text: "замовлення #7C1E4B2A",
        href: `/orders/${ORDER_ID}`,
      },
      count: null,
    });
  });

  it("links only when the viewer may open the target (TASK-2534)", () => {
    expect(auditSentence(entry(), () => false).object).toEqual({
      text: "замовлення #7C1E4B2A",
    });
    // The default is no links at all — for plain-text callers.
    expect(auditSentence(entry()).object?.href).toBeUndefined();
  });

  it("names but does not link a type the panel has no page for", () => {
    expect(
      auditSentence(
        entry({ action: "payment.refund", entityType: "payment" }),
        ALL,
      ).object,
    ).toEqual({ text: `${d.entityNouns.payment} #7C1E4B2A` });
  });

  it("gives a settings singleton no «#00000000» number", () => {
    const sentence = auditSentence(
      entry({
        action: "siteContact.update",
        entityType: "siteContact",
        entityId: "00000000-0000-0000-0000-000000000001",
      }),
    );
    expect(sentence.object?.text).not.toMatch(/#/);
  });

  it("falls back to the raw key for a verb it cannot name", () => {
    const sentence = auditSentence(
      entry({ action: "warehouse.rebalance", entityType: "warehouse" }),
    );
    expect(sentence.raw).toBe(true);
    expect(sentence.verb).toBe("warehouse.rebalance");
  });
});

describe("auditSentence — the object by name (TASK-2534)", () => {
  const productUpdate = (ref: AuditEntry["refs"][number]) =>
    entry({
      action: "product.update",
      entityType: "product",
      entityId: PRODUCT_ID,
      refs: [ref],
    });

  it("names the object from its ref and links it", () => {
    expect(
      auditSentence(
        productUpdate({
          id: PRODUCT_ID,
          type: "product",
          name: "Чохол Silicone",
          deleted: false,
        }),
        ALL,
      ).object,
    ).toEqual({
      text: "товар «Чохол Silicone»",
      href: `/products/${PRODUCT_ID}`,
    });
  });

  it("says a soft-deleted object is deleted, by name, without a link", () => {
    expect(
      auditSentence(
        productUpdate({
          id: PRODUCT_ID,
          type: "product",
          name: "Чохол Silicone",
          deleted: true,
        }),
        ALL,
      ).object,
    ).toEqual({ text: d.refDeletedName("товар «Чохол Silicone»") });
  });

  it("keeps the short number for an object that is gone", () => {
    expect(
      auditSentence(
        entry({
          action: "carousel.update",
          entityType: "carousel",
          entityId: PRODUCT_ID,
          refs: [
            { id: PRODUCT_ID, type: "carousel", name: null, deleted: true },
          ],
        }),
        ALL,
      ).object,
    ).toEqual({ text: d.refDeletedName("карусель #0B9D2F4E") });
  });

  it("uses the ref's own noun when the row is keyed by another record", () => {
    // `PATCH /addon-services/templates/category/:categoryId` is about a category.
    expect(
      auditSentence(
        entry({
          action: "addonService.setCategoryTemplate",
          entityType: "addonService",
          entityId: GROUP_ID,
          refs: [
            { id: GROUP_ID, type: "category", name: "Чохли", deleted: false },
          ],
        }),
        ALL,
      ).object,
    ).toEqual({
      text: "категорія «Чохли»",
      href: `/categories/${GROUP_ID}/edit`,
    });
  });

  it("counts the subjects of a bulk action instead of naming a lone noun", () => {
    const bulk = entry({
      action: "product.setGroupMany",
      entityType: "product",
      entityId: null,
      diff: {
        ids: { to: [PRODUCT_ID, P2, GROUP_ID] },
        groupId: { to: GROUP_ID },
      },
    });
    const sentence = auditSentence(bulk);
    expect(sentence.object).toBeNull();
    expect(sentence.count).toBe("3 товари");
    expect(auditSentenceText(bulk)).toBe(
      `${d.actionVerbs.setGroupMany.charAt(0).toLocaleUpperCase("uk")}${d.actionVerbs.setGroupMany.slice(1)} · 3 товари`,
    );
  });

  it("counts a list the log kept only as «[N items]»", () => {
    expect(
      auditSentence(
        entry({
          action: "category.setStatusMany",
          entityType: "category",
          entityId: null,
          diff: { ids: { to: "[120 items]" }, isActive: { to: true } },
        }),
      ).count,
    ).toBe("120 категорій");
  });
});

describe("auditObjectName — the «Об'єкт» cell", () => {
  it("is the name, never the full uuid", () => {
    expect(
      auditObjectName(
        entry({
          entityId: PRODUCT_ID,
          refs: [
            { id: PRODUCT_ID, type: "product", name: "Скло", deleted: false },
          ],
        }),
      ),
    ).toBe("Скло");
    expect(auditObjectName(entry())).toBe("#7C1E4B2A");
    expect(auditObjectName(entry({ entityId: null }))).toBeNull();
  });
});
