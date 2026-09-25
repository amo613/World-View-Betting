// JSON-safe transport for PortfolioView (bigints as strings), mirroring
// features/trade/dto.ts: /api/portfolio returns this, the client rebuilds the view.
import type { PortfolioView } from "./types";

interface SettlementDto {
  payoutMode: number;
  winPot: string;
  winDivisor: string;
  refundPot: string;
  refundDivisor: string;
  seedDue: string;
}

export interface PortfolioDto {
  positions: {
    marketId: string;
    marketTitle: string;
    outcome: number;
    outcomeLabel: string;
    shares: string;
    costBasis: string;
    priceBps: number;
    status: number;
    winningOutcome?: number;
    /** The market's pool now (q per outcome, the pot's two parts). */
    pool: { q: string[]; poolAmount: string; bonusAmount: string };
    settlement?: SettlementDto;
  }[];
  trades: {
    marketId: string;
    marketTitle: string;
    outcome: number;
    outcomeLabel: string;
    kind: "buy" | "sell";
    shares: string;
    amount: string;
    priceBps: number;
    costBasisRemoved?: string;
    timestamp: number;
  }[];
  settlements: { marketId: string; payout: string; costBasis: string; won: boolean }[];
}

export const portfolioFromDto = (d: PortfolioDto): PortfolioView => ({
  positions: d.positions.map((p) => ({
    ...p,
    shares: BigInt(p.shares),
    costBasis: BigInt(p.costBasis),
    pool: {
      q: p.pool.q.map((v) => BigInt(v)),
      poolAmount: BigInt(p.pool.poolAmount),
      bonusAmount: BigInt(p.pool.bonusAmount),
    },
    settlement: p.settlement
      ? {
          payoutMode: p.settlement.payoutMode,
          winPot: BigInt(p.settlement.winPot),
          winDivisor: BigInt(p.settlement.winDivisor),
          refundPot: BigInt(p.settlement.refundPot),
          refundDivisor: BigInt(p.settlement.refundDivisor),
          seedDue: BigInt(p.settlement.seedDue),
        }
      : undefined,
  })),
  trades: d.trades.map((t) => ({
    ...t,
    shares: BigInt(t.shares),
    amount: BigInt(t.amount),
    costBasisRemoved: t.costBasisRemoved === undefined ? undefined : BigInt(t.costBasisRemoved),
  })),
  settlements: d.settlements.map((s) => ({
    ...s,
    payout: BigInt(s.payout),
    costBasis: BigInt(s.costBasis),
  })),
});
