"use client";
// The inbox (spec 0019 AC-23): alerts from watched markets, held positions,
// followed traders and watch areas, newest first; opening one goes to its page.
import { cn } from "@/lib/cn";
import type { InboxItem } from "./useInbox";

const ago = (at: number) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - at);
  if (s < 60) return "now";
  if (s < 3_600) return `${Math.floor(s / 60)} min`;
  if (s < 86_400) return `${Math.floor(s / 3_600)} h`;
  return `${Math.floor(s / 86_400)} d`;
};

export function InboxPanel({
  items,
  unread,
  onMarkAllRead,
  onOpen,
}: {
  items: InboxItem[];
  unread: number;
  onMarkAllRead: () => void;
  onOpen: (url: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2 font-sans text-[13px]">
      <div className="flex items-center justify-between">
        <span className="font-data text-[11px] text-content-muted">{unread} unread</span>
        {unread > 0 && (
          <button
            type="button"
            onClick={onMarkAllRead}
            className="font-data text-[11px] text-primary hover:underline"
          >
            Mark all read
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="py-6 text-center font-data text-[12px] text-content-faint">
          No alerts yet. Star a market, follow a trader or watch an area on the map.
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {items.map((i) => (
            <li key={i.id}>
              <button
                type="button"
                onClick={() => i.url && onOpen(i.url)}
                className={cn(
                  "flex w-full flex-col gap-0.5 rounded-control border px-2.5 py-2 text-left hover:border-content-faint",
                  i.read ? "border-hairline" : "border-primary bg-surface-raised",
                )}
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span className="text-content">{i.title}</span>
                  <span className="shrink-0 font-data text-[10px] text-content-faint">
                    {ago(i.at)}
                  </span>
                </span>
                {i.body && <span className="text-[12px] text-content-muted">{i.body}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
