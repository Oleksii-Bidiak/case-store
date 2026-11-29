// Audit entry — one action-log entry in words (TASK-2534/2535): the sentence,
// «Поле · Було · Стало» and the technical details. A feature, not an entity,
// because it joins several entities (order, return, user, permission) — the
// one formatter every place that reads the log uses.

export { AuditEntrySentence } from "./ui/audit-entry-sentence";
export { AuditEntryDetails } from "./ui/audit-entry-details";
export {
  auditObjectName,
  auditSentence,
  auditSentenceText,
  type AuditSentence,
} from "./model/audit-sentence";
export {
  auditChanges,
  auditChangesLine,
  auditValueText,
  type AuditChange,
  type AuditChanges,
  type AuditTechnicalField,
  type AuditValue,
  type AuditValuePart,
} from "./model/audit-changes";
export { auditActionLabel } from "./model/action-label";
