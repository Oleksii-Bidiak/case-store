"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useConfirmDialog, type ConfirmOptions } from "@/shared/ui";

/** The slice of an Orval `activate` / `deactivate` mutation this hook drives. */
export interface ToggleMutation {
  mutate: (
    // TASK-2673 (forms.md Rule 8d): the row's version rides along.
    variables: { id: string; data: { expectedUpdatedAt: string } },
    options: { onSuccess: () => void; onError: (error: unknown) => void },
  ) => void;
  isPending: boolean;
}

export interface UseStatusToggleConfig {
  id: string;
  isActive: boolean;
  /** The row's `updatedAt` as the screen shows it (TASK-2673). */
  expectedUpdatedAt: string;
  /** Omit when the resource has no one-click way back (discounts). */
  activate?: ToggleMutation;
  deactivate: ToggleMutation;
  /**
   * The prompt before DEACTIVATING, or `null` for none. Activating never asks —
   * making something visible is not the destructive direction.
   */
  confirmDeactivate?: ConfirmOptions | null;
  /** The operator said no — the caller restores focus (§7.5). */
  onCancel?: () => void;
  /**
   * Cache work after the server confirms. A returned promise keeps the toggle
   * pending until it settles (TASK-2673): a second click must not send the
   * version the server has just replaced.
   */
  onWritten: (nextIsActive: boolean) => void | Promise<unknown>;
  /** The write failed; a returned promise keeps the toggle pending as well. */
  onFailed?: (nextIsActive: boolean, error: unknown) => void | Promise<unknown>;
}

export interface StatusToggleApi {
  toggle: () => void;
  isPending: boolean;
  /** Render once in the caller's JSX; `null` while nothing is being asked. */
  confirmDialog: ReactNode;
}

/**
 * The single-row sibling of `useBulkStatus` (TASK-812): the engine the three
 * `*-status-toggle` features share instead of each re-growing the same
 * pick-the-mutation / guard-the-double-click / invalidate-on-success body.
 *
 * Cancel ⇒ ZERO mutation calls. No optimistic write: the caller's `onWritten`
 * runs only once the server has confirmed.
 */
export function useStatusToggle(
  config: UseStatusToggleConfig,
): StatusToggleApi {
  const { confirm, confirmDialog } = useConfirmDialog();
  const configRef = useRef(config);
  useEffect(() => {
    configRef.current = config;
  });
  // TASK-2673: from the server's answer until the caller's follow-up (the
  // refetch that brings the new version) has settled.
  const [settling, setSettling] = useState(false);
  const settlingRef = useRef(false);

  const isPending =
    settling ||
    (config.activate?.isPending ?? false) ||
    config.deactivate.isPending;

  const toggle = useCallback(async () => {
    const current = configRef.current;
    const pending =
      settlingRef.current ||
      (current.activate?.isPending ?? false) ||
      current.deactivate.isPending;
    if (pending) return;

    const nextIsActive = !current.isActive;
    const mutation = nextIsActive ? current.activate : current.deactivate;
    if (!mutation) return;

    if (!nextIsActive && current.confirmDeactivate) {
      const confirmed = await confirm(current.confirmDeactivate);
      if (!confirmed) {
        configRef.current.onCancel?.();
        return;
      }
    }

    const settle = (followUp: void | Promise<unknown>) => {
      if (!followUp) return;
      settlingRef.current = true;
      setSettling(true);
      void followUp
        .catch(() => undefined)
        .finally(() => {
          settlingRef.current = false;
          setSettling(false);
        });
    };

    mutation.mutate(
      // The version on screen when the operator clicked.
      {
        id: current.id,
        data: { expectedUpdatedAt: current.expectedUpdatedAt },
      },
      {
        onSuccess: () => settle(configRef.current.onWritten(nextIsActive)),
        onError: (error) =>
          settle(configRef.current.onFailed?.(nextIsActive, error)),
      },
    );
  }, [confirm]);

  const toggleSync = useCallback(() => {
    void toggle();
  }, [toggle]);

  return { toggle: toggleSync, isPending, confirmDialog };
}
