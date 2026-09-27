"use client";
// The signed in user's inbox (spec 0019 AC-23): the latest notifications and the
// unread count, refetched every minute and at once when the engine publishes a new
// one on the user's private channel (served only to this user's signed in socket).
import { useCallback, useEffect, useState } from "react";
import { authedFetch } from "@/features/account/useAuth";
import { parseChannelKey } from "@/features/realtime/channels";
import { useRealtimeChannel } from "@/features/realtime/useMarketChannel";

export interface InboxItem {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  url: string | null;
  at: number;
  read: boolean;
}

export function useInbox(authenticated: boolean) {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [channel, setChannel] = useState<string | null>(null);
  const live = useRealtimeChannel<{ id: string }>(channel ? parseChannelKey(channel) : null);

  const load = useCallback(async () => {
    if (!authenticated) return;
    const res = await authedFetch("/api/me/inbox");
    if (!res.ok) return;
    const d = (await res.json()) as { items: InboxItem[]; unread: number; channel: string | null };
    setItems(d.items);
    setUnread(d.unread);
    setChannel(d.channel);
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated) {
      setItems([]);
      setUnread(0);
      setChannel(null);
      return;
    }
    void load();
    const id = setInterval(() => void load(), 60_000);
    return () => clearInterval(id);
  }, [authenticated, load]);

  // A live notification: refetch the list (it carries the read state and order).
  useEffect(() => {
    if (live.events.length > 0) void load();
  }, [live.events.length, load]);

  const markAllRead = useCallback(async () => {
    await authedFetch("/api/me/inbox", { read: "all" });
    setUnread(0);
    setItems((l) => l.map((i) => ({ ...i, read: true })));
  }, []);

  return { items, unread, markAllRead, reload: load };
}
