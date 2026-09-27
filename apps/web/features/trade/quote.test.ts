import { describe, expect, it } from "vitest";
import { MIN_TRADE, buyShares, sellGross, totalFee } from "@gev/domain/pool";
import {
  chanceOf,
  minOutOf,
  noCounterBet,
  payoutIfNowE6,
  payoutIfWinsE6,
  quoteBuy,
  quoteSell,
  sellValue,
  type QuoteMarket,
} from "./quote";

const U = 1_000_000n;
const FEES = { tradingFeeBps: 150, feePoolBps: 2_500 };
// A fresh yes/no pool: 10 shares per outcome, C0 = 14.142136 in the pool.
const fresh = (): QuoteMarket => ({
  q: [10n * U, 10n * U],
  poolAmount: 14_142_136n,
  bonusAmount: 0n,
});

describe("the ticket quote is the program's pool math (spec 0018 AC-1, AC-4, AC-12)", () => {
  it("a buy: fee off the gross, the net through buyShares, the pool part into the bonus", () => {
    const q = quoteBuy(fresh(), 0, 100n * U, FEES);
    expect(q.ok).toBe(true);
    expect(q.fee).toBe(1_500_000n);
    expect(q.net).toBe(98_500_000n);
    expect(q.shares).toBe(buyShares([10n * U, 10n * U], 0, 98_500_000n));
    expect(q.after.poolAmount).toBe(14_142_136n + 98_500_000n);
    expect(q.after.bonusAmount).toBe(375_000n); // 25 % of the fee
    expect(q.after.q).toEqual([10n * U + q.shares, 10n * U]);
    expect(q.chanceAfterBps).toBe(chanceOf(q.after)[0]);
    expect(q.avgPriceBps).toBe(Number((100n * U * 10_000n) / q.shares));
    // A winner is paid at least 1 per share.
    expect(q.payoutPerShareAfterE6 >= U).toBe(true);
  });

  it("a sell: the gross through sellGross, the payout net of the fee", () => {
    const m = quoteBuy(fresh(), 1, 50n * U, FEES).after;
    const held = { shares: m.q[1]! - 10n * U, costBasis: 49_250_000n };
    const q = quoteSell(m, 1, held.shares / 2n, held, FEES);
    const gross = sellGross(m.q, 1, held.shares / 2n);
    expect(q.ok).toBe(true);
    expect(q.gross).toBe(gross);
    expect(q.fee).toBe(totalFee(gross, 150));
    expect(q.payout).toBe(gross - q.fee);
    expect(q.after.poolAmount).toBe(m.poolAmount - gross);
    expect(sellValue(m, 1, held, FEES)).toBe(quoteSell(m, 1, held.shares, held, FEES).payout);
  });

  it("a sell larger than the pool's shares is no quote, never a throw (a holding older than the pool)", () => {
    // The pool is back at the seed's 10 shares while the holding still claims 169.4111.
    const held = { shares: 169_411_100n, costBasis: 120_000_000n };
    expect(() => sellGross(fresh().q, 1, held.shares)).toThrow("InsufficientShares");
    expect(quoteSell(fresh(), 1, held.shares, held, FEES)).toMatchObject({
      ok: false,
      reason: "insufficient_shares",
      payout: 0n,
    });
    expect(sellValue(fresh(), 1, held, FEES)).toBe(0n);
  });

  it("refuses what the program refuses: too small, more than held, a bad outcome", () => {
    expect(quoteBuy(fresh(), 0, MIN_TRADE - 1n, FEES)).toMatchObject({
      ok: false,
      reason: "too_small",
    });
    expect(quoteBuy(fresh(), 2, 5n * U, FEES)).toMatchObject({ ok: false, reason: "invalid" });
    expect(quoteSell(fresh(), 0, 5n, { shares: 4n, costBasis: 4n }, FEES)).toMatchObject({
      ok: false,
      reason: "insufficient_shares",
    });
    const m = quoteBuy(fresh(), 0, 5n * U, FEES).after;
    expect(quoteSell(m, 0, 1n, { shares: 10n, costBasis: 10n }, FEES)).toMatchObject({
      ok: false,
      reason: "too_small",
    });
    expect(quoteBuy(fresh(), 0, MIN_TRADE, FEES).ok).toBe(true);
  });

  it("shows the chance, the payout if it ended now and the missing counter bet", () => {
    const m = fresh();
    expect(chanceOf(m)).toEqual([5_000, 5_000]);
    expect(noCounterBet(m, 0, 10n * U)).toBe(true);
    const after = quoteBuy(m, 0, 10n * U, FEES).after;
    expect(noCounterBet(after, 0, 10n * U)).toBe(true); // only "yes" was bought
    expect(noCounterBet(after, 1, 10n * U)).toBe(false); // "yes" is a counter bet to "no"
    const pot = after.poolAmount + after.bonusAmount;
    expect(payoutIfNowE6(after, 0)).toBe((pot * U) / after.q[0]!);
    expect(payoutIfWinsE6(after, 0, 5n * U)).toBe((5n * U * pot) / after.q[0]!);
  });

  it("accepts the quote minus the 1 % tolerance", () => {
    expect(minOutOf(1_000_000n)).toBe(990_000n);
  });
});
