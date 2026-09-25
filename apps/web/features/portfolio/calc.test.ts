import { describe, expect, it } from "vitest";
import { MARKET_STATUS } from "@gev/domain/program";
import { claimAmount, settleVoid, settleWinner } from "@gev/domain/pool";
import { quoteBuy, sellValue, type QuoteMarket } from "@/features/trade/quote";
import { summarize, totalClaimable, totalRealizedPnl, withValue } from "./calc";
import type { MarketPositionView } from "./types";

const U = 1_000_000n;
const FEES = { tradingFeeBps: 150, feePoolBps: 2_500 };
const fresh = (): QuoteMarket => ({
  q: [10n * U, 10n * U],
  poolAmount: 14_142_136n,
  bonusAmount: 0n,
});

// A pool where this wallet bought 20 tUSDC of "yes" and someone else 10 of "no".
const afterYes = quoteBuy(fresh(), 0, 20n * U, FEES);
const pool = quoteBuy(afterYes.after, 1, 10n * U, FEES).after;
const yes: MarketPositionView = {
  marketId: "7",
  marketTitle: "M",
  outcome: 0,
  outcomeLabel: "Yes",
  shares: afterYes.shares,
  costBasis: afterYes.net,
  priceBps: 0,
  status: MARKET_STATUS.OPEN,
  pool,
};

describe("portfolio on pools (spec 0010 AC-10, AC-11; spec 0018)", () => {
  it("a live position is worth its sale value, and pays shares * pot / q if it wins", () => {
    const [row] = withValue([yes], FEES);
    expect(row!.value).toBe(sellValue(pool, 0, yes, FEES));
    expect(row!.unrealizedPnl).toBe(row!.value - yes.costBasis);
    expect(row!.payoutIfWins).toBe(
      (yes.shares * (pool.poolAmount + pool.bonusAmount)) / pool.q[0]!,
    );
  });

  it("a final position has no sale value; it claims from the settlement, per market", () => {
    const pot = pool.poolAmount + pool.bonusAmount;
    const st = settleWinner(pot, pool.q[0]!, 10n * U, 14_142_136n, afterYes.net + 9_850_000n);
    const resolved = { ...yes, status: MARKET_STATUS.RESOLVED, winningOutcome: 0, settlement: st };
    expect(withValue([resolved], FEES)[0]!.value).toBe(0n);
    expect(totalClaimable([resolved])).toBe(claimAmount(st, yes.shares, yes.costBasis));
    const v = settleVoid(pot, 10n * U, 14_142_136n, afterYes.net + 9_850_000n);
    const voided = { ...yes, status: MARKET_STATUS.VOID, settlement: v };
    expect(totalClaimable([voided])).toBe(claimAmount(v, 0n, yes.costBasis));
    expect(totalClaimable([yes])).toBe(0n);
  });

  it("realized P&L and the summary", () => {
    const trades = [
      {
        marketId: "7",
        marketTitle: "M",
        outcome: 0,
        outcomeLabel: "Yes",
        kind: "sell" as const,
        shares: 1n,
        amount: 12n,
        priceBps: 0,
        costBasisRemoved: 10n,
        timestamp: 1,
      },
    ];
    const settlements = [{ marketId: "8", payout: 30n, costBasis: 20n, won: true }];
    expect(totalRealizedPnl(trades, settlements)).toBe(2n + 10n);
    const s = summarize({ positions: [yes], trades, settlements }, FEES);
    expect(s.totalValue).toBe(sellValue(pool, 0, yes, FEES));
    expect(s.totalRealizedPnl).toBe(12n);
    expect(s.winRate).toBe(1);
  });
});
