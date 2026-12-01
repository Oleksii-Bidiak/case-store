import { dict, type AdminDictionary } from "@/shared/config";
import type { UiLabel } from "./types";

type Dictionary = AdminDictionary;

/** A leaf the screen renders: a string, or a function that returns one. */
type Leaf = string | ((...args: never[]) => string);

/** Top-level blocks that are objects (`brand` is a bare string). */
export type UiBlock = {
  [B in keyof Dictionary]: Dictionary[B] extends string ? never : B;
}[keyof Dictionary];

/** Keys of `block` whose value is a renderable leaf. */
export type UiKey<B extends UiBlock> = {
  [K in keyof Dictionary[B]]: Dictionary[B][K] extends Leaf ? K : never;
}[keyof Dictionary[B]] &
  string;

/** The leaf's parameters for a function, nothing for a string. */
export type UiArgs<
  B extends UiBlock,
  K extends UiKey<B>,
> = Dictionary[B][K] extends (...args: infer P) => string ? P : [];

/** Second-level keys of `block` that are objects (sub-blocks), not leaves. */
export type UiSub<B extends UiBlock> = {
  [K in keyof Dictionary[B]]: Dictionary[B][K] extends Leaf
    ? never
    : Dictionary[B][K] extends object
      ? K
      : never;
}[keyof Dictionary[B]] &
  string;

/**
 * String leaves of the sub-block `sub` — a sub-block may mix them with
 * functions (`common.registry`, `products.bulk`); only the strings are names.
 */
export type UiSubKey<B extends UiBlock, S extends UiSub<B>> = {
  [K in keyof Dictionary[B][S]]: Dictionary[B][S][K] extends string ? K : never;
}[keyof Dictionary[B][S]] &
  string;

function leafText(value: unknown, args: readonly unknown[], key: string) {
  if (typeof value === "string") return value;
  if (typeof value === "function") {
    const text: unknown = (value as (...a: unknown[]) => unknown)(...args);
    if (typeof text === "string") return text;
  }
  // Unreachable through the types — kept so a bad cast fails loudly.
  throw new Error(`ui(): "${key}" is not a string leaf of the dictionary`);
}

/**
 * An on-screen name by its dictionary key: `ui("returns", "createAction")` →
 * `{ key: "returns.createAction", text: "Оформити повернення" }`. A function
 * leaf takes its own arguments: `ui("returns", "decideHeading", false)`.
 *
 * Typed one block at a time on purpose — a recursive path type over the whole
 * 9k-line dictionary is what TypeScript would choke on.
 */
export function ui<B extends UiBlock, K extends UiKey<B>>(
  block: B,
  key: K,
  ...args: UiArgs<B, K>
): UiLabel {
  const path = `${block}.${key}`;
  const value = (dict[block] as Record<string, unknown>)[key];
  const text = leafText(value, args, path);
  return args.length > 0 ? { key: path, text, args } : { key: path, text };
}

/**
 * A name one level deeper: `ui3("orderStatus", "paymentLabels", "REFUNDED")`
 * → «Кошти повернено». String leaves only — no third-level function is named
 * by a scenario yet; the sub-block itself may hold functions too.
 */
export function ui3<
  B extends UiBlock,
  S extends UiSub<B>,
  K extends UiSubKey<B, S>,
>(block: B, sub: S, key: K): UiLabel {
  const path = `${block}.${sub}.${key}`;
  const group = (dict[block] as Record<string, unknown>)[sub] as Record<
    string,
    unknown
  >;
  return { key: path, text: leafText(group[key], [], path) };
}

/**
 * Runtime lookup by a `"a.b[.c]"` path — the value as the dictionary holds
 * it (string, function, object), or `undefined` when the path is not there.
 * For guards that check stored labels against the live dictionary.
 */
export function resolveUiKey(key: string): unknown {
  let node: unknown = dict;
  for (const part of key.split(".")) {
    if (node === null || typeof node !== "object" || !(part in node)) {
      return undefined;
    }
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

/**
 * The text a stored label should show TODAY: its key resolved and, for a
 * function leaf, applied to the stored arguments. `undefined` when the key is
 * gone or is not a string leaf.
 */
export function resolveUiText(label: UiLabel): string | undefined {
  const value = resolveUiKey(label.key);
  if (typeof value === "string") return value;
  if (typeof value === "function") {
    const text: unknown = (value as (...a: unknown[]) => unknown)(
      ...(label.args ?? []),
    );
    return typeof text === "string" ? text : undefined;
  }
  return undefined;
}
