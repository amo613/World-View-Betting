// The leaderboard's reads (spec 0019 AC-16): every buy, sell and claim on a final
// market as ledger rows, the markets' results, and the opted in names; ranked by
// @gev/domain/ranking (the TikTok-Battle-Bet rule). Cached 60 s per process.
import { sql } from "drizzle-orm";
import {
  rankWallets,
  type FinalMarket,
  type LedgerRow,
  type RankPeriod,
  type RankRow,
} from "@gev/domain/ranking";
import { getDb } from "@/lib/db";

export interface LeaderRow {
  rank: number;
  wallet: string;
  /** The handle of a user who opted in to a public profile, else null. */
  name: string | null;
  isPublic: boolean;
  realizedE6: string;
  trades: number;
  markets: number;
  streak: number;
}

let cache: { at: number; ranks: Record<RankPeriod, RankRow[]> } | null = null;

async function ranks(): Promise<Record<RankPeriod, RankRow[]>> {
  if (cache && Date.now() - cache.at < 60_000) return cache.ranks;
  const db = getDb();
  const ledger = (
    await db.execute(sql`
      select t.wallet_pubkey as wallet, m.market_id::text as market, t.outcome_index as outcome,
             t.side::text as kind, t.shares::text as shares, t.cost::text as amount,
             (extract(epoch from t.created_at) * 1000)::bigint as t
      from trades t join markets m on m.id = t.market_id
      where m.status in ('resolved', 'voided')
      union all
      select c.wallet_pubkey, m.market_id::text, c.outcome_index, 'claim', c.shares_redeemed::text,
             c.payout_amount::text, (extract(epoch from c.created_at) * 1000)::bigint
      from claims c join markets m on m.id = c.market_id
      where m.status in ('resolved', 'voided')`)
  ).rows as {
    wallet: string;
    market: string;
    outcome: number;
    kind: LedgerRow["kind"];
    shares: string | null;
    amount: string | null;
    t: string | number;
  }[];
  const finals = (
    await db.execute(sql`
      select m.market_id::text as market, m.status::text as status, r.winning_outcome_index as winner
      from markets m left join resolutions r on r.market_id = m.id
      where m.status in ('resolved', 'voided')`)
  ).rows as { market: string; status: "resolved" | "voided"; winner: number | null }[];
  const rows: LedgerRow[] = ledger.map((r) => ({
    wallet: r.wallet,
    market: r.market,
    outcome: Number(r.outcome),
    kind: r.kind,
    shares: BigInt(r.shares ?? "0"),
    amount: BigInt(r.amount ?? "0"),
    t: Number(r.t),
  }));
  const byMarket = new Map<string, FinalMarket>(
    finals.map((f) => [
      f.market,
      { status: f.status === "voided" ? "void" : "resolved", winner: f.winner },
    ]),
  );
  const now = Date.now();
  const of = (m: string) => byMarket.get(m);
  cache = {
    at: now,
    ranks: { all: rankWallets(rows, of, "all", now), week: rankWallets(rows, of, "week", now) },
  };
  return cache.ranks;
}

/** The top of a period and, when asked, the rank of one wallet. */
export async function readLeaderboard(
  period: RankPeriod,
  wallet: string | null,
  limit = 50,
): Promise<{ rows: LeaderRow[]; me: LeaderRow | null }> {
  const list = (await ranks())[period];
  const top = list.slice(0, limit);
  const mine = wallet ? list.findIndex((r) => r.wallet === wallet) : -1;
  const wallets = [...new Set([...top.map((r) => r.wallet), ...(mine >= 0 ? [wallet!] : [])])];
  const named = wallets.length
    ? ((
        await getDb().execute(sql`
          select wallet_pubkey as wallet, handle from users
          where public_profile and wallet_pubkey in (${sql.join(
            wallets.map((w) => sql`${w}`),
            sql`, `,
          )})`)
      ).rows as { wallet: string; handle: string | null }[])
    : [];
  const names = new Map(named.map((n) => [n.wallet, n.handle]));
  const view = (r: RankRow, i: number): LeaderRow => ({
    rank: i + 1,
    wallet: r.wallet,
    name: names.get(r.wallet) ?? null,
    isPublic: names.has(r.wallet),
    realizedE6: r.realized.toString(),
    trades: r.tradeCount,
    markets: r.marketCount,
    streak: r.streak,
  });
  return {
    rows: top.map(view),
    me: mine >= 0 ? view(list[mine]!, mine) : null,
  };
}
