// Portfolio aggregation across markets (spec 0010 AC-10, AC-11) on the pools of
// spec 0018: a live position is worth its sale value (the ticket's own quote), a
// final one what it claims from the fixed settlement. Thin wrappers over the tested
// per market math in @gev/domain/portfolio and features/trade/quote; this module
// only sums across a wallet's book. Pure, no I/O: unit tested directly.
import {
  claimable,
  realizedPnl,
  winRate,
  type Position,
  type SellFill,
} from "@gev/domain/portfolio";
import { MARKET_STATUS } from "@gev/domain/program";
import { payoutIfWinsE6, sellValue, type FeeRates } from "@/features/trade/quote";
import type { MarketView } from "@/features/trade/types";
import type { MarketPositionView, PortfolioView, SettlementItem, TradeHistoryItem } from "./types";

export interface PositionRow extends MarketPositionView {
  /** What selling the position now returns (0 once the market is final or trading stopped). */
  value: bigint;
  /** What the position pays if its outcome wins and the market ended now. */
  payoutIfWins: bigint;
  unrealizedPnl: bigint;
}

const isLive = (status: number) => status === MARKET_STATUS.OPEN;

/** Sale value, payout if it wins, and unrealized P&L per position (AC-10). */
export function withValue(positions: MarketPositionView[], fees: FeeRates): PositionRow[] {
  return positions.map((p) => {
    const value = isLive(p.status) ? sellValue(p.pool, p.outcome, p, fees) : 0n;
    return {
      ...p,
      value,
      payoutIfWins: payoutIfWinsE6(p.pool, p.outcome, p.shares),
      unrealizedPnl: isLive(p.status) ? value - p.costBasis : 0n,
    };
  });
}

export const totalValue = (positions: MarketPositionView[], fees: FeeRates): bigint =>
  withValue(positions, fees).reduce((acc, r) => acc + r.value, 0n);

export const totalUnrealizedPnl = (positions: MarketPositionView[], fees: FeeRates): bigint =>
  withValue(positions, fees).reduce((acc, r) => acc + r.unrealizedPnl, 0n);

/** Realized P&L across every market: sells (proceeds - cost basis removed) plus
 * settlements (payout - cost basis), spec 0010 AC-11, exact because it is built
 * from the mirrored on chain `cost_basis_removed`, never re derived from prices. */
export function totalRealizedPnl(
  trades: TradeHistoryItem[],
  settlements: SettlementItem[],
): bigint {
  const sells: SellFill[] = trades
    .filter((t) => t.kind === "sell")
    .map((t) => ({ proceeds: t.amount, costBasisRemoved: t.costBasisRemoved ?? 0n }));
  return realizedPnl(sells, settlements);
}

/** Total claimable across every final market, per market (a claim pays the whole
 * position of one market at once). */
export function totalClaimable(positions: MarketPositionView[]): bigint {
  const byMarket = new Map<string, { head: MarketPositionView; positions: Position[] }>();
  for (const p of positions) {
    const entry = byMarket.get(p.marketId) ?? { head: p, positions: [] };
    entry.positions.push(p);
    byMarket.set(p.marketId, entry);
  }
  let total = 0n;
  for (const { head, positions: pos } of byMarket.values()) {
    total += claimable(head.status, head.winningOutcome ?? null, head.settlement, pos);
  }
  return total;
}

/** What this wallet claims from one market view (the ticket's claim button). */
export const claimableOf = (m: MarketView): bigint =>
  claimable(m.status, m.winningOutcome ?? null, m.settlement, m.positions);

/** What selling every position in one market view returns now. */
export const positionWorth = (m: MarketView, fees: FeeRates): bigint =>
  m.positions.reduce((acc, p) => acc + sellValue(m, p.outcome, p, fees), 0n);

export interface PortfolioSummary {
  totalValue: bigint;
  totalUnrealizedPnl: bigint;
  totalRealizedPnl: bigint;
  totalClaimable: bigint;
  winRate: number;
}

export function summarize(portfolio: PortfolioView, fees: FeeRates): PortfolioSummary {
  return {
    totalValue: totalValue(portfolio.positions, fees),
    totalUnrealizedPnl: totalUnrealizedPnl(portfolio.positions, fees),
    totalRealizedPnl: totalRealizedPnl(portfolio.trades, portfolio.settlements),
    totalClaimable: totalClaimable(portfolio.positions),
    winRate: winRate(portfolio.settlements),
  };
}
