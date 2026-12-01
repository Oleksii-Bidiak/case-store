import { act, renderHook } from "@testing-library/react";
import {
  PINNED_SCENARIO_KEY,
  clearPinnedScenario,
  parsePinnedScenario,
  pinScenario,
  readPinnedScenario,
  resolvePinnedScenario,
  setPinnedStep,
  unpinScenario,
  usePinnedScenario,
} from "./pinned-store";
import type { Scenario } from "./types";

const step = (id: string) => ({
  id,
  route: "/orders",
  entry: "/orders",
  do: "",
  expect: "",
});

const ORDERS: Scenario = {
  id: "orders",
  title: "Orders",
  summary: "",
  steps: [step("a"), step("b"), step("c")],
};
const PROMO: Scenario = {
  id: "promo",
  title: "Promo",
  summary: "",
  steps: [step("p")],
};
const REGISTRY = [ORDERS, PROMO] as const;

const stored = () => window.localStorage.getItem(PINNED_SCENARIO_KEY);

beforeEach(() => {
  window.localStorage.clear();
  jest.restoreAllMocks();
});

describe("pinned scenario store (TASK-2570)", () => {
  it("writes the pin under its own key and reads it back", () => {
    pinScenario("orders", 1);

    expect(JSON.parse(stored()!)).toEqual({
      version: 1,
      scenarioId: "orders",
      step: 1,
    });
    expect(readPinnedScenario()).toEqual({
      version: 1,
      scenarioId: "orders",
      step: 1,
    });
  });

  it("replaces the pin when another scenario is pinned", () => {
    pinScenario("orders", 2);
    pinScenario("promo", 0);

    expect(readPinnedScenario()).toMatchObject({
      scenarioId: "promo",
      step: 0,
    });
  });

  it("moves the step of the pinned scenario and does nothing without one", () => {
    setPinnedStep(2);
    expect(stored()).toBeNull();

    pinScenario("orders", 0);
    setPinnedStep(2);
    expect(readPinnedScenario()).toMatchObject({
      scenarioId: "orders",
      step: 2,
    });
  });

  it("forgets the pin on unpin and on clear", () => {
    pinScenario("orders", 1);
    unpinScenario();
    expect(stored()).toBeNull();
    expect(readPinnedScenario()).toBeNull();

    pinScenario("orders", 1);
    clearPinnedScenario();
    expect(stored()).toBeNull();
    expect(readPinnedScenario()).toBeNull();
  });

  it("returns the same snapshot object until the stored value changes", () => {
    pinScenario("orders", 1);
    const first = readPinnedScenario();
    expect(readPinnedScenario()).toBe(first);

    setPinnedStep(2);
    expect(readPinnedScenario()).not.toBe(first);
  });

  it.each([
    ["not JSON", "{oops"],
    ["a foreign value", JSON.stringify({ hello: "world" })],
    [
      "another version",
      JSON.stringify({ version: 2, scenarioId: "orders", step: 0 }),
    ],
    [
      "a non-integer step",
      JSON.stringify({ version: 1, scenarioId: "orders", step: 1.5 }),
    ],
    ["a missing id", JSON.stringify({ version: 1, step: 0 })],
    ["null", "null"],
    ["an array", "[1,2]"],
  ])("treats %s as nothing pinned", (_label, raw) => {
    window.localStorage.setItem(PINNED_SCENARIO_KEY, raw);
    expect(parsePinnedScenario(raw)).toBeNull();
    expect(readPinnedScenario()).toBeNull();
  });

  describe("when localStorage throws", () => {
    it("reads nothing and writes nothing, without throwing", () => {
      jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
        throw new Error("SecurityError");
      });
      jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
      jest.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
        throw new Error("SecurityError");
      });

      expect(readPinnedScenario()).toBeNull();
      expect(() => pinScenario("orders", 1)).not.toThrow();
      expect(() => setPinnedStep(1)).not.toThrow();
      expect(() => unpinScenario()).not.toThrow();
      expect(() => clearPinnedScenario()).not.toThrow();
    });

    it("survives the localStorage accessor itself throwing", () => {
      const original = Object.getOwnPropertyDescriptor(window, "localStorage");
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get() {
          throw new Error("SecurityError");
        },
      });
      try {
        expect(readPinnedScenario()).toBeNull();
        expect(() => pinScenario("orders", 1)).not.toThrow();
        expect(() => clearPinnedScenario()).not.toThrow();
      } finally {
        Object.defineProperty(window, "localStorage", original!);
      }
    });
  });
});

describe("resolvePinnedScenario", () => {
  it("finds the scenario in the registry", () => {
    expect(
      resolvePinnedScenario(
        { version: 1, scenarioId: "orders", step: 1 },
        REGISTRY,
      ),
    ).toEqual({ scenario: ORDERS, step: 1 });
  });

  it("pins nothing for an id the registry does not have", () => {
    expect(
      resolvePinnedScenario(
        { version: 1, scenarioId: "gone", step: 0 },
        REGISTRY,
      ),
    ).toBeNull();
    expect(resolvePinnedScenario(null, REGISTRY)).toBeNull();
  });

  it("clamps the step into the scenario", () => {
    expect(
      resolvePinnedScenario(
        { version: 1, scenarioId: "orders", step: 9 },
        REGISTRY,
      )?.step,
    ).toBe(2);
    expect(
      resolvePinnedScenario(
        { version: 1, scenarioId: "orders", step: -3 },
        REGISTRY,
      )?.step,
    ).toBe(0);
  });
});

describe("usePinnedScenario", () => {
  it("follows pin, step and unpin made in this tab", () => {
    const { result } = renderHook(() => usePinnedScenario(REGISTRY));
    expect(result.current).toBeNull();

    act(() => pinScenario("orders", 0));
    expect(result.current).toEqual({ scenario: ORDERS, step: 0 });

    act(() => setPinnedStep(5));
    expect(result.current).toEqual({ scenario: ORDERS, step: 2 });

    act(() => unpinScenario());
    expect(result.current).toBeNull();
  });

  it("follows a change made in another tab (the storage event)", () => {
    const { result } = renderHook(() => usePinnedScenario(REGISTRY));

    act(() => {
      window.localStorage.setItem(
        PINNED_SCENARIO_KEY,
        JSON.stringify({ version: 1, scenarioId: "promo", step: 0 }),
      );
      window.dispatchEvent(
        new StorageEvent("storage", { key: PINNED_SCENARIO_KEY }),
      );
    });
    expect(result.current).toEqual({ scenario: PROMO, step: 0 });
  });

  it("ignores a stored id the registry does not know", () => {
    window.localStorage.setItem(
      PINNED_SCENARIO_KEY,
      JSON.stringify({ version: 1, scenarioId: "gone", step: 0 }),
    );
    const { result } = renderHook(() => usePinnedScenario(REGISTRY));
    expect(result.current).toBeNull();
  });
});
