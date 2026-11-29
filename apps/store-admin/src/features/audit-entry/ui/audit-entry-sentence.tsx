"use client";

import Link from "next/link";
import type { AuditEntry } from "@/entities/audit";
import { useAuth } from "@/entities/session";
import { usePermissionLabels } from "../model/use-permission-labels";
import { auditChanges, auditChangesLine } from "../model/audit-changes";
import { auditSentence } from "../model/audit-sentence";
import { AUDIT_LINK_CLASS } from "./audit-value";

/**
 * One audit entry as a sentence (TASK-1068, TASK-2534): the verb, the object by
 * name — a link to it when the viewer may open it — the count of a bulk
 * action's subjects, and what changed in words under it.
 */
export function AuditEntrySentence({ entry }: { entry: AuditEntry }) {
  const { can } = useAuth();
  const permissionLabels = usePermissionLabels(entry);
  const sentence = auditSentence(entry, can);
  const line = auditChangesLine(
    auditChanges(entry, can, permissionLabels).rows,
  );
  return (
    <span className="flex flex-col gap-0.5">
      <span className="break-words text-foreground">
        {sentence.raw ? (
          <code className="text-xs">{sentence.verb}</code>
        ) : (
          <span className="font-medium">{sentence.verb}</span>
        )}
        {sentence.object ? (
          <>
            {" "}
            {sentence.object.href ? (
              <Link href={sentence.object.href} className={AUDIT_LINK_CLASS}>
                {sentence.object.text}
              </Link>
            ) : (
              <span className="text-foreground">{sentence.object.text}</span>
            )}
          </>
        ) : null}
        {sentence.count ? (
          <span className="text-muted-foreground"> · {sentence.count}</span>
        ) : null}
      </span>
      {line ? (
        <span className="text-xs break-words text-muted-foreground">
          {line}
        </span>
      ) : null}
    </span>
  );
}
