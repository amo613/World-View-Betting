// Portfolio math (spec 0010 AC-10, AC-11, on the pools of spec 0018): realized P&L,
// win rate and what a position can claim, all derived at read time (never stored).
// A live position's value is its sale value from the pool quote (the web's
// features/trade/quote.ts). Amounts in e6 base units. Pure so the whole portfolio
// is unit tested.
import { MARKET_STATUS } from "./program/constants";
import { claimAmount, type Settlement } from "./pricing/pool";

export interface Position {
  outcome: number;
  shares: bigint;
  costBasis: bigint;
}

/** One realized sell: the on chain `cost_basis_removed` is mirrored per sell (AC-11). */
export interface SellFill {
  proceeds: bigint;
  costBasisRemoved: bigint;
}

/** One settled position at resolution or void. */
export interface SettledPosition {
  payout: bigint;
  costBasis: bigint;
  won: boolean;
}

/** Exact realized P&L: sum(sell proceeds - cost basis removed) + sum(settled payout - cost basis). */
export function realizedPnl(sells: SellFill[], settlements: SettledPosition[]): bigint {
  const fromSells = sells.reduce((a, s) => a + (s.proceeds - s.costBasisRemoved), 0n);
  const fromSettle = settlements.reduce((a, s) => a + (s.payout - s.costBasis), 0n);
  return fromSells + fromSettle;
}

/** Win rate = won / settled positions (0 when nothing has settled). */
export function winRate(settlements: SettledPosition[]): number {
  if (settlements.length === 0) return 0;
  return settlements.filter((s) => s.won).length / settlements.length;
}

/** What one wallet's position in a finalized pool claims (spec 0018 "Claims"): its
 * winning shares' formula payout plus its share of the refund pot, from the
 * settlement fixed at finalization; 0 while the market is live. */
export function claimable(
  status: number,
  winningOutcome: number | null,
  settlement: Settlement | undefined,
  positions: Position[],
): bigint {
  if (!settlement || (status !== MARKET_STATUS.RESOLVED && status !== MARKET_STATUS.VOID))
    return 0n;
  const winning =
    status === MARKET_STATUS.RESOLVED && winningOutcome !== null
      ? positions.filter((p) => p.outcome === winningOutcome).reduce((a, p) => a + p.shares, 0n)
      : 0n;
  const costBasis = positions.reduce((a, p) => a + p.costBasis, 0n);
  return claimAmount(settlement, winning, costBasis);
}
