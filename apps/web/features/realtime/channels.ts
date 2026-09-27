// The fixed channel-key grammar (spec 0012 AC-2): typed to build and parse, so a
// typo can't silently open the wrong topic. Mirrors the engine's Channel enum
// (apps/engine/src/realtime/mod.rs) on the wire: `market:{id}:odds`,
// `market:{id}:trades`, `market:{id}:lifecycle`, `market:{id}:viewers`,
// `user:{id}:portfolio`, `user:{id}:lp`, `map:{layer}:{tile}`. `global` is this
// client's addition (not in the spec 0012 catalog): a single event feed for a
// cross-market activity ticker, in the same `namespace[:params]` shape.
export type ChannelKey =
  | { kind: "marketOdds"; marketId: string }
  | { kind: "marketTrades"; marketId: string }
  | { kind: "marketLifecycle"; marketId: string }
  | { kind: "marketViewers"; marketId: string }
  | { kind: "userPortfolio"; userId: string }
  | { kind: "userLp"; userId: string }
  | { kind: "roomChat"; room: string }
  | { kind: "roomPresence"; room: string }
  | { kind: "mapTile"; layer: string; tile: string }
  | { kind: "global" }
  /** A user's new notifications (spec 0019 AC-23), served only to that user (spec 0020 AC-21). */
  | { kind: "inbox"; userId: string };

export function channelKey(k: ChannelKey): string {
  switch (k.kind) {
    case "marketOdds":
      return `market:${k.marketId}:odds`;
    case "marketTrades":
      return `market:${k.marketId}:trades`;
    case "marketLifecycle":
      return `market:${k.marketId}:lifecycle`;
    case "marketViewers":
      return `market:${k.marketId}:viewers`;
    case "userPortfolio":
      return `user:${k.userId}:portfolio`;
    case "userLp":
      return `user:${k.userId}:lp`;
    case "roomChat":
      return `room:${k.room}:chat`;
    case "roomPresence":
      return `room:${k.room}:presence`;
    case "mapTile":
      return `map:${k.layer}:${k.tile}`;
    case "global":
      return "global";
    case "inbox":
      return `inbox:${k.userId}`;
  }
}

/** Inverse of channelKey: parses a wire topic back into a typed ChannelKey, or
 * null for anything outside the fixed grammar (an unknown channel is refused,
 * spec 0012's `subscribe` error table: "404 unknown channel"). */
export function parseChannelKey(s: string): ChannelKey | null {
  if (s === "global") return { kind: "global" };
  // The user id has colons itself (`did:privy:...`): the rest of the key is the id.
  const inbox = /^inbox:([\x21-\x7e]{1,128})$/.exec(s);
  if (inbox) return { kind: "inbox", userId: inbox[1]! };
  if (s.startsWith("inbox:")) return null;
  const parts = s.split(":");
  if (parts.length !== 3) return null;
  const [a, b, c] = parts as [string, string, string];
  if (!b || !c) return null;
  switch (a) {
    case "market":
      if (c === "odds") return { kind: "marketOdds", marketId: b };
      if (c === "trades") return { kind: "marketTrades", marketId: b };
      if (c === "lifecycle") return { kind: "marketLifecycle", marketId: b };
      if (c === "viewers") return { kind: "marketViewers", marketId: b };
      return null;
    case "user":
      if (c === "portfolio") return { kind: "userPortfolio", userId: b };
      if (c === "lp") return { kind: "userLp", userId: b };
      return null;
    case "room":
      if (c === "chat") return { kind: "roomChat", room: b };
      if (c === "presence") return { kind: "roomPresence", room: b };
      return null;
    case "map":
      return { kind: "mapTile", layer: b, tile: c };
    default:
      return null;
  }
}

/** A state channel's value supersedes the one before it (conflate to latest); an
 * event channel's every message is distinct and kept (spec 0012 AC-2, AC-3). */
export function isStateChannel(k: ChannelKey): boolean {
  return (
    k.kind !== "marketTrades" &&
    k.kind !== "marketLifecycle" &&
    k.kind !== "roomChat" &&
    k.kind !== "global" &&
    k.kind !== "inbox"
  );
}

export type ChannelAuth = "owner" | "public";

/** `user:{id}:*` and the inbox are served only to their owner's signed in socket;
 * every other channel is public and read only (spec 0012 AC-9, spec 0020 AC-21). */
export function channelAuth(k: ChannelKey): ChannelAuth {
  return k.kind === "userPortfolio" || k.kind === "userLp" || k.kind === "inbox"
    ? "owner"
    : "public";
}
