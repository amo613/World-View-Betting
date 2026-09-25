// Chance history types for the chart, shared by the /api/markets/[id]/ticks route
// and the client: every point comes from a real trade (trades.prices_after, the
// Traded event's chance after the trade, spec 0018 AC-5), seeded with the chance
// the pool opens at.
import { chanceBps } from "@gev/domain/pool";

export interface PriceTick {
  /** Unix seconds. */
  t: number;
  /** Chance per outcome in bps, index aligned with outcomeLabels. */
  pricesBps: number[];
}

export interface MarketTicksResponse {
  marketId: string;
  outcomeLabels: string[];
  ticks: PriceTick[];
}

/** The chance a pool opens at: the seed puts the same shares on every outcome, so
 * each has `1 / n` (floored like the program's Traded event). */
export const openingPricesBps = (outcomeCount: number): number[] =>
  chanceBps(new Array<bigint>(Math.max(outcomeCount, 1)).fill(1n));
