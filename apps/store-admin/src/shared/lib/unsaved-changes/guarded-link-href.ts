/**
 * The in-app destination of a click the unsaved-changes guard should stop, or
 * `null` when the click must be left alone (TASK-2538).
 *
 * Only a plain left click on a same-origin `<a href>` that would replace this
 * page is a "leave": a modified click (new tab / window / download), a
 * `target` other than `_self`, a `download` link, an external URL, a jump to
 * an anchor on the same page and a link to the page itself all keep the form
 * on screen, so asking would be noise. `data-unsaved-guard="skip"` on the link
 * (or an ancestor) opts it out explicitly.
 *
 * Returns path + search + hash — what `router.push` takes.
 */
export function guardedLinkHref(
  event: MouseEvent,
  location: Pick<Location, "href" | "origin" | "pathname" | "search">,
): string | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return null;
  }

  const target = event.target;
  if (!(target instanceof Element)) return null;
  const anchor = target.closest("a[href]");
  if (!(anchor instanceof HTMLAnchorElement)) return null;
  if (anchor.closest('[data-unsaved-guard="skip"]')) return null;
  if (anchor.target && anchor.target !== "_self") return null;
  if (anchor.hasAttribute("download")) return null;

  let url: URL;
  try {
    url = new URL(anchor.href, location.href);
  } catch {
    return null;
  }
  if (url.origin !== location.origin) return null;
  // Same document: a hash-only change or the current URL itself.
  if (url.pathname === location.pathname && url.search === location.search) {
    return null;
  }
  return `${url.pathname}${url.search}${url.hash}`;
}
