// Seeded sample chat data so the panels render before a database is wired
// (mirrors `features/trade/sample.ts`). API routes fall back to this on a
// database error and mark the response `source: "sample"`, never silently.
import type { ChatMessageView, ChatRoom, ForYouItem, PresenceEntry, TickerItem } from "./types";

export function sampleRooms(): ChatRoom[] {
  return [
    { id: "global", type: "global", marketId: null, label: "Global" },
    { id: "42", type: "market", marketId: "42", label: "Will the ceasefire hold past Friday?" },
  ];
}

export function sampleMessages(roomId: string): ChatMessageView[] {
  const base = new Date(Date.now() - 5 * 60_000);
  return [
    {
      id: "1",
      roomId,
      author: { userId: "u1", displayName: "7xKX…9fQ2" },
      body: "Volume is picking up on this one.",
      createdAt: new Date(base.getTime()).toISOString(),
      isDeleted: false,
    },
    {
      id: "2",
      roomId,
      author: { userId: "u2", displayName: "orbit" },
      body: "Yeah, the news feed lit up an hour ago.",
      createdAt: new Date(base.getTime() + 60_000).toISOString(),
      isDeleted: false,
    },
    {
      id: "3",
      roomId,
      author: { userId: "u3", displayName: "3nRt…Lp8s" },
      body: "[message removed]",
      createdAt: new Date(base.getTime() + 120_000).toISOString(),
      isDeleted: true,
    },
  ];
}

export function samplePresence(): PresenceEntry[] {
  return [
    { userId: "u1", displayName: "7xKX…9fQ2", typing: false },
    { userId: "u2", displayName: "orbit", typing: true },
  ];
}

export function sampleForYouFeed(): ForYouItem[] {
  return [
    {
      id: "f1",
      marketId: "42",
      title: "Will the ceasefire hold past Friday?",
      category: "conflict",
      source: "held",
    },
    {
      id: "f2",
      marketId: "17",
      title: "M6+ quake in the Pacific ring within 24h?",
      category: "quakes",
      source: "trending",
    },
    {
      id: "f3",
      marketId: "8",
      title: "Brent crude closes above $90 this week?",
      category: "commodity",
      source: "category_match",
    },
  ];
}

export function sampleTicker(): TickerItem[] {
  const now = Date.now();
  return [
    {
      id: "t1",
      kind: "new_market",
      marketId: "51",
      title: "New market: Typhoon landfall this week?",
      at: new Date(now - 30_000).toISOString(),
    },
    {
      id: "t2",
      kind: "large_trade",
      marketId: "42",
      title: "Large buy on Yes",
      at: new Date(now - 90_000).toISOString(),
      amountUsd: 1_200,
    },
    {
      id: "t3",
      kind: "resolution",
      marketId: "9",
      title: "Resolved: No",
      at: new Date(now - 240_000).toISOString(),
    },
  ];
}
