"use client";

import { Fragment, useId, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { toAuditEntry, useGetAuditLog } from "@/entities/audit";
import { PERM } from "@/entities/permission";
import { useAuth } from "@/entities/session";
import {
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui";
import { formatDateTime } from "@/shared/lib";
import { OPERATIONAL_STALE_MS } from "@/shared/lib/query-freshness";
import { dict } from "@/shared/config";
import {
  AuditEntryDetails,
  AuditEntrySentence,
  auditSentenceText,
} from "@/features/audit-entry";

const d = dict.products;

/** How many log rows a product card shows. The full log lives at /audit-log. */
const HISTORY_LIMIT = 20;

interface ProductHistoryPanelProps {
  productId: string;
}

/**
 * Change history for one product (TASK-427).
 *
 * THE ACCESS CONSTRAINT, HANDLED RATHER THAN WORKED AROUND. The action log behind
 * this panel is `GET /api/admin/audit-log`, gated by `audit:read` — a real key
 * that is NEVER OFFERED on any granting screen (`audit.controller.ts`,
 * TASK-475), so only the owner and their deputy admins hold it: the log
 * denormalises actor emails, carries diffs of customer-facing records, and is the
 * record of what staff did, so a manager who could read it could check whether
 * their own actions had been noticed.
 *
 * So this panel does not invent a permission and does not weaken the rule. It
 * asks the same question the server will (`can(PERM.auditRead)`), and for anyone
 * who cannot it fires NO request at all and renders one line saying whose history
 * it is and why — not an empty table, not a spinner that never resolves, and
 * above all not a 403 turned into an error toast on a page they are otherwise
 * entitled to read. It gated on `isOwner` until TASK-475; that now means the
 * single owner account, which would have hidden the panel from a deputy the API
 * lets straight through.
 *
 * WHY THE FILTER IS `entityId` ALONE, WITH NO `entityType`. The interceptor
 * derives `entityType` from the CONTROLLER class (`product`, `productImage`,
 * `addonService`, …) and `entityId` from the route param naming the thing acted
 * on — which is this product's id for all of them. Filtering by type as well
 * would drop exactly the entries an operator asks about first: "who deleted the
 * photo", "who changed the add-on price". Ids are UUIDs, so there is no
 * cross-entity collision to guard against.
 */
export function ProductHistoryPanel({ productId }: ProductHistoryPanelProps) {
  const { can } = useAuth();
  const canReadLog = can(PERM.auditRead);
  const panelPrefix = useId();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const { data, isLoading, isError } = useGetAuditLog(
    { entityId: productId, limit: HISTORY_LIMIT },
    { query: { enabled: canReadLog, staleTime: OPERATIONAL_STALE_MS } },
  );

  if (!canReadLog) {
    return (
      <p className="text-sm text-muted-foreground">{d.historyOwnerOnly}</p>
    );
  }

  if (isLoading) {
    return <Skeleton className="h-24 w-full" />;
  }

  if (isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {d.historyLoadError}
      </p>
    );
  }

  const entries = (data?.data ?? []).map(toAuditEntry);

  if (entries.length === 0) {
    return <p className="text-sm text-muted-foreground">{d.historyEmpty}</p>;
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{d.historyColWhen}</TableHead>
            <TableHead>{d.historyColWho}</TableHead>
            <TableHead>{d.historyColWhat}</TableHead>
            <TableHead>
              <span className="sr-only">{d.historyColDetails}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((entry) => {
            const open = expanded.has(entry.id);
            const panelId = `${panelPrefix}-${entry.id}`;
            const Icon = open ? ChevronDownIcon : ChevronRightIcon;
            return (
              <Fragment key={entry.id}>
                <TableRow className="align-top">
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {formatDateTime(entry.createdAt)}
                  </TableCell>
                  <TableCell>
                    {entry.actorEmail ??
                      (entry.actorId
                        ? d.historyUnknownActor
                        : dict.auditLog.systemActor)}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {/* The shared sentence (TASK-2535): an action it cannot
                        name still comes back as the raw key, never a blank. */}
                    <AuditEntrySentence entry={entry} />
                  </TableCell>
                  <TableCell className="w-10">
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-controls={open ? panelId : undefined}
                      aria-label={dict.common.registry.expandRowAria(
                        auditSentenceText(entry),
                      )}
                      onClick={() => toggle(entry.id)}
                      className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      <Icon aria-hidden="true" className="size-4" />
                    </button>
                  </TableCell>
                </TableRow>
                {open ? (
                  <TableRow id={panelId}>
                    <TableCell colSpan={4} className="whitespace-normal">
                      <AuditEntryDetails entry={entry} />
                    </TableCell>
                  </TableRow>
                ) : null}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
