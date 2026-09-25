"use client";
import { cn } from "@/lib/cn";
import type { ForYouItem } from "./types";

const SOURCE_LABEL: Record<ForYouItem["source"], string> = {
  held: "Your position",
  traded: "You traded",
  category_match: "Similar category",
  region_match: "Similar region",
  trending: "Trending",
  global: "Global",
};

/** The personalized ranked feed (spec 0013 AC-8): a transparent, capped list —
 * every item shows why it is here (the candidate source), never a black box. */
export function ForYouFeed({
  items,
  onSelect,
}: {
  items: ForYouItem[];
  onSelect?: (marketId: string) => void;
}) {
  if (items.length === 0) {
    return (
      <p className="py-4 text-center text-[12px] text-content-faint">
        Nothing yet — trade or hold a market to personalize this.
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-1">
      {items.map((item) => (
        <li key={item.id}>
          <button
            onClick={() => onSelect?.(item.marketId)}
            className={cn(
              "flex w-full flex-col gap-0.5 rounded-control border border-hairline bg-ground px-2 py-1.5 text-left transition-colors",
              "hover:bg-surface-raised",
            )}
          >
            <span className="text-[13px] text-content">{item.title}</span>
            <span className="flex items-center gap-1.5 text-[11px] text-content-faint">
              {item.category && <span className="uppercase tracking-wider">{item.category}</span>}
              <span>· {SOURCE_LABEL[item.source]}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
