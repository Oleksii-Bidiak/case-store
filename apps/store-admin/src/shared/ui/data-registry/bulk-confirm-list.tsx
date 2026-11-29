import { dict } from "@/shared/config";

const r = dict.common.registry;

/** How many names an irreversible bulk prompt spells out before «і ще N». */
export const BULK_CONFIRM_LIST_LIMIT = 10;

export interface BulkConfirmListProps {
  /** Names of the rows the action will change, in selection order. */
  names: readonly string[];
  /**
   * How many rows the action changes. Defaults to `names.length`; larger when
   * some selected rows are not on screen any more and have no name to show.
   */
  total?: number;
}

/**
 * What an IRREVERSIBLE bulk action is about to change (TASK-2539) — the
 * confirm dialog's `details`: up to ten names, then «і ще N», then «Цю дію не
 * можна скасувати». A bulk action with an undo needs none of this; one without
 * must show the operator what they cannot take back before they press it.
 */
export function BulkConfirmList({ names, total }: BulkConfirmListProps) {
  const shown = names.slice(0, BULK_CONFIRM_LIST_LIMIT);
  const more = Math.max(0, (total ?? names.length) - shown.length);
  return (
    <div className="space-y-2 text-sm">
      {shown.length > 0 ? (
        <ul
          aria-label={r.confirmListAria}
          className="list-disc space-y-0.5 pl-5 text-foreground"
        >
          {shown.map((name, index) => (
            <li key={`${index}-${name}`} className="break-words">
              {name}
            </li>
          ))}
          {more > 0 ? (
            <li className="list-none text-muted-foreground">
              {r.andMore(more)}
            </li>
          ) : null}
        </ul>
      ) : null}
      <p className="font-medium text-foreground">{r.cannotUndo}</p>
    </div>
  );
}
