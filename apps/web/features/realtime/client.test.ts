import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RealtimeClient, type WebSocketLike } from "./client";

/** A minimal fake standing in for the browser WebSocket, so this suite never
 * opens a real socket. `open()`/`receive()`/`close()` are test-only triggers
 * for the three events RealtimeClient actually listens to. */
class FakeSocket implements WebSocketLike {
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;

  constructor(public url: string) {}
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.onclose?.();
  }
  open() {
    this.onopen?.();
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

function makeClient() {
  const sockets: FakeSocket[] = [];
  const client = new RealtimeClient({
    url: "wss://example.test/ws",
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    baseBackoffMs: 10,
    maxBackoffMs: 100,
    random: () => 0,
  });
  return { client, sockets };
}

const lastSent = (s: FakeSocket): { type: string; channel?: string }[] =>
  s.sent.map((m) => JSON.parse(m) as { type: string; channel?: string });

describe("RealtimeClient (spec 0012)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("never sends on a still-connecting socket, only once it actually opens", () => {
    const { client, sockets } = makeClient();
    client.subscribe<number>({ kind: "marketOdds", marketId: "7" }, () => {});
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.sent).toHaveLength(0); // would throw on a real WebSocket if sent now
    sockets[0]?.open();
    expect(lastSent(sockets[0]!)).toEqual([{ subscribe: ["market:7:odds"] }]);
  });

  it("delivers a snapshot then deltas to the listener", () => {
    const { client, sockets } = makeClient();
    const states: { latest: unknown }[] = [];
    client.subscribe<{ price: number }>({ kind: "marketOdds", marketId: "7" }, (s) =>
      states.push(s),
    );
    sockets[0]?.open();
    sockets[0]?.receive({
      type: "snapshot",
      channel: "market:7:odds",
      version: 1,
      state: { price: 50 },
    });
    expect(states.at(-1)?.latest).toEqual({ price: 50 });
    sockets[0]?.receive({
      type: "delta",
      channel: "market:7:odds",
      version: 2,
      patch: { price: 60 },
    });
    expect(states.at(-1)?.latest).toEqual({ price: 60 });
  });

  it("conflates a state channel (odds) to the latest but keeps every trade event (AC-3)", () => {
    const { client, sockets } = makeClient();
    let odds: { events: unknown[] } | undefined;
    let trades: { events: unknown[] } | undefined;
    client.subscribe<number>({ kind: "marketOdds", marketId: "7" }, (s) => (odds = s));
    client.subscribe<string>({ kind: "marketTrades", marketId: "7" }, (s) => (trades = s));
    sockets[0]?.open();
    sockets[0]?.receive({ type: "snapshot", channel: "market:7:odds", version: 1, state: 100 });
    sockets[0]?.receive({ type: "snapshot", channel: "market:7:trades", version: 1, state: "t1" });
    sockets[0]?.receive({ type: "delta", channel: "market:7:odds", version: 2, patch: 200 });
    sockets[0]?.receive({ type: "delta", channel: "market:7:trades", version: 2, patch: "t2" });
    sockets[0]?.receive({ type: "delta", channel: "market:7:odds", version: 3, patch: 300 });
    sockets[0]?.receive({ type: "delta", channel: "market:7:trades", version: 3, patch: "t3" });
    expect(odds?.events).toEqual([300]);
    expect(trades?.events).toEqual(["t1", "t2", "t3"]);
  });

  it("routes a viewer_count push onto the matching market's viewers channel", () => {
    const { client, sockets } = makeClient();
    const states: { latest: unknown }[] = [];
    client.subscribe<number>({ kind: "marketViewers", marketId: "7" }, (s) => states.push(s));
    sockets[0]?.open();
    sockets[0]?.receive({ type: "viewer_count", market: "7", n: 3 });
    // no snapshot yet, so the first push (a "delta") is correctly discarded (AC-3)
    expect(states.at(-1)?.latest).toBeNull();
  });

  it("stops delivering to a channel once its last listener unsubscribes, and sends unsubscribe", () => {
    const { client, sockets } = makeClient();
    const states: unknown[] = [];
    const unsubscribe = client.subscribe<number>({ kind: "marketOdds", marketId: "7" }, (s) =>
      states.push(s),
    );
    sockets[0]?.open();
    sockets[0]?.receive({ type: "snapshot", channel: "market:7:odds", version: 1, state: 1 });
    unsubscribe();
    expect(lastSent(sockets[0]!)).toEqual([
      { subscribe: ["market:7:odds"] },
      { type: "unsubscribe", channel: "market:7:odds" },
    ]);
    const before = states.length;
    sockets[0]?.receive({ type: "delta", channel: "market:7:odds", version: 2, patch: 2 });
    expect(states.length).toBe(before); // nothing delivered after unsubscribe
  });

  it("reconnects with backoff after a drop, flags a gap, and clears it on the fresh snapshot (AC-15, AC-7)", () => {
    const { client, sockets } = makeClient();
    const states: { hasSnapshot: boolean; gap: boolean; latest: unknown }[] = [];
    client.subscribe<number>({ kind: "marketOdds", marketId: "7" }, (s) => states.push(s));
    sockets[0]?.open();
    sockets[0]?.receive({ type: "snapshot", channel: "market:7:odds", version: 1, state: 111 });
    expect(states.at(-1)?.gap).toBe(false);

    sockets[0]?.close(); // the server (or the network) drops the connection
    vi.runOnlyPendingTimers(); // fire the scheduled reconnect
    expect(sockets).toHaveLength(2); // a fresh socket was opened

    sockets[1]?.open();
    expect(states.at(-1)?.gap).toBe(true); // flagged until the next snapshot lands
    expect(lastSent(sockets[1]!)).toEqual([{ subscribe: ["market:7:odds"] }]);

    sockets[1]?.receive({ type: "snapshot", channel: "market:7:odds", version: 1, state: 222 });
    expect(states.at(-1)?.gap).toBe(false);
    expect(states.at(-1)?.latest).toBe(222);
  });

  it("never reconnects after an explicit close()", () => {
    const { client, sockets } = makeClient();
    client.subscribe<number>({ kind: "marketOdds", marketId: "7" }, () => {});
    sockets[0]?.open();
    client.close();
    vi.runOnlyPendingTimers();
    expect(sockets).toHaveLength(1); // no reconnect socket was created
  });
});

