// The market list's search, filters and order (pure): what the left column shows.
import { MARKET_STATUS, RESOLUTION_MODE } from "@gev/domain/program";
import { chanceOf } from "@/features/trade/quote";
import type { MarketView } from "@/features/trade/types";

export type ListFilter = "all" | "data" | "optimistic" | "ending" | "map";

export const FILTERS: { id: ListFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "data", label: "Data" },
  { id: "optimistic", label: "Optimistic" },
  { id: "ending", label: "Ending soon" },
  { id: "map", label: "On the map" },
];

const DAY = 86_400;

export const isOptimistic = (m: MarketView): boolean =>
  m.resolutionMode === RESOLUTION_MODE.optimistic;

/** Open and before its trading close. */
export const isTradable = (m: MarketView, now: number): boolean =>
  m.status === MARKET_STATUS.OPEN && m.tradingClosesAt > now;

/** Whether a market fits the search words: every word must appear in its question,
 * outcomes, category, kind or country. */
export function matchesQuery(m: MarketView, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [
    m.title,
    ...m.outcomeLabels,
    m.info?.category ?? "",
    m.info?.kind?.replace(/_/g, " ") ?? "",
    m.info?.country ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return words.every((w) => hay.includes(w));
}

function passes(m: MarketView, filter: ListFilter, now: number): boolean {
  switch (filter) {
    case "all":
      return true;
    case "data":
      return !isOptimistic(m);
    case "optimistic":
      return isOptimistic(m);
    case "ending":
      return isTradable(m, now) && m.tradingClosesAt - now <= DAY;
    case "map":
      return typeof m.latitude === "number" && typeof m.longitude === "number";
  }
}

/** Tradable markets first (the busiest, then the soonest to close), then closed
 * ones awaiting a result, then settled ones. "Ending soon" orders by close time. */
export function listMarkets(
  markets: MarketView[],
  query: string,
  filter: ListFilter,
  now: number,
): MarketView[] {
  const rank = (m: MarketView) =>
    isTradable(m, now)
      ? 0
      : m.status === MARKET_STATUS.RESOLVED || m.status === MARKET_STATUS.VOID
        ? 2
        : 1;
  const volume = (m: MarketView) => m.info?.volume24h ?? 0n;
  return markets
    .filter((m) => passes(m, filter, now) && matchesQuery(m, query))
    .sort((a, b) => {
      const r = rank(a) - rank(b);
      if (r !== 0) return r;
      if (filter !== "ending") {
        const v = volume(b) - volume(a);
        if (v !== 0n) return v > 0n ? 1 : -1;
      }
      return a.tradingClosesAt - b.tradingClosesAt;
    });
}

/** "14h 22m", "1d 13h", "45m", or null once past. */
export function timeLeft(until: number, now: number): string | null {
  const s = until - now;
  if (s <= 0) return null;
  const d = Math.floor(s / DAY);
  const h = Math.floor((s % DAY) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  if (d > 0) return `${d}d ${String(h).padStart(2, "0")}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${Math.max(1, m)}m`;
}

/** The current chance per outcome in bps: the live channel's, else the pool's. */
export const pricesOf = (m: MarketView): number[] => m.livePricesBps ?? chanceOf(m);
