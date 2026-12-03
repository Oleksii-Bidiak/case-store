import type { Query } from "@tanstack/react-query";

/**
 * "Something was written" between the admin tabs of one browser (TASK-2540).
 *
 * Every tab has its own QueryClient, and the global `staleTime` (5 min) makes
 * the focus refetch a no-op on fresh data — so a write in one tab (a bulk
 * action, its undo, a save) never reached a card open in another until a
 * reload (TASK-2532). The app's `MutationCache` posts here after every
 * successful mutation; the other tabs mark their cache stale and refetch what
 * is on screen (`useCrossTabRefresh`).
 *
 * The message carries no payload beyond the time: the receiving tab does not
 * try to map a mutation to query keys — it refetches what it shows, which is
 * always right and costs one round of GETs.
 *
 * ONE channel instance per tab, shared by posting and listening: a
 * BroadcastChannel never delivers a post to the instance that sent it, but it
 * DOES deliver to a second instance of the same name in the same tab — two
 * instances would make a tab refetch after its own writes. With no listener
 * the post goes through a short-lived instance that is closed at once (a
 * message already posted is still delivered).
 *
 * No `BroadcastChannel` (SSR, old browsers) — every function is a no-op.
 */
export const WRITES_CHANNEL_NAME = "case-store-admin:writes";

export interface WriteMessage {
  type: "written";
  /** `Date.now()` of the sending tab. */
  at: number;
}

type WriteListener = (message: WriteMessage) => void;

const listeners = new Set<WriteListener>();
let channel: BroadcastChannel | null = null;

function openChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(WRITES_CHANNEL_NAME);
  } catch {
    return null;
  }
}

function isWriteMessage(data: unknown): data is WriteMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { type?: unknown }).type === "written" &&
    typeof (data as { at?: unknown }).at === "number"
  );
}

function dispatch(event: MessageEvent): void {
  // Another app on the origin, an older build, a hand-typed post — ignored.
  if (!isWriteMessage(event.data)) return;
  const message: WriteMessage = { type: "written", at: event.data.at };
  for (const listener of listeners) listener(message);
}

/** Tell the other admin tabs that this one has just written something. */
export function announceWrite(): void {
  const message: WriteMessage = { type: "written", at: Date.now() };
  try {
    if (channel) {
      channel.postMessage(message);
      return;
    }
    const once = openChannel();
    if (!once) return;
    once.postMessage(message);
    once.close();
  } catch {
    // A closed or unavailable channel must never fail the write it follows.
  }
}

/**
 * Listen for the other tabs' writes. Returns the unsubscribe; the channel is
 * closed with the last listener.
 */
export function subscribeToWrites(listener: WriteListener): () => void {
  if (!channel) {
    channel = openChannel();
    if (!channel) return () => {};
    channel.addEventListener("message", dispatch);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && channel) {
      channel.removeEventListener("message", dispatch);
      channel.close();
      channel = null;
    }
  };
}

/**
 * Whether a background refetch (another tab's write, a return to the tab) may
 * touch this query: not when an observer opts out of focus refetches RIGHT
 * NOW. The option may be a function of the query; it is resolved here at the
 * moment of the refetch. The category treegrid uses that
 * (`use-admin-category-tree-query.ts`, plan 158 §5, TASK-2690): it opts out
 * only while a move is in progress — a refetch then would make the rows jump —
 * and a forced refetch must honour that the same way the focus one does.
 *
 * EVERY observer is asked — no short-circuit after the first refusal: the
 * treegrid's option remembers a refusal to make the re-read once the move is
 * over, and another observer of the same query may come first.
 */
export function refetchesInBackground(query: Query): boolean {
  const answers = query.observers.map((observer) => {
    const option = observer.options.refetchOnWindowFocus;
    return typeof option === "function" ? option(query) : option;
  });
  return !answers.includes(false);
}
