import { describe, expect, it } from "vitest";
import { MARKET_STATUS } from "./program/constants";
import { claimable, realizedPnl, winRate } from "./portfolio";
import {
  PAYOUT_REFUNDS,
  PAYOUT_WINNERS,
  claimAmount,
  settleVoid,
  settleWinner,
} from "./pricing/pool";

describe("portfolio math on pools (spec 0010 AC-10, AC-11; spec 0018)", () => {
  it("realized P&L is exact over sells and settlements", () => {
    const sells = [
      { proceeds: 60n, costBasisRemoved: 50n },
      { proceeds: 10n, costBasisRemoved: 20n },
    ];
    const settled = [
      { payout: 100n, costBasis: 40n, won: true },
      { payout: 0n, costBasis: 30n, won: false },
    ];
    expect(realizedPnl(sells, settled)).toBe(10n - 10n + 60n - 30n);
  });

  it("win rate over settled positions", () => {
    expect(winRate([])).toBe(0);
    expect(
      winRate([
        { payout: 1n, costBasis: 1n, won: true },
        { payout: 0n, costBasis: 1n, won: false },
      ]),
    ).toBe(0.5);
  });

  it("claimable follows the fixed settlement: winners, refunds, nothing while live", () => {
    const st = settleWinner(1_000_000_000n, 600_000_000n, 10_000_000n, 14_142_136n, 900_000_000n);
    expect(st.payoutMode).toBe(PAYOUT_WINNERS);
    const positions = [
      { outcome: 0, shares: 300_000_000n, costBasis: 250_000_000n },
      { outcome: 1, shares: 100_000_000n, costBasis: 80_000_000n },
    ];
    expect(claimable(MARKET_STATUS.RESOLVED, 0, st, positions)).toBe(
      claimAmount(st, 300_000_000n, 330_000_000n),
    );
    const v = settleVoid(1_000_000_000n, 10_000_000n, 14_142_136n, 900_000_000n);
    expect(v.payoutMode).toBe(PAYOUT_REFUNDS);
    expect(claimable(MARKET_STATUS.VOID, null, v, positions)).toBe(
      claimAmount(v, 0n, 330_000_000n),
    );
    expect(claimable(MARKET_STATUS.OPEN, null, undefined, positions)).toBe(0n);
    expect(claimable(MARKET_STATUS.RESOLVED, 0, undefined, positions)).toBe(0n);
  });
});
