import { describe, expect, it } from "vitest";
import {
  channelAuth,
  channelKey,
  isStateChannel,
  parseChannelKey,
  type ChannelKey,
} from "./channels";

const KEYS: ChannelKey[] = [
  { kind: "marketOdds", marketId: "7" },
  { kind: "marketTrades", marketId: "7" },
  { kind: "marketLifecycle", marketId: "7" },
  { kind: "marketViewers", marketId: "7" },
  { kind: "userPortfolio", userId: "u1" },
  { kind: "userLp", userId: "u1" },
  { kind: "roomChat", room: "global" },
  { kind: "roomPresence", room: "42" },
  { kind: "mapTile", layer: "conflict", tile: "3/2/1" },
  { kind: "global" },
];

describe("channelKey (spec 0012 AC-2 grammar)", () => {
  it("matches the fixed key grammar exactly", () => {
    expect(channelKey({ kind: "marketOdds", marketId: "7" })).toBe("market:7:odds");
    expect(channelKey({ kind: "marketTrades", marketId: "7" })).toBe("market:7:trades");
    expect(channelKey({ kind: "marketLifecycle", marketId: "7" })).toBe("market:7:lifecycle");
    expect(channelKey({ kind: "marketViewers", marketId: "7" })).toBe("market:7:viewers");
    expect(channelKey({ kind: "userPortfolio", userId: "u1" })).toBe("user:u1:portfolio");
    expect(channelKey({ kind: "userLp", userId: "u1" })).toBe("user:u1:lp");
    expect(channelKey({ kind: "mapTile", layer: "conflict", tile: "3/2/1" })).toBe(
      "map:conflict:3/2/1",
    );
    expect(channelKey({ kind: "global" })).toBe("global");
    // Chat rooms ride the engine's `room:{room}:chat` topic (apps/engine/src/realtime/mod.rs).
    expect(channelKey({ kind: "roomChat", room: "global" })).toBe("room:global:chat");
    expect(channelKey({ kind: "roomPresence", room: "42" })).toBe("room:42:presence");
  });
});

describe("parseChannelKey (inverse of channelKey)", () => {
  it("round-trips every channel kind", () => {
    for (const k of KEYS) expect(parseChannelKey(channelKey(k))).toEqual(k);
  });

  it("refuses malformed or unknown channels", () => {
    expect(parseChannelKey("bogus")).toBeNull();
    expect(parseChannelKey("market:7:unknown")).toBeNull();
    expect(parseChannelKey("market:7")).toBeNull();
    expect(parseChannelKey("market::odds")).toBeNull();
    expect(parseChannelKey("")).toBeNull();
  });
});

describe("isStateChannel (spec 0012 AC-2, AC-3)", () => {
  it("odds, viewers, portfolio, lp and map tiles are state (conflate to latest)", () => {
    expect(isStateChannel({ kind: "marketOdds", marketId: "7" })).toBe(true);
    expect(isStateChannel({ kind: "marketViewers", marketId: "7" })).toBe(true);
    expect(isStateChannel({ kind: "userPortfolio", userId: "u1" })).toBe(true);
    expect(isStateChannel({ kind: "userLp", userId: "u1" })).toBe(true);
    expect(isStateChannel({ kind: "mapTile", layer: "conflict", tile: "3/2/1" })).toBe(true);
  });

  it("trades, lifecycle and the global feed are events (every message kept)", () => {
    expect(isStateChannel({ kind: "marketTrades", marketId: "7" })).toBe(false);
    expect(isStateChannel({ kind: "marketLifecycle", marketId: "7" })).toBe(false);
    expect(isStateChannel({ kind: "roomChat", room: "global" })).toBe(false);
    expect(isStateChannel({ kind: "global" })).toBe(false);
  });
});

describe("channelAuth (spec 0012 AC-9)", () => {
  it("user channels are owner-only; every other channel is public", () => {
    expect(channelAuth({ kind: "userPortfolio", userId: "u1" })).toBe("owner");
    expect(channelAuth({ kind: "userLp", userId: "u1" })).toBe("owner");
    expect(channelAuth({ kind: "marketOdds", marketId: "7" })).toBe("public");
    expect(channelAuth({ kind: "global" })).toBe("public");
  });

  it("keys the inbox by the whole user id and serves it to its owner only (spec 0020 AC-21)", () => {
    const k = { kind: "inbox", userId: "did:privy:cm1abc" } as const;
    expect(channelKey(k)).toBe("inbox:did:privy:cm1abc");
    expect(parseChannelKey("inbox:did:privy:cm1abc")).toEqual(k);
    expect(parseChannelKey("inbox:")).toBeNull();
    expect(parseChannelKey("inbox:has space")).toBeNull();
    expect(channelAuth(k)).toBe("owner");
  });
});
