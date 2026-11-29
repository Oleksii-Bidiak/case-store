"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";

import { dict } from "@/shared/config/dictionary";
import { useConfirmDialog } from "@/shared/ui/alert-dialog";
import { guardedLinkHref } from "./guarded-link-href";

/** Where a guarded navigation goes: an in-app href, or any action. */
export type GuardedTarget = string | (() => void);

interface UnsavedChangesContextValue {
  setDirty: (id: string, dirty: boolean) => void;
  /** Ask «Вийти без збереження?»; resolves `true` on «Вийти». */
  confirmLeave: () => Promise<boolean>;
  navigate: (target: GuardedTarget) => void;
  allowNextNavigation: () => void;
}

const UnsavedChangesContext = createContext<UnsavedChangesContextValue | null>(
  null,
);

/**
 * Keeps an operator from losing a half-filled admin form by leaving the page
 * (TASK-2538). Mounted ONCE, in `AdminShell`, so every dashboard route has it.
 *
 * Forms report themselves with `useUnsavedChangesGuard(isDirty)` (or
 * FormActionsBar's `guardUnsaved`, or `useDirtyDialogGuard`). While at least
 * one is dirty:
 *
 * - `beforeunload` is armed — reload, closing the tab, typing a URL;
 * - ONE document-level `click` listener in the CAPTURE phase stops an in-app
 *   link (`guardedLinkHref`) before React sees the click, then asks, and on
 *   «Вийти» does the navigation itself with `router.push`. Capture on
 *   `document` runs before React's root listener, so `stopPropagation()`
 *   means next/link's `onClick` (which is where it navigates — `linkClicked`
 *   in next/dist/client/app-dir/link.js) never runs, and `preventDefault()`
 *   stops the browser's own navigation. Side effect: a link's own `onClick`
 *   (e.g. the mobile drawer's close-on-navigate) does not run either — the
 *   shell's pathname backstop covers that once `router.push` lands.
 *
 * What it does NOT stop, on purpose: `router.push` / `router.replace` called
 * from code. The redirect after a successful save is therefore never blocked
 * — and should not need to be, the form is clean by then. Browser
 * back/forward (popstate) is not intercepted either: the App Router offers no
 * hook to cancel it.
 *
 * `allowNextNavigation()` lets the next guarded navigation through unasked —
 * for a flow that leaves while still dirty on purpose (a hard
 * `window.location` redirect after a save). It is consumed by that navigation
 * and reset when the pathname changes.
 */
