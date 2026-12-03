import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import {
  WRITES_CHANNEL_NAME,
  announceWrite,
  refetchesInBackground,
  subscribeToWrites,
  type WriteMessage,
} from "./cross-tab-sync";

/**
 * TASK-2540. The jest polyfill is Node's own BroadcastChannel, so two
 * instances of one name in this process behave like two tabs: a post reaches
 * every OTHER instance, never the one that sent it.
 */
describe("cross-tab-sync", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
  });

  /** Another tab: its own channel instance, recording what reaches it. */
  function otherTab() {
    const channel = new BroadcastChannel(WRITES_CHANNEL_NAME);
    const received: unknown[] = [];
    channel.addEventListener("message", (event) =>
      received.push((event as MessageEvent).data),
    );
    cleanups.push(() => channel.close());
    return { channel, received };
  }

  function listen() {
    const heard: WriteMessage[] = [];
    cleanups.push(subscribeToWrites((message) => heard.push(message)));
    return heard;
  }

  it("delivers another tab's write to every listener here", async () => {
    const tab = otherTab();
    const first = listen();
    const second = listen();

    tab.channel.postMessage({ type: "written", at: 42 });

    await waitFor(() => expect(first).toEqual([{ type: "written", at: 42 }]));
    expect(second).toEqual([{ type: "written", at: 42 }]);
  });

  it("ignores malformed messages", async () => {
    const tab = otherTab();
    const heard = listen();

    tab.channel.postMessage("written");
    tab.channel.postMessage({ type: "deleted", at: 1 });
    tab.channel.postMessage({ type: "written", at: "now" });
    tab.channel.postMessage(null);
    tab.channel.postMessage({ type: "written", at: 7 });

    await waitFor(() => expect(heard).toHaveLength(1));
    expect(heard[0]).toEqual({ type: "written", at: 7 });
  });

  it("announces to the other tabs, never to this tab's own listener", async () => {
    const tab = otherTab();
    const own = listen();

    announceWrite();

    await waitFor(() =>
      expect(tab.received).toEqual([
        { type: "written", at: expect.any(Number) },
      ]),
    );
    // Round-trip a later post so the own channel would have had its chance.
    tab.channel.postMessage({ type: "written", at: 1 });
    await waitFor(() => expect(own).toHaveLength(1));
    expect(own).toEqual([{ type: "written", at: 1 }]);
  });

  it("still announces with nobody listening here", async () => {
    const tab = otherTab();

    announceWrite();

    await waitFor(() => expect(tab.received).toHaveLength(1));
  });

  it("stops delivering after unsubscribe", async () => {
    const tab = otherTab();
    const kept = listen();
    const dropped: WriteMessage[] = [];
    const unsubscribe = subscribeToWrites((message) => dropped.push(message));

    unsubscribe();
    tab.channel.postMessage({ type: "written", at: 3 });

    await waitFor(() => expect(kept).toHaveLength(1));
    expect(dropped).toEqual([]);
  });

  it("is a no-op without BroadcastChannel (SSR, old browsers)", () => {
    const original = globalThis.BroadcastChannel;
    Object.defineProperty(globalThis, "BroadcastChannel", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      expect(() => announceWrite()).not.toThrow();
      const unsubscribe = subscribeToWrites(jest.fn());
      expect(() => unsubscribe()).not.toThrow();
    } finally {
      Object.defineProperty(globalThis, "BroadcastChannel", {
        value: original,
        configurable: true,
        writable: true,
      });
    }
  });
});

describe("refetchesInBackground", () => {
  it("skips a query whose observer opted out of focus refetches", () => {
    const client = new QueryClient();
    const queryFn = () => Promise.resolve(1);
    const tree = new QueryObserver(client, {
      queryKey: ["tree"],
      queryFn,
      refetchOnWindowFocus: false,
    });
    const card = new QueryObserver(client, { queryKey: ["card"], queryFn });
    const stop = [tree.subscribe(() => {}), card.subscribe(() => {})];

    const cache = client.getQueryCache();
    expect(refetchesInBackground(cache.find({ queryKey: ["tree"] })!)).toBe(
      false,
    );
    expect(refetchesInBackground(cache.find({ queryKey: ["card"] })!)).toBe(
      true,
    );
    stop.forEach((unsubscribe) => unsubscribe());
    client.clear();
  });

  // TASK-2690: the treegrid opts out only while a move is in progress.
  it("resolves a function option against the query: true refetches, false skips", () => {
    const client = new QueryClient();
    const queryFn = () => Promise.resolve(1);
    let busy = false;
    const tree = new QueryObserver(client, {
      queryKey: ["tree"],
      queryFn,
      refetchOnWindowFocus: () => !busy,
    });
    const stop = tree.subscribe(() => {});
    const query = client.getQueryCache().find({ queryKey: ["tree"] })!;

    expect(refetchesInBackground(query)).toBe(true);
    busy = true;
    expect(refetchesInBackground(query)).toBe(false);

    stop();
    client.clear();
  });

  it("hands the query itself to a function option", () => {
    const client = new QueryClient();
    const option = jest.fn(() => true);
    const observer = new QueryObserver(client, {
      queryKey: ["tree"],
      queryFn: () => Promise.resolve(1),
      refetchOnWindowFocus: option,
    });
    const stop = observer.subscribe(() => {});
    const query = client.getQueryCache().find({ queryKey: ["tree"] })!;
    option.mockClear();

    refetchesInBackground(query);
    expect(option).toHaveBeenCalledWith(query);

    stop();
    client.clear();
  });

  // TASK-2690: an observer's option may remember that it refused (to catch the
  // re-read up later) — so it is asked even when an earlier one already said no.
  it("asks every observer's function option, also after one has refused", () => {
    const client = new QueryClient();
    const queryFn = () => Promise.resolve(1);
    const first = jest.fn(() => false);
    const second = jest.fn(() => false);
    const stop = [first, second].map((option) =>
      new QueryObserver(client, {
        queryKey: ["tree"],
        queryFn,
        refetchOnWindowFocus: option,
      }).subscribe(() => {}),
    );
    const query = client.getQueryCache().find({ queryKey: ["tree"] })!;
    first.mockClear();
    second.mockClear();

    expect(refetchesInBackground(query)).toBe(false);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    stop.forEach((unsubscribe) => unsubscribe());
    client.clear();
  });
});
