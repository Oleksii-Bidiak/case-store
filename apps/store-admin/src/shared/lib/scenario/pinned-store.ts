import { useMemo, useSyncExternalStore } from "react";
import type { Scenario } from "./types";

/**
 * The pinned onboarding scenario (TASK-2570, «Вести мене») — which scenario
 * follows the person around as a panel, and on which step they are.
 *
 * ── This browser only ───────────────────────────────────────────────────────
 * One localStorage key, no API: a pin is a reading aid, not data. Sign-out
 * forgets it ({@link clearPinnedScenario}) so the next person on a shared
 * computer does not inherit someone else's panel.
 *
 * ── The step is an index ────────────────────────────────────────────────────
 * Several steps happen on one screen (the order card), so the address cannot
 * tell them apart. Only «Далі» moves the step; navigating never does.
 *
 * ── Validation needs the registry ───────────────────────────────────────────
 * The scenarios live in a widget, and shared must not import widgets — so the
 * store keeps the raw record and {@link usePinnedScenario} /
 * {@link resolvePinnedScenario} take the list: an unknown id means nothing is
 * pinned, a step out of range is clamped.
 *
 * ── Storage failures are not errors ─────────────────────────────────────────
 * Private mode, a full quota or disabled storage throw on access. Then nothing
 * is pinned and pinning does nothing — the panel never breaks a page.
 */

export const PINNED_SCENARIO_KEY = "admin.scenario.pinned";
export const PINNED_SCENARIO_VERSION = 1;

export interface PinnedScenarioRecord {
  version: typeof PINNED_SCENARIO_VERSION;
  scenarioId: string;
  step: number;
}

export interface PinnedScenario {
  scenario: Scenario;
  /** Index into `scenario.steps`, within its bounds. */
  step: number;
}

const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function readRaw(): string | null {
  try {
    return storage()?.getItem(PINNED_SCENARIO_KEY) ?? null;
  } catch {
    return null;
  }
}

/** A stored blob → a record, or `null` for anything foreign or corrupted. */
export function parsePinnedScenario(
  raw: string | null,
): PinnedScenarioRecord | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const record = value as Record<string, unknown>;
    if (
      record.version !== PINNED_SCENARIO_VERSION ||
      typeof record.scenarioId !== "string" ||
      typeof record.step !== "number" ||
      !Number.isInteger(record.step)
    ) {
      return null;
    }
    return {
      version: PINNED_SCENARIO_VERSION,
      scenarioId: record.scenarioId,
      step: record.step,
    };
  } catch {
    return null;
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

function write(record: PinnedScenarioRecord | null): void {
  try {
    const store = storage();
    if (!store) return;
    if (record) store.setItem(PINNED_SCENARIO_KEY, JSON.stringify(record));
    else store.removeItem(PINNED_SCENARIO_KEY);
  } catch {
    // Quota, private mode, disabled storage — keep working, stop remembering.
  }
  emit();
}

// The snapshot must be referentially stable between changes, or
// useSyncExternalStore re-renders forever: parse once per distinct raw value.
let cachedRaw: string | null = null;
let cachedRecord: PinnedScenarioRecord | null = null;

/** The stored record as it is now (no registry check). */
export function readPinnedScenario(): PinnedScenarioRecord | null {
  const raw = readRaw();
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedRecord = parsePinnedScenario(raw);
  }
  return cachedRecord;
}

/** Pin `scenarioId` on `step`, replacing whatever was pinned. */
export function pinScenario(scenarioId: string, step: number): void {
  write({
    version: PINNED_SCENARIO_VERSION,
    scenarioId,
    step: Math.max(0, Math.trunc(step)),
  });
}

/** Move the pinned scenario to `step`. Nothing pinned — nothing to move. */
export function setPinnedStep(step: number): void {
  const current = readPinnedScenario();
  if (!current) return;
  pinScenario(current.scenarioId, step);
}

/** «×» — the panel goes away until pinned again from «Довідка → Сценарії». */
export function unpinScenario(): void {
  write(null);
}

/**
 * Forget the pin in this browser. Called from every sign-out next to
 * `clearRegistrySettings()`: the key is not per user.
 */
export function clearPinnedScenario(): void {
  write(null);
}

/** A record checked against the registry: unknown id → `null`, step clamped. */
export function resolvePinnedScenario(
  record: PinnedScenarioRecord | null,
  scenarios: readonly Scenario[],
): PinnedScenario | null {
  if (!record) return null;
  const scenario = scenarios.find((s) => s.id === record.scenarioId);
  if (!scenario || scenario.steps.length === 0) return null;
  const step = Math.min(Math.max(record.step, 0), scenario.steps.length - 1);
  return { scenario, step };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another tab pinned, moved or closed the scenario.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === PINNED_SCENARIO_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The server cannot see localStorage — nothing is pinned during SSR. */
const serverSnapshot = (): PinnedScenarioRecord | null => null;

/**
 * The pinned scenario of this browser, checked against `scenarios`, or `null`.
 * The help sheet and the panel both read it — no context needed.
 */
export function usePinnedScenario(
  scenarios: readonly Scenario[],
): PinnedScenario | null {
  const record = useSyncExternalStore(
    subscribe,
    readPinnedScenario,
    serverSnapshot,
  );
  return useMemo(
    () => resolvePinnedScenario(record, scenarios),
    [record, scenarios],
  );
}
