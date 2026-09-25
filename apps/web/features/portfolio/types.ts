// The portfolio view: this wallet's positions across every market and read time
// P&L (spec 0010 AC-10, AC-11) on the pools of spec 0018. Amounts are e6 base units
// as bigint, prices in bps, matching features/trade.
import type { Settlement } from "@gev/domain/pool";
import type { QuoteMarket } from "@/features/trade/quote";
export interface MarketPositionView {
  marketId: string;
  marketTitle: string;
  outcome: number;
  outcomeLabel: string;
  shares: bigint;
  costBasis: bigint;
  /** This outcome's chance now, in bps (spec 0018 AC-5). */
  priceBps: number;
  /** 0 Open, 1 Suspended, 2 Closed, 3 Resolved, 4 Void (constants.rs). */
  status: number;
  winningOutcome?: number;
  /** The market's pool now: a live position's value is its sale value from it. */
  pool: QuoteMarket;
  /** The settlement once the market is final: the claim follows from it. */
  settlement?: Settlement;
}

export interface TradeHistoryItem {
  marketId: string;
  marketTitle: string;
  outcome: number;
  outcomeLabel: string;
  kind: "buy" | "sell";
  shares: bigint;
  /** Collateral paid (buy) or proceeds received (sell), e6. */
  amount: bigint;
  priceBps: number;
  /** Only present on a sell (on chain Traded.cost_basis_removed, spec 0010 AC-11). */
  costBasisRemoved?: bigint;
  timestamp: number;
}

export interface SettlementItem {
  marketId: string;
  payout: bigint;
  costBasis: bigint;
  won: boolean;
}

export interface PortfolioView {
  positions: MarketPositionView[];
  trades: TradeHistoryItem[];
  settlements: SettlementItem[];
}
