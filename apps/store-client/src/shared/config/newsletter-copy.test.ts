import { dict } from "./dictionary";

/**
 * TASK-2698 — subscribing issues no promo code (owner decision 2026-12-04), so
 * no subscription copy may promise one: not the homepage block, not the /promo
 * block, not the form's success message. A code for subscribers is a
 * post-release task; until it exists, the copy promises news, not discounts.
 */
function strings(node: unknown): string[] {
  if (typeof node === "string") return [node];
  if (node && typeof node === "object") {
    return Object.values(node).flatMap(strings);
  }
  return [];
}

describe("newsletter copy promises no promo code (TASK-2698)", () => {
  const sections = {
    "home.newsletter": dict.home.newsletter,
    "promo.newsletter": dict.promo.newsletter,
    newsletterForm: dict.newsletterForm,
  };

  it.each(Object.entries(sections))("%s", (_name, section) => {
    const texts = strings(section);
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) {
      expect(text).not.toMatch(/промокод/i);
      expect(text).not.toContain("%");
    }
  });

  it("thanks the subscriber and stops there", () => {
    expect(dict.newsletterForm.success).toBe("Дякуємо за підписку!");
  });
});
