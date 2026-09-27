"use client";
// The React seam for spec 0012's realtime channels. One RealtimeClient is
// shared across every call (module-level singleton), so N components watching
// the same market cost this client one subscription, matching the gateway's own
// one-upstream-per-channel fan-out (AC-1) instead of one socket per component.
import { useEffect, useState } from "react";
import { authedFetch } from "@/features/account/useAuth";
import { channelKey, type ChannelKey } from "./channels";
import { RealtimeClient } from "./client";
import { initialChannelState, type ChannelState } from "./conflate";
import { socketUrl } from "./socket-url";

let sharedClient: RealtimeClient | null = null;

/** Lazily creates the shared client, browser-only (there is no WebSocket during
 * SSR) and only once an engine gateway URL is actually configured. Until then —
 * true on devnet before spec 0012's gateway is deployed — every hook below just
 * stays at its initial (empty, ungapped) state; callers already render sample
 * data as their default (features/trade, features/portfolio), so this is a
 * silent, safe no-op rather than a thrown error. */
function getSharedClient(): RealtimeClient | null {
  if (typeof window === "undefined") return null;
  const url = socketUrl(process.env.NEXT_PUBLIC_REALTIME_WS_URL, window.location);
  sharedClient ??= new RealtimeClient({ url });
  return sharedClient;
}

/** Subscribe to any channel in the spec 0012 grammar (channels.ts); conflates
 * per that channel's kind (a state channel keeps the latest, an event channel
 * keeps every message — AC-3). Read `.latest` for a state channel, `.events`
 * for an event channel's full log, and `.gap` to know a resync is in flight. */
export function useRealtimeChannel<T>(key: ChannelKey | null): ChannelState<T> {
  const keyStr = key ? channelKey(key) : null;
  const [state, setState] = useState<ChannelState<T>>(() => initialChannelState<T>());

  useEffect(() => {
    const client = getSharedClient();
    if (!client || !key) return;
    setState(initialChannelState<T>());
    return client.subscribe<T>(key, setState);
    // `keyStr` is `key`'s full content, stable across renders; `key` itself is
    // a fresh object every render and would resubscribe on every one.
  }, [keyStr]);

  return state;
}

/** A socket ticket for the signed in user (spec 0020 AC-21), null when there is none. */
async function fetchTicket(): Promise<string | null> {
  const res = await authedFetch("/api/realtime/ticket");
  if (!res.ok) return null;
  return ((await res.json()) as { ticket?: string }).ticket ?? null;
}

/** Signs the shared socket in while `signedIn`, so the user's portfolio and inbox
 * channels flow to this browser only (spec 0020 AC-21). */
export function useRealtimeAuth(signedIn: boolean): void {
  useEffect(() => {
    getSharedClient()?.setTicketSource(signedIn ? fetchTicket : null);
  }, [signedIn]);
}

/** The socket's connection state for the status bar: null when no gateway is configured. */
export function useRealtimeStatus(): boolean | null {
  const [open, setOpen] = useState<boolean | null>(null);
  useEffect(() => {
    const client = getSharedClient();
    if (!client) return;
    client.connect();
    return client.subscribeStatus(setOpen);
  }, []);
  return open;
}

export type MarketChannelKind = "odds" | "trades" | "lifecycle" | "viewers";

function marketChannelKey(marketId: string, kind: MarketChannelKind): ChannelKey {
  switch (kind) {
    case "odds":
      return { kind: "marketOdds", marketId };
    case "trades":
      return { kind: "marketTrades", marketId };
    case "lifecycle":
      return { kind: "marketLifecycle", marketId };
    case "viewers":
      return { kind: "marketViewers", marketId };
  }
}

/** One market's odds, trades, lifecycle or viewer-count channel: the hook
 * trade/portfolio components use to show live data without touching the
 * WebSocket client directly (spec 0012). */
export function useMarketChannel<T>(marketId: string, kind: MarketChannelKind): ChannelState<T> {
  return useRealtimeChannel<T>(marketChannelKey(marketId, kind));
}