describe("RealtimeClient socket sign in (spec 0020 AC-20, AC-21)", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("signs in before it subscribes, all channels in one message", async () => {
    const { client, sockets } = makeClient();
    client.setTicketSource(async () => "T1");
    client.subscribe({ kind: "marketOdds", marketId: "7" }, () => {});
    client.subscribe({ kind: "userPortfolio", userId: "W1" }, () => {});
    sockets[0]?.open();
    await flush();
    expect(lastSent(sockets[0]!)).toEqual([
      { type: "auth", ticket: "T1" },
      { subscribe: ["user:W1:portfolio"] },
      { subscribe: ["market:7:odds", "user:W1:portfolio"] },
    ]);
  });

  it("signs an open socket in and asks again for its owner channels", async () => {
    const { client, sockets } = makeClient();
    client.subscribe({ kind: "inbox", userId: "did:privy:abc" }, () => {});
    client.subscribe({ kind: "marketOdds", marketId: "7" }, () => {});
    sockets[0]?.open();
    sockets[0]!.sent = [];
    client.setTicketSource(async () => "T2");
    await flush();
    expect(lastSent(sockets[0]!)).toEqual([
      { type: "auth", ticket: "T2" },
      { subscribe: ["inbox:did:privy:abc"] },
    ]);
  });

  it("fetches a fresh ticket on auth_expired, and stays anonymous without one", async () => {
    const { client, sockets } = makeClient();
    let next: string | null = "T3";
    client.setTicketSource(async () => next);
    client.subscribe({ kind: "marketOdds", marketId: "7" }, () => {});
    sockets[0]?.open();
    await flush();
    sockets[0]!.sent = [];
    sockets[0]?.receive({ type: "auth_expired" });
    await flush();
    expect(lastSent(sockets[0]!)).toEqual([{ type: "auth", ticket: "T3" }]);
    sockets[0]!.sent = [];
    next = null;
    sockets[0]?.receive({ type: "auth_expired" });
    await flush();
    expect(sockets[0]!.sent).toEqual([]);
  });
});
