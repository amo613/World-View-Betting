// The trader leaderboard (spec 0019 AC-16), ported from TikTok-Battle-Bet's
// rules/realized.ts and rules/ranking.ts to outcomes by index: realized P&L per
// wallet counts a market only once it is final AND nothing is left to pay out
// (every winning share claimed, or a void refunded); per market it is sells plus
// claims minus buys. The week starts Monday 00:00 UTC; the streak counts wins
// (positive) or losses (negative) in a row, newest market first. Pure.

export type LedgerKind = "buy" | "sell" | "claim";

export interface LedgerRow {
  wallet: string;
  market: string;
  outcome: number;
  kind: LedgerKind;
  /** Buys and sells: shares; claims: shares redeemed. */
  shares: bigint;
  /** What moved for the wallet: paid on a buy, received on a sell or claim (e6). */
  amount: bigint;
  /** Unix milliseconds. */
  t: number;
}

export interface FinalMarket {
  status: "open" | "resolved" | "void";
  winner: number | null;
}

export type RankPeriod = "all" | "week";

export interface RankRow {
  wallet: string;
  realized: bigint;
  tradeCount: number;
  marketCount: number;
  /** > 0: wins in a row, < 0: losses in a row (newest market first). */
  streak: number;
}

/** Monday 00:00 UTC of the week holding `now` (ms). */
export function weekStartMs(now: number): number {
  const d = new Date(now);
  const day = (d.getUTCDay() + 6) % 7;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
}

/** Whether a payout is still due on this market for these rows: shares of the
 * winning outcome not yet claimed, or a void position with no refund yet. */
export function payoutPending(rows: LedgerRow[], m: FinalMarket): boolean {
  const held = (outcome: number) =>
    rows
      .filter((r) => r.outcome === outcome && r.kind !== "claim")
      .reduce((s, r) => s + (r.kind === "buy" ? r.shares : -r.shares), 0n);
  const claims = rows.filter((r) => r.kind === "claim");
  if (m.status === "resolved" && m.winner !== null) {
    const claimed = claims.filter((r) => r.outcome === m.winner).reduce((s, r) => s + r.shares, 0n);
    return held(m.winner) > claimed;
  }
  if (m.status === "void") {
    const outcomes = new Set(rows.map((r) => r.outcome));
    const open = [...outcomes].reduce((s, o) => s + held(o), 0n);
    return open > 0n && claims.length === 0;
  }
  return true;
}

/** Realized P&L per market (sells + claims - buys); markets with a payout due are left out. */
export function realizedByMarket(
  rows: LedgerRow[],
  marketOf: (market: string) => FinalMarket | undefined,
): Map<string, bigint> {
  const byMarket = new Map<string, LedgerRow[]>();
  for (const r of rows) byMarket.set(r.market, [...(byMarket.get(r.market) ?? []), r]);
  const out = new Map<string, bigint>();
  for (const [market, list] of byMarket) {
    const m = marketOf(market);
    if (!m || payoutPending(list, m)) continue;
    out.set(
      market,
      list.reduce((s, r) => s + (r.kind === "buy" ? -r.amount : r.amount), 0n),
    );
  }
  return out;
}

/** The leaderboard over `period`, best realized P&L first. */
export function rankWallets(
  rows: LedgerRow[],
  marketOf: (market: string) => FinalMarket | undefined,
  period: RankPeriod,
  now: number,
): RankRow[] {
  const since = period === "week" ? weekStartMs(now) : 0;
  const byWallet = new Map<string, LedgerRow[]>();
  for (const r of rows)
    if (r.t >= since) byWallet.set(r.wallet, [...(byWallet.get(r.wallet) ?? []), r]);
  const out: RankRow[] = [];
  for (const [wallet, list] of byWallet) {
    const realized = realizedByMarket(list, marketOf);
    if (realized.size === 0) continue;
    const last = new Map<string, number>();
    for (const r of list) last.set(r.market, Math.max(last.get(r.market) ?? 0, r.t));
    let streak = 0;
    for (const [, pnl] of [...realized].sort(
      (a, b) => (last.get(b[0]) ?? 0) - (last.get(a[0]) ?? 0),
    )) {
      if (pnl === 0n) continue;
      const dir = pnl > 0n ? 1 : -1;
      if (streak === 0 || Math.sign(streak) === dir) streak += dir;
      else break;
    }
    out.push({
      wallet,
      realized: [...realized.values()].reduce((a, b) => a + b, 0n),
      tradeCount: list.length,
      marketCount: realized.size,
      streak,
    });
  }
  return out.sort((a, b) => (b.realized > a.realized ? 1 : b.realized < a.realized ? -1 : 0));
}
