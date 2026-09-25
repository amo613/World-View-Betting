// Merging a realtime odds frame into the market list (spec 0012 AC-3, spec 0016
// slice 12): the channel's state carries the market's chance per outcome and the
// pool (q and the pot's two parts, spec 0018); the list keeps its row snapshot for
// everything else. Pure and unit tested; the page calls it on every channel update.
import type { MarketView } from "./types";

export interface OddsState {
  market_id: number | string;
  prices_bps: number[];
  /** Every outcome's shares as strings (u64 safe). */
  q?: string[];
  pool_amount?: string;
  bonus_amount?: string;
}

/** True when the frame is a well formed odds state. */
export function isOddsState(v: unknown): v is OddsState {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    (typeof o.market_id === "number" || typeof o.market_id === "string") &&
    Array.isArray(o.prices_bps) &&
    o.prices_bps.every((p) => typeof p === "number")
  );
}

const DIGITS = /^\d+$/;
const bigOr = (v: string | undefined, fallback: bigint): bigint =>
  v && DIGITS.test(v) ? BigInt(v) : fallback;

/** The markets with the frame applied to its market; other markets untouched; the
 * same array when nothing changed (so React skips a render). */
export function mergeLiveOdds(markets: MarketView[], frame: OddsState | null): MarketView[] {
  if (!frame) return markets;
  const id = String(frame.market_id);
  let changed = false;
  const next = markets.map((m) => {
    if (m.marketId !== id) return m;
    const n = m.outcomeLabels.length;
    const prices = frame.prices_bps.slice(0, n);
    if (prices.length !== n) return m;
    const q =
      frame.q && frame.q.length >= n && frame.q.slice(0, n).every((v) => DIGITS.test(v))
        ? frame.q.slice(0, n).map((v) => BigInt(v))
        : m.q;
    const poolAmount = bigOr(frame.pool_amount, m.poolAmount);
    const bonusAmount = bigOr(frame.bonus_amount, m.bonusAmount);
    const same =
      m.livePricesBps?.every((p, i) => p === prices[i]) === true &&
      q.every((v, i) => v === m.q[i]) &&
      poolAmount === m.poolAmount &&
      bonusAmount === m.bonusAmount;
    if (same) return m;
    changed = true;
    return { ...m, livePricesBps: prices, q, poolAmount, bonusAmount };
  });
  return changed ? next : markets;
}
