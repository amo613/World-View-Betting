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

export type ListSort = "busy" | "movers" | "hot";

export const SORTS: { id: ListSort; label: string }[] = [
  { id: "busy", label: "Busy" },
  { id: "movers", label: "Movers" },
  { id: "hot", label: "Hot" },
];

const DAY = 86_400;
/** "Closing soon in view" (spec 0019 AC-10): trading stops within this. */
export const SOON_SECS = 3_600;

/** West, south, east, north of the visible map. */
export type Bounds = [number, number, number, number];

/** Whether a market's place lies in the view (a view across the antimeridian has
 * west above east). */
export function inBounds(m: MarketView, [w, s, e, n]: Bounds): boolean {
  if (typeof m.latitude !== "number" || typeof m.longitude !== "number") return false;
  if (m.latitude < s || m.latitude > n) return false;
  return w <= e ? m.longitude >= w && m.longitude <= e : m.longitude >= w || m.longitude <= e;
}

/** Tradable, in the view and closing within the hour. */
export const closingInView = (m: MarketView, now: number, b: Bounds): boolean =>
  isTradable(m, now) && m.tradingClosesAt - now <= SOON_SECS && inBounds(m, b);
/** Thin pools move on pennies: movers and hot need this much in the pot (e6). */
export const MIN_RANKED_POOL = 20_000_000n;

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

/** The largest chance change of any outcome since `before` (bps, absolute); a
 * market without a trade that early is measured from an even start. */
export function chanceMove(now: number[], before: number[] | null): number {
  const base = before ?? now.map(() => Math.round(10_000 / Math.max(1, now.length)));
  return now.reduce((max, p, i) => Math.max(max, Math.abs(p - (base[i] ?? 0))), 0);
}

/** The signed 24 hour change of the headline outcome (outcome 0) in bps. */
export function change24h(m: MarketView): number {
  const now = pricesOf(m);
  const before = m.info?.prices24h ?? null;
  const base = before?.[0] ?? Math.round(10_000 / Math.max(1, now.length));
  return (now[0] ?? 0) - base;
}

function ranked(m: MarketView): boolean {
  return m.poolAmount + m.bonusAmount >= MIN_RANKED_POOL;
}

/** Busy: tradable markets first (the busiest, then the soonest to close), then
 * closed ones awaiting a result, then settled ones; "Ending soon" orders by close
 * time. Movers: the largest 24 hour, then 1 hour, chance change among markets
 * traded in the last day. Hot: the most volume, then trades, of the last 6 hours. */
export function listMarkets(
  markets: MarketView[],
  query: string,
  filter: ListFilter,
  now: number,
  sort: ListSort = "busy",
  /** With the "On the map" filter: only markets closing within 1 h in this view. */
  soonIn: Bounds | null = null,
): MarketView[] {
  const shown = markets.filter(
    (m) =>
      passes(m, filter, now) &&
      matchesQuery(m, query) &&
      (filter !== "map" || !soonIn || closingInView(m, now, soonIn)),
  );
  if (sort === "movers") {
    const move = (m: MarketView, before: number[] | null) => chanceMove(pricesOf(m), before);
    return shown
      .filter((m) => ranked(m) && (m.info?.volume24h ?? 0n) > 0n)
      .sort(
        (a, b) =>
          move(b, b.info?.prices24h ?? null) - move(a, a.info?.prices24h ?? null) ||
          move(b, b.info?.prices1h ?? null) - move(a, a.info?.prices1h ?? null),
      );
  }
  if (sort === "hot") {
    return shown
      .filter((m) => ranked(m) && (m.info?.trades6h ?? 0) > 0)
      .sort((a, b) => {
        const v = (b.info?.volume6h ?? 0n) - (a.info?.volume6h ?? 0n);
        return v !== 0n ? (v > 0n ? 1 : -1) : (b.info?.trades6h ?? 0) - (a.info?.trades6h ?? 0);
      });
  }
  const rank = (m: MarketView) =>
    isTradable(m, now)
      ? 0
      : m.status === MARKET_STATUS.RESOLVED || m.status === MARKET_STATUS.VOID
        ? 2
        : 1;
  const volume = (m: MarketView) => m.info?.volume24h ?? 0n;
  return shown.sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    if (filter !== "ending") {
      const v = volume(b) - volume(a);
      if (v !== 0n) return v > 0n ? 1 : -1;
    }
    return a.tradingClosesAt - b.tradingClosesAt;
  });
}

/** "Near me" (spec 0019 AC-25): markets with a place within `km` of the viewer's
 * location, nearest first. The location stays in the browser and is never stored. */
export const NEAR_KM = 500;

export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const r = Math.PI / 180;
  const h =
    Math.sin(((bLat - aLat) * r) / 2) ** 2 +
    Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLon - aLon) * r) / 2) ** 2;
  return 12_742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function nearMe(
  markets: MarketView[],
  at: { latitude: number; longitude: number },
  km = NEAR_KM,
): MarketView[] {
  return markets
    .filter((m) => typeof m.latitude === "number" && typeof m.longitude === "number")
    .map((m) => ({ m, d: distanceKm(at.latitude, at.longitude, m.latitude!, m.longitude!) }))
    .filter((x) => x.d <= km)
    .sort((a, b) => a.d - b.d)
    .map((x) => x.m);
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
