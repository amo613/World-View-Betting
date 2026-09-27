"use client";
// One chat room (spec 0013): its history from /api/chat/rooms/{room}/messages once,
// then every message over the engine's WebSocket (`room:{room}:chat`, appended
// live), sending and reporting. A message you send shows at once and is confirmed
// by the socket echo (deduplicated by id). The global chat and a market's chat
// (the market popup) share it.
import { useEffect, useState } from "react";
import { useRealtimeChannel } from "@/features/realtime/useMarketChannel";
import { mergeMessages } from "./live";
import type { ChatMessageView } from "./types";
import { limitNotice } from "@/features/protection/notice";
import { backgroundFetch } from "@/features/protection/backoff";

export interface ChatRoom {
  messages: ChatMessageView[];
  loading: boolean;
  sending: boolean;
  sendError: string | null;
  send: (body: string) => Promise<void>;
  report: (messageId: string) => Promise<void>;
}

export function useChatRoom(room: string): ChatRoom {
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [loading, setLoading] = useState(true);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    backgroundFetch(`/api/chat/rooms/${encodeURIComponent(room)}/messages`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : { messages: [] }))
      // History arrives newest first; the list reads oldest to newest.
      .then((data: { messages?: ChatMessageView[] }) =>
        setMessages([...(data.messages ?? [])].reverse()),
      )
      .catch(() => setMessages([]))
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [room]);

  const live = useRealtimeChannel<unknown>({ kind: "roomChat", room });
  useEffect(() => {
    if (live.events.length === 0) return;
    setMessages((prev) => mergeMessages(prev, live.events));
  }, [live.events, live.version]);

  const send = async (body: string) => {
    setSending(true);
    setSendError(null);
    try {
      const res = await fetch(`/api/chat/rooms/${encodeURIComponent(room)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        setSendError(limitNotice(res) ?? payload?.error ?? "Message was not sent.");
        return;
      }
      const created = (await res.json()) as ChatMessageView;
      setMessages((prev) => mergeMessages(prev, [created]));
    } catch {
      setSendError("Message was not sent. Check your connection.");
    } finally {
      setSending(false);
    }
  };

  const report = async (messageId: string) => {
    await fetch(`/api/chat/messages/${encodeURIComponent(messageId)}/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "reported from chat" }),
    }).catch(() => undefined);
  };

  return { messages, loading, sending, sendError, send, report };
}
