"use client";
import { LiveDot } from "@/components/hud/states";
import type { TickerItem } from "./types";

const KIND_LABEL: Record<TickerItem["kind"], string> = {
  new_market: "NEW",
  resolution: "RESOLVED",
  large_trade: "TRADE",
};

/** The public global activity ticker (spec 0013 AC-7): visible without a
 * login, its own restrained strip — a distinct surface from the news ticker
 * (components/hud/NewsTicker.tsx), never merged into it. */
export function GlobalTicker({ items }: { items: TickerItem[] }) {
  const line = items.length
    ? items.map((i) => `${KIND_LABEL[i.kind]} ${i.title}`).join("      ")
    : "Activity ticker ready — new markets, resolutions, and large trades will stream here.";

  return (
    <div className="flex h-7 items-center gap-2 overflow-hidden rounded-control border border-hairline bg-surface px-2">
      <span className="shrink-0 flex items-center gap-1 font-data text-[10px] font-medium uppercase tracking-wider text-signal">
        <LiveDot live={items.length > 0} /> activity
      </span>
      <div className="min-w-0 flex-1 overflow-hidden whitespace-nowrap font-data text-[11px] text-content-muted">
        {line}
      </div>
    </div>
  );
}
