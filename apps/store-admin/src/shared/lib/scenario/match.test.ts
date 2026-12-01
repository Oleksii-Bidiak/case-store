import { matchRoute, scenariosForPath, stepsOnPath } from "./match";
import type { Scenario } from "./types";

describe("matchRoute", () => {
  it.each([
    ["/orders/[id]", "/orders/new"],
    ["/orders/[id]", "/orders/new?copyOf=o1"],
    ["/staff/[id]", "/staff/templates"],
  ])("leaves the literal page %s ≠ %s to itself", (pattern, pathname) => {
    expect(matchRoute(pattern, pathname)).toBe(false);
    expect(matchRoute(new URL(pathname, "http://x").pathname, pathname)).toBe(
      true,
    );
  });

  it.each([
    ["/returns", "/returns"],
    ["/returns", "/returns/"],
    ["/returns", "/returns?status=APPROVED"],
    ["/returns/[id]", "/returns/abc"],
    ["/returns/[id]", "/returns/abc/"],
    ["/returns/[id]", "/returns/abc?tab=money#return-money"],
    ["/devices/models/[id]/coverage", "/devices/models/m1/coverage"],
    ["/", "/"],
  ])("%s matches %s", (pattern, pathname) => {
    expect(matchRoute(pattern, pathname)).toBe(true);
  });

  it.each([
    ["/returns", "/returns/abc"],
    ["/returns/[id]", "/returns"],
    ["/returns/[id]", "/returns//"],
    ["/returns/[id]", "/orders/abc"],
    ["/returns/[id]", "/returns/abc/extra"],
    ["/", "/orders"],
    ["/orders", "/"],
  ])("%s does not match %s", (pattern, pathname) => {
    expect(matchRoute(pattern, pathname)).toBe(false);
  });
});

const step = (id: string, route: string, surface?: "storefront") => ({
  id,
  route,
  entry: route.replace(/\/\[[^\]]+\].*$/, "") || "/",
  do: "",
  expect: "",
  ...(surface ? { surface } : {}),
});

const RETURNS: Scenario = {
  id: "returns",
  title: "Returns",
  summary: "",
  steps: [
    step("a", "/orders/[id]"),
    step("b", "/returns/[id]"),
    step("c", "/returns/[id]", "storefront"),
    step("d", "/returns/[id]"),
  ],
};
const PROMO: Scenario = {
  id: "promo",
  title: "Promo",
  summary: "",
  steps: [step("p", "/discounts")],
};
const STAFF: Scenario = {
  id: "staff",
  title: "Staff",
  summary: "",
  steps: [step("s", "/orders/[id]")],
};

describe("stepsOnPath", () => {
  it("returns every step done on this screen, by index", () => {
    expect(stepsOnPath(RETURNS, "/returns/r1")).toEqual([1, 3]);
    expect(stepsOnPath(RETURNS, "/orders/o1")).toEqual([0]);
  });

  it("never marks a step done outside the panel", () => {
    expect(stepsOnPath(RETURNS, "/returns/r1")).not.toContain(2);
  });

  it("is empty on a screen the scenario does not visit", () => {
    expect(stepsOnPath(RETURNS, "/returns")).toEqual([]);
  });
});

describe("scenariosForPath", () => {
  it("splits the registry into here and rest, keeping its order", () => {
    const { here, rest } = scenariosForPath(
      [PROMO, RETURNS, STAFF],
      "/orders/o1",
    );
    expect(here.map((s) => s.id)).toEqual(["returns", "staff"]);
    expect(rest.map((s) => s.id)).toEqual(["promo"]);
  });

  it("puts everything in rest on a screen no scenario visits", () => {
    const { here, rest } = scenariosForPath([PROMO, RETURNS], "/brands");
    expect(here).toEqual([]);
    expect(rest.map((s) => s.id)).toEqual(["promo", "returns"]);
  });
});
