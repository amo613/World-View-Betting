"use client";
// A market's own chat room (the market popup): the room is the market id, so its
// traders talk where they trade. The global room stays in the Chat section.
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import { useChatRoom } from "./useChatRoom";

export function MarketChat({
  marketId,
  connected,
  onConnect,
  currentUserId,
}: {
  marketId: string;
  connected: boolean;
  onConnect: () => void;
  /** The signed in viewer's Privy id, so their own messages carry no report action. */
  currentUserId: string | null;
}) {
  const room = useChatRoom(marketId);
  return (
    <section
      aria-label="Market chat"
      className="flex min-h-[220px] flex-1 flex-col rounded-panel border border-hairline bg-ground"
    >
      <div className="flex items-center gap-2 border-b border-hairline px-3 py-2">
        <span className="font-data text-[11px] uppercase tracking-[0.08em] text-content-muted">
          Market chat
        </span>
        <span className="ml-auto font-data text-[11px] text-content-faint">
          {room.messages.length > 0 ? `${room.messages.length} messages` : ""}
        </span>
      </div>
      <div className="hud-scroll min-h-0 flex-1 overflow-y-auto px-1 py-2">
        {!connected ? (
          <p className="px-2 py-6 text-center text-[12px] text-content-faint">
            Sign in to read and join this market&apos;s chat.
          </p>
        ) : room.loading ? (
          <p className="px-2 py-6 text-center font-data text-[12px] text-content-faint">
            Loading messages…
          </p>
        ) : (
          <MessageList
            messages={room.messages}
            onReport={room.report}
            currentUserId={currentUserId}
          />
        )}
      </div>
      <div className="border-t border-hairline p-2">
        <Composer
          connected={connected}
          onConnect={onConnect}
          onSend={room.send}
          sending={room.sending}
          error={room.sendError}
        />
      </div>
    </section>
  );
}
