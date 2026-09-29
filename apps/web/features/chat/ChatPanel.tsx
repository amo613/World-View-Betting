"use client";
// The global chat and social panel (spec 0013): the global room, the public ticker
// and the personalized feed. A market's own chat lives in the market popup
// (features/trade/MarketModal.tsx), so this panel never switches rooms.
import { useEffect, useState } from "react";
import { Panel } from "@/components/ui/Panel";
import { Skeleton } from "@/components/hud/states";
import { Composer } from "./Composer";
import { ForYouFeed } from "./ForYouFeed";
import { GlobalTicker } from "./GlobalTicker";
import { MessageList } from "./MessageList";
import { useChatRoom } from "./useChatRoom";
import type { ForYouItem, TickerItem } from "./types";
import { backgroundFetch } from "@/features/protection/backoff";

interface ChatPanelProps {
  connected: boolean;
  onConnect: () => void;
  /** The signed in viewer's Privy id, so their own messages carry no report action. */
  currentUserId: string | null;
  onSelectMarket?: (marketId: string) => void;
}

export function ChatPanel({ connected, onConnect, currentUserId, onSelectMarket }: ChatPanelProps) {
  const room = useChatRoom("global");
  const [forYou, setForYou] = useState<ForYouItem[]>([]);
  const [ticker, setTicker] = useState<TickerItem[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    backgroundFetch("/api/chat/feed/for-you", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : { items: [] }))
      .then((data: { items?: ForYouItem[] }) => setForYou(data.items ?? []))
      .catch(() => setForYou([]));
    backgroundFetch("/api/chat/feed/global", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : { items: [] }))
      .then((data: { items?: TickerItem[] }) => setTicker(data.items ?? []))
      .catch(() => setTicker([]));
    return () => controller.abort();
  }, []);

  return (
    <div className="flex flex-col gap-3">
      <GlobalTicker items={ticker} />

      <Panel title="Global chat">
        <div className="flex flex-col gap-2">
          {room.loading ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          ) : (
            <div className="max-h-96 min-h-24 overflow-y-auto">
              <MessageList
                messages={room.messages}
                onReport={room.report}
                currentUserId={currentUserId}
              />
            </div>
          )}
          <Composer
            connected={connected}
            onConnect={onConnect}
            onSend={room.send}
            sending={room.sending}
            error={room.sendError}
          />
        </div>
      </Panel>

      <Panel title="For you">
        <ForYouFeed items={forYou} onSelect={onSelectMarket} />
      </Panel>
    </div>
  );
}
