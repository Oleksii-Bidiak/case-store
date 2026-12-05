"use client";

import { useEffect } from "react";

/**
 * Swap one part of the tab title for another once the page knows more than
 * the server did (TASK-2051): the order pages render «Замовлення» on the
 * server — no session there, so no order number — and put «Замовлення #10045»
 * in when the order has loaded.
 *
 * It rewrites a PART, never the whole title, because the rest belongs to the
 * root layout's title template (the store name, which the owner can rename).
 * A `null` target, or a title that no longer carries `from`, changes nothing.
 */
export function useTitlePart(from: string, to: string | null): void {
  useEffect(() => {
    if (to === null || to === from) return;
    const title = document.title;
    if (title.includes(to) || !title.includes(from)) return;
    document.title = title.replace(from, to);
  }, [from, to]);
}
