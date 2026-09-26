// The win behind a share page (spec 0019 AC-17): the market with the wallet's
// positions and the wallet's claim on it, reduced by winOf.
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { listMarkets } from "@/lib/markets";
import { winOf, type Win } from "./share";

export async function readWin(marketId: string, wallet: string): Promise<Win | null> {
  if (!/^\d+$/.test(marketId) || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return null;
  const [m] = await listMarkets(wallet, { marketId });
  if (!m) return null;
  const claim = (
    await getDb().execute(sql`
      select coalesce(sum(c.payout_amount), 0)::text as payout, coalesce(sum(c.cost_basis), 0)::text as cost_basis
      from claims c join markets mk on mk.id = c.market_id
      where mk.market_id = ${marketId}::numeric and c.wallet_pubkey = ${wallet}`)
  ).rows[0] as { payout: string; cost_basis: string } | undefined;
  const whole = (v: string | undefined) => BigInt((v ?? "0").split(".")[0] || "0");
  return winOf(
    m,
    claim && whole(claim.payout) > 0n
      ? { payout: whole(claim.payout), costBasis: whole(claim.cost_basis) }
      : null,
  );
}
