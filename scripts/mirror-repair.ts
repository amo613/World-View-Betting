// Re-queue the transactions of markets the mirror knows as final but without their
// resolution row (a logs notification the indexer missed): the engine's backlog drain
// reads each transaction again and applies its events (idempotent).
//   npx tsx --tsconfig apps/web/tsconfig.json scripts/mirror-repair.ts
import { sql } from "drizzle-orm";
import { connection } from "./lib";
import { marketPda } from "../packages/domain/src/program/client";
import { getDb } from "../apps/web/lib/db";

async function main(): Promise<void> {
  const conn = connection();
  const gaps = (
    await getDb().execute(sql`
      select m.market_id::text as id from markets m left join resolutions r on r.market_id = m.id
      where m.status in ('resolved', 'voided') and m.market_id is not null and (r.market_id is null or r.tx_sig is null)`)
  ).rows as { id: string }[];
  let queued = 0;
  for (const g of gaps) {
    const sigs = await conn.getSignaturesForAddress(
      marketPda(BigInt(g.id)),
      { limit: 25 },
      "confirmed",
    );
    for (const s of sigs.filter((x) => x.err === null)) {
      const r = await getDb().execute(
        sql`insert into mirror_backlog (tx_sig, kind) values (${s.signature}, 'repair') on conflict (tx_sig) do nothing`,
      );
      queued += r.rowCount ?? 0;
    }
  }
  console.log(
    `${gaps.length} final market(s) without a resolution row; ${queued} transaction(s) queued for the mirror`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
