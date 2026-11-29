"use client";

import type { AuditEntry } from "@/entities/audit";
import { formatOrderNumber } from "@/entities/order";
import { useAuth } from "@/entities/session";
import { CopyButton } from "@/shared/ui";
import { dict } from "@/shared/config";
import { usePermissionLabels } from "../model/use-permission-labels";
import { auditChanges } from "../model/audit-changes";
import { AuditValueView } from "./audit-value";

const d = dict.auditLog;

/**
 * An opened audit entry (Ж2, TASK-2534): «Поле · Було · Стало» with every value
 * in words, and — collapsed — the technical details: the raw action key (what
 * the action search matches), the request line, every field the table did not
 * show, as stored, and «Скопіювати ID».
 */
export function AuditEntryDetails({ entry }: { entry: AuditEntry }) {
  const { can } = useAuth();
  const permissionLabels = usePermissionLabels(entry);
  const { rows, technical } = auditChanges(entry, can, permissionLabels);
  return (
    <div className="flex flex-col gap-2 pt-1">
      {rows.length > 0 ? (
        <table
          aria-label={d.diffCaption}
          className="w-full max-w-160 overflow-hidden rounded-md border bg-card text-sm"
        >
          <thead className="bg-muted text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-1.5 font-medium">{d.diffField}</th>
              <th className="px-3 py-1.5 font-medium">{d.diffFrom}</th>
              <th className="px-3 py-1.5 font-medium">{d.diffTo}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((change) => (
              <tr key={change.field} className="border-t align-top">
                <td className="px-3 py-1.5 text-foreground">{change.label}</td>
                <td className="px-3 py-1.5 break-words text-muted-foreground">
                  {change.from === null ? (
                    "—"
                  ) : (
                    <s className="decoration-muted-foreground">
                      <AuditValueView value={change.from} />
                    </s>
                  )}
                </td>
                <td className="px-3 py-1.5 break-words text-foreground">
                  <AuditValueView value={change.to} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-xs text-muted-foreground">{d.diffEmpty}</p>
      )}
      <details className="text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer rounded-xs outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
          {d.technicalDetails}
        </summary>
        <div className="mt-1.5 flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <code className="text-foreground">{entry.action}</code>
            {entry.summary ? (
              <span className="break-all">{entry.summary}</span>
            ) : null}
            {entry.entityId ? (
              <CopyButton
                value={entry.entityId}
                label={d.copyId}
                copiedLabel={d.copiedId}
                failedLabel={d.copyIdFailed}
                ariaLabel={d.copyIdAria(formatOrderNumber(entry.entityId))}
              />
            ) : null}
          </div>
          {entry.entityId ? (
            <code className="break-all">{entry.entityId}</code>
          ) : null}
          {technical.length > 0 ? (
            <dl
              aria-label={d.technicalFieldsCaption}
              className="flex flex-col gap-0.5"
            >
              {technical.map((field) => (
                <div key={field.field} className="flex gap-x-2">
                  <dt className="shrink-0">
                    <code>{field.field}</code>
                  </dt>
                  <dd className="min-w-0 break-all">
                    <code>{field.value}</code>
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      </details>
    </div>
  );
}