export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { confirm, confirmDialog } = useConfirmDialog();
  const [dirtyIds, setDirtyIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const dirty = dirtyIds.size > 0;
  const dirtyRef = useRef(dirty);
  const bypass = useRef(false);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  useEffect(() => {
    bypass.current = false;
  }, [pathname]);

  const setDirty = useCallback((id: string, isDirty: boolean) => {
    setDirtyIds((prev) => {
      if (prev.has(id) === isDirty) return prev;
      const next = new Set(prev);
      if (isDirty) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const confirmLeave = useCallback(
    () =>
      confirm({
        title: dict.canon.unsavedLeaveTitle,
        description: dict.canon.unsavedLeaveBody,
        confirmLabel: dict.canon.unsavedLeaveConfirm,
        cancelLabel: dict.canon.unsavedLeaveStay,
        destructive: true,
      }),
    [confirm],
  );

  const go = useCallback(
    (target: GuardedTarget) => {
      if (typeof target === "string") router.push(target);
      else target();
    },
    [router],
  );

  const consumeBypass = useCallback(() => {
    if (!bypass.current) return false;
    bypass.current = false;
    return true;
  }, []);

  const navigate = useCallback(
    (target: GuardedTarget) => {
      if (!dirtyRef.current || consumeBypass()) {
        go(target);
        return;
      }
      void confirmLeave().then((leave) => {
        if (leave) go(target);
      });
    },
    [confirmLeave, consumeBypass, go],
  );

  const allowNextNavigation = useCallback(() => {
    bypass.current = true;
  }, []);

  useEffect(() => {
    if (!dirty) return;

    const onClick = (event: MouseEvent) => {
      const href = guardedLinkHref(event, window.location);
      if (href === null || consumeBypass()) return;
      event.preventDefault();
      event.stopPropagation();
      void confirmLeave().then((leave) => {
        if (leave) router.push(href);
      });
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (consumeBypass()) return;
      event.preventDefault();
      // Chrome < 119 and older Safari still need a non-empty legacy value.
      event.returnValue = "";
    };

    document.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [dirty, confirmLeave, consumeBypass, router]);

  const value = useMemo<UnsavedChangesContextValue>(
    () => ({ setDirty, confirmLeave, navigate, allowNextNavigation }),
    [setDirty, confirmLeave, navigate, allowNextNavigation],
  );

  return (
    <UnsavedChangesContext.Provider value={value}>
      {children}
      {confirmDialog}
    </UnsavedChangesContext.Provider>
  );
}

/**
 * Report this form's dirty state to the guard. Registered by a per-component
 * id, so two forms on one page are tracked separately and an unmount (save
 * redirect, route change) unregisters. A no-op outside the provider — a form
 * rendered in a test without it behaves as before.
 *
 * With RHF pass "some field is in `dirtyFields`" (see `useEditLockToken`).
 */
export function useUnsavedChangesGuard(isDirty: boolean): void {
  const ctx = useContext(UnsavedChangesContext);
  const id = useId();
  const setDirty = ctx?.setDirty;
  useEffect(() => {
    if (!setDirty || !isDirty) return;
    setDirty(id, true);
    return () => setDirty(id, false);
  }, [setDirty, id, isDirty]);
}

/**
 * Programmatic leave — «Скасувати», «Назад»: asks first while any form is
 * dirty, then pushes the href (or runs the action). Outside the provider it
 * navigates directly. For the redirect after a SUCCESSFUL save keep calling
 * `router.push` — it is never intercepted.
 */
export function useGuardedNavigate(): (target: GuardedTarget) => void {
  const ctx = useContext(UnsavedChangesContext);
  const router = useRouter();
  const navigate = ctx?.navigate;
  return useCallback(
    (target: GuardedTarget) => {
      if (navigate) navigate(target);
      else if (typeof target === "string") router.push(target);
      else target();
    },
    [navigate, router],
  );
}

/**
 * Let the next guarded navigation (link click, `useGuardedNavigate`,
 * `beforeunload`) through without asking. A no-op outside the provider.
 */
export function useAllowNextNavigation(): () => void {
  const ctx = useContext(UnsavedChangesContext);
  const allow = ctx?.allowNextNavigation;
  return useCallback(() => allow?.(), [allow]);
}

/**
 * Guard a dialog that holds a form (TASK-2538): returns an `onOpenChange` to
 * hand to `<Dialog>` and to the dialog's own «Скасувати». Closing while
 * `isDirty` (Esc, overlay click, ✕, «Скасувати») asks «Вийти без
 * збереження?» first; opening and closing a clean dialog pass straight
 * through. It also registers the dialog with the guard, so a route-driven
 * dialog (`/faq/[id]/edit`) is protected from menu links and tab close too.
 *
 * Close after a successful save by calling the caller's ORIGINAL
 * `onOpenChange(false)` (or reset the form first) — the wrapped one would ask.
 * The form must stop being dirty once the dialog is closed — reset it in the
 * `onOpenChange(false)` you pass in, or let it unmount with the dialog: a
 * form that stays mounted and dirty behind a closed dialog keeps the page
 * guarded.
 * Outside the provider it never asks.
 */
export function useDirtyDialogGuard(
  isDirty: boolean,
  onOpenChange: (open: boolean) => void,
): (open: boolean) => void {
  useUnsavedChangesGuard(isDirty);
  const ctx = useContext(UnsavedChangesContext);
  const confirmLeave = ctx?.confirmLeave;
  return useCallback(
    (open: boolean) => {
      if (open || !isDirty || !confirmLeave) {
        onOpenChange(open);
        return;
      }
      void confirmLeave().then((leave) => {
        if (leave) onOpenChange(false);
      });
    },
    [isDirty, confirmLeave, onOpenChange],
  );
}
