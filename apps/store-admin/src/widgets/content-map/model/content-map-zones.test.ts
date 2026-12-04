import { siteContactSchema } from "@/features/site-contact-form";
import { PageEntityKind } from "@/entities/page";
import { HomeBlockType } from "@/entities/home-block";
import { dict } from "@/shared/config";
import {
  CONTENT_MAP_TABS,
  CONTENT_MAP_ZONES,
  CONTENT_MAP_ZONE_BY_ID,
  type ContentMapZoneId,
} from "./content-map-zones";

describe("content-map config (TASK-264-A; tabs since wave 198, TASK-1076)", () => {
  it("keeps every zone the map ever had, with unique ids, plus the three new ones", () => {
    const ids = CONTENT_MAP_ZONES.map((zone) => zone.id);
    expect(new Set(ids).size).toBe(ids.length);
    const required: ContentMapZoneId[] = [
      "announcement-bar",
      "hero-slide",
      "promo-tile",
      "promo-banner",
      "faq",
      "legal-pages",
      "info-pages",
      "hub-pages",
      "blog",
      "site-contact",
      "seo-settings",
      "promo-codes",
      // Wave 198: carousels as home zones, sale products on «Акції».
      "carousel-tabs",
      "carousel-rails",
      "sale-products",
      // TASK-664: the homepage as blocks.
      "home-blocks",
      // TASK-2698: the subscribe form, on the homepage and on «Акції».
      "newsletter",
    ];
    expect(new Set(ids)).toEqual(new Set(required));
  });

  it("has the six storefront pages as tabs, with the artboard's zone counts", () => {
    expect(CONTENT_MAP_TABS.map((tab) => [tab.id, tab.zones.length])).toEqual([
      ["home", 9],
      ["all", 4],
      ["promo", 3],
      ["info", 2],
      ["blog", 1],
      ["legal", 1],
    ]);
  });

  it("puts every zone on at least one tab, and every tab zone resolves", () => {
    const listed = new Set(
      CONTENT_MAP_TABS.flatMap((tab) => tab.zones.map((zone) => zone.id)),
    );
    for (const zone of CONTENT_MAP_ZONES) expect(listed).toContain(zone.id);
    for (const id of listed) expect(CONTENT_MAP_ZONE_BY_ID[id]).toBeDefined();
  });

  it("numbers schema blocks only with zones that exist on that tab", () => {
    for (const tab of CONTENT_MAP_TABS) {
      const numbers = tab.blocks.flatMap((block) =>
        "row" in block
          ? block.row.map((cell) => cell.zone)
          : block.zone
            ? [block.zone]
            : [],
      );
      for (const n of numbers) {
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(tab.zones.length);
      }
    }
  });

  it("page zones deep-link with a ?kind= param matching their counted kind", () => {
    const pageZones = CONTENT_MAP_ZONES.filter(
      (zone) => zone.source.kind === "pages",
    );
    expect(pageZones).toHaveLength(3);
    for (const zone of pageZones) {
      if (zone.source.kind !== "pages") continue;
      expect(zone.targetHref).toBe(`/pages?kind=${zone.source.pageKind}`);
    }
    expect(
      pageZones.map((zone) =>
        zone.source.kind === "pages" ? zone.source.pageKind : null,
      ),
    ).toEqual(
      expect.arrayContaining([
        PageEntityKind.LEGAL,
        PageEntityKind.INFO,
        PageEntityKind.HUB,
      ]),
    );
  });

  it("banner zones deep-link with a ?placement= param matching their placement", () => {
    for (const zone of CONTENT_MAP_ZONES) {
      if (zone.source.kind !== "banner") continue;
      expect(zone.targetHref).toBe(
        `/banners?placement=${zone.source.placement}`,
      );
    }
  });

  // TASK-720: one slot, one name.
  it("names each banner zone exactly as the Banners screen names its placement", () => {
    const bannerZones = CONTENT_MAP_ZONES.filter(
      (zone) => zone.source.kind === "banner",
    );
    expect(bannerZones).toHaveLength(4);
    for (const zone of bannerZones) {
      if (zone.source.kind !== "banner") continue;
      const { placement } = zone.source;
      expect(zone.sourceLabel).toBe(dict.banners.placements[placement]);
      expect(zone.sourceLabel).toBe(dict.bannerForm.placements[placement]);
    }
  });

  it("puts the storefront /promo page on the map, pointing at /discounts", () => {
    const promo = CONTENT_MAP_ZONE_BY_ID["promo-codes"];
    expect(promo.targetHref).toBe("/discounts");
    expect(promo.sitePath).toBe("/promo");
    expect(
      CONTENT_MAP_TABS.find((tab) => tab.id === "promo")?.zones[0].id,
    ).toBe("promo-codes");
  });

  it("offers «на сайті» only for zones visible on a page", () => {
    expect(CONTENT_MAP_ZONE_BY_ID["seo-settings"].sitePath).toBeNull();
    expect(CONTENT_MAP_ZONE_BY_ID["hub-pages"].sitePath).toBeNull();
    expect(CONTENT_MAP_ZONE_BY_ID.blog.sitePath).toBe("/blog");
  });

  // TASK-664: where carousels stand — and the page's sections — are set on /home.
  it("sends the homepage zone and both carousel zones to «Головна» (/home)", () => {
    for (const id of [
      "home-blocks",
      "carousel-tabs",
      "carousel-rails",
    ] as const) {
      expect(CONTENT_MAP_ZONE_BY_ID[id].targetHref).toBe("/home");
      expect(CONTENT_MAP_ZONE_BY_ID[id].targetLabel).toBe(dict.nav.home);
    }
    expect(CONTENT_MAP_ZONE_BY_ID["home-blocks"].source).toEqual({
      kind: "home-blocks",
    });
    expect(CONTENT_MAP_TABS[0].zones[0].id).toBe("home-blocks");
  });

  // TASK-2698: one switch — the NEWSLETTER block on «Головна» — rules the
  // subscribe form on both storefront pages, so the zone stands on both tabs
  // and links to that switch.
  it("puts the subscribe form on «Головна» and «Акції», linked to the block's switch", () => {
    const zone = CONTENT_MAP_ZONE_BY_ID.newsletter;
    expect(zone.sourceLabel).toBe("Підписка на розсилку");
    expect(zone.targetLabel).toBe(dict.nav.home);
    expect(zone.targetHref).toBe("/home");
    expect(zone.sitePath).toBe("/");
    expect(zone.source).toEqual({
      kind: "home-block-type",
      type: HomeBlockType.NEWSLETTER,
    });

    const tabZones = (id: string) =>
      CONTENT_MAP_TABS.find((tab) => tab.id === id)!.zones.map((z) => z.id);
    const home = tabZones("home");
    expect(home.indexOf("newsletter")).toBe(home.indexOf("site-contact") - 1);
    const promo = tabZones("promo");
    expect(promo.indexOf("newsletter")).toBe(
      promo.indexOf("sale-products") + 1,
    );
  });

  it("draws the subscribe block in both page schemas above the footer", () => {
    for (const id of ["home", "promo"]) {
      const tab = CONTENT_MAP_TABS.find((t) => t.id === id)!;
      const number = tab.zones.findIndex((z) => z.id === "newsletter") + 1;
      const labels = tab.blocks.map((block) =>
        "row" in block ? null : block.label,
      );
      const at = tab.blocks.findIndex(
        (block) => !("row" in block) && block.zone === number,
      );
      expect(at).toBeGreaterThan(-1);
      expect(labels[at + 1]).toBe(dict.contentMap.blocks.footer);
    }
  });

  it("every zone exposes non-empty labels", () => {
    for (const zone of CONTENT_MAP_ZONES) {
      expect(zone.sourceLabel.trim()).not.toBe("");
      expect(zone.targetLabel.trim()).not.toBe("");
      expect(zone.appliesTo.trim()).not.toBe("");
    }
  });

  // TASK-721: the map once promised an address the Contacts form has no field
  // for. The zone now SAYS what is filled; its words must cover exactly the
  // form's fields — checked against the form's own schema.
  it("describes only what the Contacts form edits", () => {
    const p = dict.contentMap.contactParts;
    const wordForField: Record<string, string> = {
      email: p.email,
      phone: p.phone,
      workingHours: p.hours,
      viberLink: p.messengers(1),
      telegramLink: p.messengers(1),
      instagramLink: p.instagram,
    };
    expect(new Set(Object.keys(siteContactSchema.shape))).toEqual(
      new Set(Object.keys(wordForField)),
    );
    expect(Object.values(p).join(" ")).not.toMatch(/адрес/i);
  });

  it("titles the page with the sidebar item's name", () => {
    expect(dict.contentMap.heading).toBe(dict.nav.contentMap);
    expect(dict.contentMap.metaTitle.startsWith(dict.nav.contentMap)).toBe(
      true,
    );
  });
});
