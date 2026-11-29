import Link from "next/link";
import type { AuditValue } from "../model/audit-changes";

export const AUDIT_LINK_CLASS =
  "rounded-xs text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50";

/** A value in words — a referenced record's name links to its page. */
export function AuditValueView({ value }: { value: AuditValue }) {
  return (
    <>
      {value.map((part, index) =>
        part.href ? (
          <Link key={index} href={part.href} className={AUDIT_LINK_CLASS}>
            {part.text}
          </Link>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}
