import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract test for the fixed-bottom-bar reserve in globals.css (TASK-864).
 *
 * The cart / checkout `MobilePayBar` is `position: fixed` below `md`, the PDP
 * `MobileAtcBar` below `lg`. A padding on the page view only protects the
 * page's own blocks — the site footer renders after it, so at the end of the
 * scroll the bar covered the footer's last row (payment chips). The reserve
 * therefore lives on <body>, after the footer, and exists only while a bar is
 * mounted. It is the bar's MEASURED height (`--mobile-bar-inset`), read below
 * `lg` (TASK-2614): the pay bar measures 0 from `md`, so 768–1023 gets nothing
 * there. jsdom has no layout (and no `:has()`), so the measurement itself is a
 * browser check (qa-recheck SF-CART-23 / SF-CHK-33 / SF-PDP-45, e2e
 * preview.spec.ts); what is pinned here is the rule's shape.
 */

const css = readFileSync(join(__dirname, "globals.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

describe("globals.css — room for a fixed bottom bar (TASK-864)", () => {
  const match = /body:has\(\[data-mobile-bar\]\)\s*\{([\s\S]*?\})\s*\}/.exec(
    css,
  );

  it("pads <body> while a bar marked data-mobile-bar is mounted", () => {
    expect(match).not.toBeNull();
  });

  it("reserves the bar's measured height below lg only (TASK-2614)", () => {
    const body = squash(match![1]);
    expect(body).toMatch(/^@variant max-lg \{/);
    expect(body).toContain("padding-bottom: var(--mobile-bar-inset, 0px);");
  });

  it("keeps the rule inside @layer base so utilities still win", () => {
    const layerStart = css.indexOf("@layer base {");
    const ruleAt = css.indexOf("body:has([data-mobile-bar])");
    expect(layerStart).toBeGreaterThanOrEqual(0);
    expect(ruleAt).toBeGreaterThan(layerStart);
    // The base block closes before the next top-level section (scrollbars).
    expect(ruleAt).toBeLessThan(css.indexOf("scrollbar-width: thin"));
  });
});

/**
 * TASK-1771 — the toaster clears the bar. `<Toaster clearMobileBar />` binds
 * sonner's bottom offsets to these two properties; a mounted bar publishes its
 * measured height as `--mobile-bar-inset`. The inset may be read below `lg`
 * only (TASK-2614: the PDP buy bar is drawn up to `lg`; the pay bar measures 0
 * from `md`) — desktop placement must not move. The on-screen result (the
 * toast above «Оформити замовлення» at 390, above «Купити» at 768) is a
 * browser check; the rules' shape is pinned here.
 */
describe("globals.css — toasts clear a fixed bottom bar (TASK-1771)", () => {
  // Whitespace-insensitive, including inside a wrapped `calc( … )`.
  const flat = squash(css).replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");

  it("keeps sonner's default offsets, on the spacing scale, at every width", () => {
    expect(flat).toContain(
      ":root { --toast-offset-bottom: --spacing(6); --toast-mobile-offset-bottom: --spacing(4); }",
    );
  });

  it("adds the published bar height below lg only (TASK-2614)", () => {
    expect(flat).toContain(
      ":root { @variant max-lg { --toast-offset-bottom: calc(--spacing(6) + var(--mobile-bar-inset, 0px)); --toast-mobile-offset-bottom: calc(--spacing(4) + var(--mobile-bar-inset, 0px)); } }",
    );
    // …and nowhere else: one read per offset, both inside that block — plus
    // the <body> reserve (pinned above) and the preview bar's utility
    // (TASK-669/TASK-2558, pinned in the next test), all below lg.
    expect(flat.match(/var\(--mobile-bar-inset/g)).toHaveLength(4);
    expect(flat).not.toMatch(/max-md \{[^{}]*--mobile-bar-inset/);
  });

  it("lets the preview bar ride above the fixed bar, below lg (TASK-669/TASK-2558)", () => {
    // The PDP buy bar lives up to `lg` (`lg:hidden`); a `max-md` read left the
    // preview bar over it at 768–1023. The pay bar dissolves from `md` and
    // measures 0, so the wider read changes nothing on cart / checkout.
    expect(flat).toContain(
      "@utility bottom-above-mobile-bar { bottom: 0; @variant max-lg { bottom: var(--mobile-bar-inset, 0px); } }",
    );
  });

  it("lives inside @layer base, after the body reserve", () => {
    const at = css.indexOf("--toast-offset-bottom: --spacing(6);");
    expect(at).toBeGreaterThan(css.indexOf("body:has([data-mobile-bar])"));
    expect(at).toBeLessThan(css.indexOf("scrollbar-width: thin"));
  });
});
