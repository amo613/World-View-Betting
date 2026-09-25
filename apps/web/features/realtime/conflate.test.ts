import { describe, expect, it } from "vitest";
import { applyFrame, applyFrames, initialChannelState, type ChannelFrame } from "./conflate";

describe("applyFrame: snapshot (spec 0012 AC-3)", () => {
  it("a snapshot sets the version, latest value and clears any gap", () => {
    const s = applyFrame(
      initialChannelState<number>(),
      { type: "snapshot", version: 5, data: 42 },
      true,
    );
    expect(s).toEqual({ version: 5, hasSnapshot: true, latest: 42, events: [42], gap: false });
  });

  it("a later snapshot fully replaces the buffer, even mid-gap", () => {
    let s = applyFrame(
      initialChannelState<number>(),
      { type: "snapshot", version: 1, data: 1 },
      false,
    );
    s = applyFrame(s, { type: "gap" }, false);
    s = applyFrame(s, { type: "snapshot", version: 9, data: 99 }, false);
    expect(s).toEqual({ version: 9, hasSnapshot: true, latest: 99, events: [99], gap: false });
  });
});

describe("applyFrame: delta ordering (spec 0012 AC-3)", () => {
  it("a delta before any snapshot is discarded (never an unknown base)", () => {
    const s = applyFrame(
      initialChannelState<number>(),
      { type: "delta", version: 1, data: 1 },
      true,
    );
    expect(s.hasSnapshot).toBe(false);
    expect(s.latest).toBeNull();
  });

  it("a delta at or below the snapshot version is discarded", () => {
    const snap = applyFrame(
      initialChannelState<number>(),
      { type: "snapshot", version: 5, data: 0 },
      true,
    );
    const atVersion = applyFrame(snap, { type: "delta", version: 5, data: 999 }, true);
    const belowVersion = applyFrame(snap, { type: "delta", version: 3, data: 999 }, true);
    expect(atVersion).toEqual(snap);
    expect(belowVersion).toEqual(snap);
  });

  it("a duplicate or out-of-order delta after other deltas is still discarded", () => {
    let s = applyFrame(
      initialChannelState<number>(),
      { type: "snapshot", version: 1, data: 0 },
      true,
    );
    s = applyFrame(s, { type: "delta", version: 2, data: 20 }, true);
    const stale = applyFrame(s, { type: "delta", version: 2, data: 999 }, true);
    expect(stale).toEqual(s);
    expect(stale.latest).toBe(20);
  });
});

describe("applyFrame: conflation by channel kind (spec 0012 AC-3, AC-7)", () => {
  it("a state channel (odds) keeps only the latest value", () => {
    let s = applyFrame(
      initialChannelState<number>(),
      { type: "snapshot", version: 1, data: 100 },
      true,
    );
    s = applyFrame(s, { type: "delta", version: 2, data: 200 }, true);
    s = applyFrame(s, { type: "delta", version: 3, data: 300 }, true);
    expect(s.latest).toBe(300);
    expect(s.events).toEqual([300]); // only the newest survives
    expect(s.version).toBe(3);
  });

  it("an event channel (trades) keeps every value in order", () => {
    let s = applyFrame(
      initialChannelState<number>(),
      { type: "snapshot", version: 1, data: 100 },
      false,
    );
    s = applyFrame(s, { type: "delta", version: 2, data: 200 }, false);
    s = applyFrame(s, { type: "delta", version: 3, data: 300 }, false);
    expect(s.latest).toBe(300);
    expect(s.events).toEqual([100, 200, 300]); // every trade kept
  });
});

describe("applyFrame: gap (spec 0012 AC-7)", () => {
  it("a gap signal is sticky until the next snapshot", () => {
    let s = applyFrame(
      initialChannelState<number>(),
      { type: "snapshot", version: 1, data: 1 },
      false,
    );
    s = applyFrame(s, { type: "gap" }, false);
    expect(s.gap).toBe(true);
    s = applyFrame(s, { type: "delta", version: 2, data: 2 }, false); // a delta doesn't clear it
    expect(s.gap).toBe(true);
    s = applyFrame(s, { type: "snapshot", version: 3, data: 3 }, false);
    expect(s.gap).toBe(false);
  });
});

describe("applyFrames: a batch mirrors the engine's own conflation test", () => {
  it("conflates a burst to the latest odds while keeping every trade", () => {
    const oddsFrames: ChannelFrame<number>[] = [
      { type: "snapshot", version: 1, data: 100 },
      { type: "delta", version: 2, data: 200 },
      { type: "delta", version: 3, data: 300 },
    ];
    const tradeFrames: ChannelFrame<string>[] = [
      { type: "snapshot", version: 1, data: "t1" },
      { type: "delta", version: 2, data: "t2" },
    ];
    const odds = applyFrames(initialChannelState<number>(), oddsFrames, true);
    const trades = applyFrames(initialChannelState<string>(), tradeFrames, false);
    expect(odds.events).toHaveLength(1);
    expect(odds.latest).toBe(300);
    expect(trades.events).toHaveLength(2);
    expect(trades.events).toEqual(["t1", "t2"]);
  });
});
