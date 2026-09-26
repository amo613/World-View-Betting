import { describe, expect, it } from "vitest";
import {
  payoutPending,
  rankWallets,
  weekStartMs,
  type FinalMarket,
  type LedgerRow,
} from "./ranking";

const NOW = Date.UTC(2026, 8, 30, 12); // Wednesday, 30 September 2026
const row = (
  wallet: string,
  market: string,
  kind: LedgerRow["kind"],
  shares: number,
  amount: number,
  t: number,
  outcome = 0,
): LedgerRow => ({
  wallet,
  market,
  outcome,
  kind,
  shares: BigInt(shares),
  amount: BigInt(amount),
  t,
});

describe("leaderboard (spec 0019 AC-16, ported from TikTok-Battle-Bet)", () => {
  it("starts the week on Monday 00:00 UTC", () => {
    expect(new Date(weekStartMs(NOW)).toISOString()).toBe("2026-09-28T00:00:00.000Z");
    expect(new Date(weekStartMs(Date.UTC(2026, 8, 28, 0, 30))).toISOString()).toBe(
      "2026-09-28T00:00:00.000Z",
    );
    expect(new Date(weekStartMs(Date.UTC(2026, 8, 27, 23))).toISOString()).toBe(
      "2026-09-21T00:00:00.000Z",
    );
  });

  it("counts a market only when final and paid out", () => {
    const won: FinalMarket = { status: "resolved", winner: 0 };
    const buy = row("u", "m", "buy", 10, 8, 1);
    expect(payoutPending([buy], won)).toBe(true); // the winning shares are not claimed yet
    expect(payoutPending([buy, row("u", "m", "claim", 10, 10, 2)], won)).toBe(false);
    expect(payoutPending([row("u", "m", "buy", 10, 8, 1, 1)], won)).toBe(false); // a loser has nothing due
    expect(payoutPending([buy], { status: "void", winner: null })).toBe(true);
    expect(
      payoutPending([buy, row("u", "m", "claim", 0, 8, 2)], { status: "void", winner: null }),
    ).toBe(false);
    expect(payoutPending([buy], { status: "open", winner: null })).toBe(true);
  });

  it("ranks by realized P&L with the week filter and the streak", () => {
    const markets: Record<string, FinalMarket> = {
      m1: { status: "resolved", winner: 0 },
      m2: { status: "resolved", winner: 0 },
      m3: { status: "resolved", winner: 0 },
      m4: { status: "open", winner: null },
    };
    const old = weekStartMs(NOW) - 3_600_000;
    const rows = [
      row("u", "m1", "buy", 10, 8, old),
      row("u", "m1", "claim", 10, 10, old + 1), // +2, last week
      row("u", "m2", "buy", 10, 8, NOW - 3_000),
      row("u", "m2", "claim", 10, 10, NOW - 2_000), // +2, newest
      row("u", "m3", "buy", 10, 8, NOW - 9_000, 1), // the losing outcome, -8, older
      row("u", "m4", "buy", 10, 8, NOW - 100), // open: not counted
      row("v", "m2", "buy", 5, 4, NOW - 1_000),
      row("v", "m2", "claim", 5, 5, NOW - 500), // +1
    ];
    const of = (m: string) => markets[m];
    expect(rankWallets(rows, of, "all", NOW).map((r) => [r.wallet, r.realized, r.streak])).toEqual([
      ["v", 1n, 1],
      ["u", -4n, 1],
    ]);
    expect(rankWallets(rows, of, "week", NOW).find((r) => r.wallet === "u")).toMatchObject({
      realized: -6n,
      marketCount: 2,
      tradeCount: 4,
    });
    expect(rankWallets([row("w", "m4", "buy", 1, 1, NOW)], of, "all", NOW)).toEqual([]);
  });

  it("sells count as realized once the market is final", () => {
    const rows = [row("u", "m", "buy", 10, 8, 1), row("u", "m", "sell", 10, 9, 2)];
    const final = () => ({ status: "resolved" as const, winner: 1 });
    expect(rankWallets(rows, final, "all", NOW)[0]?.realized).toBe(1n);
  });
});
