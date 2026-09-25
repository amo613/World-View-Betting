// After a confirmed transaction the execute route writes the Market account's fresh
// state into the mirror rows (TikTok Battle Bet parity: the answer to a transaction
// carries the chain state). The Traded event already carries the pool after the
// trade; the account adds what no event carries (the users' cost basis total) and
// is the same snapshot the engine sweep writes. Slot guarded like every mirror
// write: a later snapshot wins.
import { sql } from "drizzle-orm";
import { big, marketPda } from "@gev/domain/client";
import { chanceBps } from "@gev/domain/pool";
import { getDb } from "./db";
import { getDevnetConnection, getProgram } from "./solana";

export async function syncMarketAccount(marketId: string): Promise<void> {
  // The write lane is the node that just confirmed the transaction: a lagging read
  // node could hand back the account from before it.
  const { context, value } = await getDevnetConnection().getAccountInfoAndContext(
    marketPda(BigInt(marketId)),
    "confirmed",
  );
  if (!value) return;
  const m = getProgram().coder.accounts.decode("market", value.data) as Record<string, unknown> & {
    q: unknown[];
  };
  const b = (v: unknown) => big(v as { toString(): string });
  const n = Number(m.outcomeCount);
  const q = m.q.slice(0, n).map(b);
  const chance = chanceBps(q);
  const slot = context.slot;
  await getDb().transaction(async (tx) => {
    const rows = (
      await tx.execute(sql`
        update markets set pool_amount = ${b(m.poolAmount).toString()}::numeric, bonus_amount = ${b(m.bonusAmount).toString()}::numeric,
               cost_basis_total = ${b(m.costBasisTotal).toString()}::numeric, opened_at = to_timestamp(${Number(b(m.openedTs))}),
               slot = ${slot}::bigint, chain_synced_at = now()
        where market_id = ${marketId}::numeric and coalesce(slot, 0) <= ${slot}::bigint
        returning id`)
    ).rows as { id: string | number }[];
    const id = rows[0]?.id;
    if (id === undefined) return;
    for (let i = 0; i < n; i++) {
      await tx.execute(sql`
        update market_outcomes set shares_out = ${q[i]!.toString()}::numeric,
               current_price = ${((chance[i] ?? 0) / 10_000).toFixed(4)}::numeric, slot = ${slot}::bigint
        where market_id = ${id} and outcome_index = ${i} and coalesce(slot, 0) <= ${slot}::bigint`);
    }
  });
}
