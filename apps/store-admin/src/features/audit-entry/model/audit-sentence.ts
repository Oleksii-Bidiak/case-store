import type { AuditEntry } from "@/entities/audit";
import { formatOrderNumber } from "@/entities/order";
import { dict } from "@/shared/config";
import { countLabel, type PluralForms } from "@/shared/lib";
import { NO_LINKS, entityTypeOf } from "./audit-changes";
import { refHref, refTypeOfEntity, type CanFn } from "./ref-links";

const d = dict.auditLog;

// Looked up by a runtime string — the one place a wider index type is right.
const ACTION_VERBS: Record<string, string | undefined> = d.actionVerbs;
const ENTITY_NOUNS: Record<string, string | undefined> = d.entityNouns;
const COUNT_FORMS: Record<string, PluralForms | undefined> = d.countForms;

/** Ref types whose name IS a number («замовлення #7C1E4B2A») — no quotes. */
const NUMBERED_TYPES = new Set(["order", "return"]);

const capitalize = (text: string) =>
  text ? text.charAt(0).toLocaleUpperCase("uk") + text.slice(1) : text;

export interface AuditSentence {
  /** «Змінено статус» — or the raw action key when the panel cannot name it. */
  verb: string;
  /** `true` when {@link verb} is the raw key (render it as code). */
  raw: boolean;
  /** «товар «Чохол Silicone»» — what was acted on, when the entry says. */
  object: { text: string; href?: string } | null;
  /** «3 товари» — the subjects of a bulk action that has no single object. */
  count: string | null;
}

/** Fixed ids of settings singletons: `00000000-0000-0000-0000-00000000000N`. */
const NIL_ID = /^0{8}(-0{4}){3}-0{8}[0-9a-f]{4}$/i;

/** The number of subjects of a bulk action, with the type they are of. */
function bulkCount(entry: AuditEntry): string | null {
  if (entry.entityId || !entry.diff) return null;
  const prefix = entry.action.split(".")[0] ?? "";
  const [field, type] =
    "ids" in entry.diff ? ["ids", prefix] : ["productIds", "product"];
  const change = entry.diff[field];
  const value =
    change !== null && typeof change === "object" && !Array.isArray(change)
      ? (change as { to?: unknown }).to
      : change;
  const count = Array.isArray(value)
    ? value.length
    : typeof value === "string"
      ? Number(/^\[(\d+) items\]$/.exec(value)?.[1] ?? 0)
      : 0;
  const forms = COUNT_FORMS[type];
  return count > 0 && forms ? countLabel(count, forms) : null;
}

/**
 * «що зроблено + з чим» (AuditLogProposal Ж1, TASK-1068): the verb half of the
 * action key, a noun for the entity type, and the object's NAME from the
 * entry's refs (TASK-2534) — «Змінено групу товар «Чохол Silicone»». Without a
 * name (a type the API does not look up) the object reads as «товар #0B9D2F4E»,
 * as before. A deleted object says so and is not linked; a live one links to
 * its page when the viewer may open it.
 *
 * Never invents: an action whose verb is unknown comes back as the raw key —
 * exactly what the log showed before labels existed (TASK-430).
 */
export function auditSentence(
  entry: AuditEntry,
  can: CanFn = NO_LINKS,
): AuditSentence {
  const dot = entry.action.indexOf(".");
  const verbKey = dot > 0 ? entry.action.slice(dot + 1) : "";
  const verb = ACTION_VERBS[verbKey];
  const type = entityTypeOf(entry);
  const id =
    entry.entityId && !NIL_ID.test(entry.entityId) ? entry.entityId : null;
  const ref = id ? entry.refs.find((item) => item.id === id) : undefined;
  // The ref's own type wins: `addonService.setCategoryTemplate` is about a category.
  const noun = (ref && ENTITY_NOUNS[ref.type]) ?? ENTITY_NOUNS[type];

  const count = bulkCount(entry);
  let object: AuditSentence["object"] = null;
  if (id && ref?.name) {
    const name = NUMBERED_TYPES.has(ref.type) ? ref.name : `«${ref.name}»`;
    const named = [noun, name].filter(Boolean).join(" ");
    object = ref.deleted
      ? { text: d.refDeletedName(named) }
      : { text: named, href: refHref(ref.type, id, can) };
  } else if (id) {
    // Settings singletons (site contacts, SEO) live under fixed zero ids and
    // were excluded above: «контакти сайту #00000000» names nothing.
    const named = [noun, formatOrderNumber(id)].filter(Boolean).join(" ");
    if (ref) {
      object = { text: d.refDeletedName(named) };
    } else {
      const refType = refTypeOfEntity(type);
      object = {
        text: named,
        href: refType ? refHref(refType, id, can) : undefined,
      };
    }
  } else if (noun && !count) {
    // A bulk action is about its subjects, counted below — not «товар».
    object = { text: noun };
  }

  return {
    verb: verb ? capitalize(verb) : entry.action,
    raw: !verb,
    object,
    count,
  };
}

/**
 * The entry's own record in a word, for an «Об'єкт» cell: its name (marked when
 * deleted), else the short number — never the full uuid, which stays in the
 * technical details. `null` for an entry about no single record.
 */
export function auditObjectName(entry: AuditEntry): string | null {
  const id = entry.entityId;
  if (!id || NIL_ID.test(id)) return null;
  const ref = entry.refs.find((item) => item.id === id);
  const name = ref?.name ?? formatOrderNumber(id);
  return ref?.deleted ? d.refDeletedName(name) : name;
}

/** The sentence as one plain line — the row's accessible name. */
export function auditSentenceText(entry: AuditEntry): string {
  const sentence = auditSentence(entry);
  const main = sentence.object
    ? `${sentence.verb} ${sentence.object.text}`
    : sentence.verb;
  return sentence.count ? `${main} · ${sentence.count}` : main;
}
