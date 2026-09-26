// A creator's public profile (spec 0019 AC-15): only for a user who opted in
// (`users.public_profile`). Markets created (by the on chain creator wallet),
// their volume, the creator fees earned, and the dispute rate (resolved or
// proposed markets that drew a dispute).
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";

export interface CreatorProfile {
  wallet: string;
  handle: string | null;
  since: number;
  markets: number;
  open: number;
  volumeE6: string;
  feesE6: string;
  proposed: number;
  disputed: number;
  recent: {
    marketId: string;
    question: string;
    status: string;
    volumeE6: string;
    createdAt: number;
  }[];
}

/** The profile, or null when the wallet has none or keeps it private. */
export async function readCreator(wallet: string): Promise<CreatorProfile | null> {
  const db = getDb();
  const user = (
    await db.execute(sql`
      select handle, extract(epoch from created_at)::bigint as since
      from users where wallet_pubkey = ${wallet} and public_profile limit 1`)
  ).rows[0] as { handle: string | null; since: string | number } | undefined;
  if (!user) return null;
  const stats = (
    await db.execute(sql`
      with mine as (select id, market_id, question, status, created_at from markets where creator_pubkey = ${wallet})
      select (select count(*)::int from mine) as markets,
             (select count(*)::int from mine where status = 'open') as open,
             coalesce((select sum(t.cost) from trades t join mine on mine.id = t.market_id), 0)::text as volume,
             coalesce((select sum(t.creator_fee) from trades t join mine on mine.id = t.market_id), 0)::text as fees,
             (select count(distinct p.market_id)::int from market_proposals p join mine on mine.id = p.market_id) as proposed,
             (select count(distinct p.market_id)::int from market_disputes d join market_proposals p on p.id = d.proposal_id
                join mine on mine.id = p.market_id) as disputed`)
  ).rows[0] as {
    markets: number;
    open: number;
    volume: string;
    fees: string;
    proposed: number;
    disputed: number;
  };
  const recent = (
    await db.execute(sql`
      select m.market_id::text as "marketId", m.question, m.status::text as status,
             coalesce((select sum(t.cost) from trades t where t.market_id = m.id), 0)::text as "volumeE6",
             extract(epoch from m.created_at)::bigint as "createdAt"
      from markets m where m.creator_pubkey = ${wallet} and m.market_id is not null
      order by m.created_at desc limit 20`)
  ).rows as (Omit<CreatorProfile["recent"][number], "createdAt"> & {
    createdAt: string | number;
  })[];
  return {
    wallet,
    handle: user.handle,
    since: Number(user.since),
    markets: stats.markets,
    open: stats.open,
    volumeE6: stats.volume.split(".")[0] ?? "0",
    feesE6: stats.fees.split(".")[0] ?? "0",
    proposed: stats.proposed,
    disputed: stats.disputed,
    recent: recent.map((r) => ({
      ...r,
      volumeE6: r.volumeE6.split(".")[0] ?? "0",
      createdAt: Number(r.createdAt),
    })),
  };
}

/** The dispute rate as a share of markets that reached a proposal (0..1), or null. */
export const disputeRate = (p: Pick<CreatorProfile, "proposed" | "disputed">): number | null =>
  p.proposed > 0 ? p.disputed / p.proposed : null;
