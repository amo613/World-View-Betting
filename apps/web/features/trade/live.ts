// Merging a realtime odds frame into the market list (spec 0012 AC-3, spec 0016
// slice 12): the channel's state carries the market's chance per outcome and the
// pool (q and the pot's two parts, spec 0018); the list keeps its row snapshot for
// everything else. Pure and unit tested; the page calls it on every channel update.
import { costBasisRemoved } from "@gev/domain/pool";
import type { MarketView, PositionView } from "./types";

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

/** The positions as the frame's pool can hold them. On chain q_i is the seed's
 * shares plus every holder's, so one wallet never holds more than q_i minus the
 * seed. The frame can be newer than the list's position rows (the wallet's own sale
 * arrives by frame before the list refetch): a larger row was sold meanwhile, so it
 * is capped and its cost basis reduced pro rata, as the program books a sale, until
 * the refetch brings the real row. The same array when every row fits. */
export function capToPool(
  positions: PositionView[],
  q: readonly bigint[],
  seedShares: bigint,
): PositionView[] {
  let capped = false;
  const next = positions.map((p) => {
    const room = (q[p.outcome] ?? 0n) - seedShares;
    const cap = room > 0n ? room : 0n;
    if (p.shares <= cap) return p;
    capped = true;
    const removed = costBasisRemoved(p.costBasis, p.shares, p.shares - cap);
    return { ...p, shares: cap, costBasis: p.costBasis - removed };
  });
  return capped ? next : positions;
}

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
    const positions = capToPool(m.positions, q, m.seedShares);
    const same =
      m.livePricesBps?.every((p, i) => p === prices[i]) === true &&
      q.every((v, i) => v === m.q[i]) &&
      poolAmount === m.poolAmount &&
      bonusAmount === m.bonusAmount &&
      positions === m.positions;
    if (same) return m;
    changed = true;
    return { ...m, livePricesBps: prices, q, poolAmount, bonusAmount, positions };
  });
  return changed ? next : markets;
}
