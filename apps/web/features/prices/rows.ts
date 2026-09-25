// Pure helpers for the prices section (unit tested): the change versus the
// previous close, the tab filter and search, the price and change formats, and
// the stale rule for a quote.
import type { PriceRow } from "../../lib/prices";

export type PriceKind = "stock" | "crypto";

/** The change in percent versus the previous close, rounded to two decimals. */
export function changePct(price: number | null, prevClose: number | null): number | null {
  if (price === null || prevClose === null || !(prevClose > 0)) return null;
  return Math.round((price / prevClose - 1) * 100 * 100) / 100;
}

/** Rows of one kind, matching the query on symbol or name (case insensitive), in the stored order. */
export function filterInstruments(rows: PriceRow[], kind: PriceKind, query: string): PriceRow[] {
  const q = query.trim().toLowerCase();
  return rows.filter(
    (r) =>
      r.kind === kind &&
      (!q || r.symbol.toLowerCase().includes(q) || r.name.toLowerCase().includes(q)),
  );
}

/** "86,310.66", "227.40", "0.4213": more decimals the smaller the price. */
export function formatPrice(price: number | null): string {
  if (price === null || !Number.isFinite(price)) return "—";
  const digits = price >= 100 ? 2 : price >= 1 ? 2 : 4;
  return price.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** "+1.24%" / "−0.80%" / "—". */
export function formatChange(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return "—";
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
  return `${sign}${Math.abs(pct).toFixed(2)}%`;
}

/** A quote older than three feed intervals (or with no time) is stale. */
export function isStaleQuote(
  observedAt: number | null,
  intervalSecs: number,
  nowSecs: number,
): boolean {
  if (observedAt === null) return true;
  return nowSecs - observedAt > Math.max(intervalSecs, 60) * 3;
}
