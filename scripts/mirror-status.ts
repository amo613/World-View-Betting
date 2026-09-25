// Show what the chain mirror holds on Railway (spec 0016 slice 4 evidence): row
// counts per mirror table, the market rows with their pools, and the positions and
// trades. Read only. Run: npm run mirror:status
import { config } from "dotenv";
import { Client } from "pg";
import { databaseSsl, hostOf, resolveDatabaseUrl } from "../packages/db/src/env";

config({ path: ".env.local" });

const TABLES = [
  "markets",
  "market_outcomes",
  "positions",
  "trades",
  "claims",
  "refunds",
  "sessions",
  "market_proposals",
  "market_disputes",
  "evidence",
  "mirror_backlog",
  "sync_cursors",
  "price_ticks",
];

async function main() {
  const url = resolveDatabaseUrl();
  const c = new Client({ connectionString: url, ssl: databaseSsl(url) });
  await c.connect();
  console.log(`mirror status on ${hostOf(url)}`);
  for (const t of TABLES) {
    const r = await c.query(`select count(*)::int as n from ${t}`);
    console.log(t.padEnd(18), String(r.rows[0].n).padStart(6));
  }
  console.log("--- markets");
  console.table(
    (
      await c.query(
        "select market_id::text as id, status, hold_kind, resolution_mode as mode, outcome_count as n, seed_shares::text as seed, seed_cost::text as c0, pool_amount::text as pool, bonus_amount::text as bonus, payout_mode, seed_due::text as seed_due, creator_pubkey is not null as creator, slot from markets order by market_id",
      )
    ).rows,
  );
  console.log("--- outcomes (newest market)");
  console.table(
    (
      await c.query(
        "select m.market_id::text as id, o.outcome_index as i, o.label, o.current_price::text as chance, o.shares_out::text as q, o.slot from market_outcomes o join markets m on m.id = o.market_id where m.id = (select id from markets order by market_id desc limit 1) order by o.outcome_index",
      )
    ).rows,
  );
  console.log("--- positions");
  console.table(
    (
      await c.query(
        "select m.market_id::text as id, left(p.wallet_pubkey, 8) as wallet, p.outcome_index as i, p.shares::text as shares, p.cost_basis::text as cost_basis, p.slot from positions p join markets m on m.id = p.market_id order by m.market_id desc, p.outcome_index",
      )
    ).rows,
  );
  console.log("--- trades (latest 5)");
  console.table(
    (
      await c.query(
        "select m.market_id::text as id, left(t.wallet_pubkey, 8) as wallet, t.side, t.outcome_index as i, t.shares::text as shares, t.cost::text as cost, t.pool_fee::text as pool_fee, t.creator_fee::text as creator_fee, t.protocol_fee::text as protocol_fee, t.prices_after, left(t.tx_sig, 12) as sig, t.slot from trades t join markets m on m.id = t.market_id order by t.created_at desc limit 5",
      )
    ).rows,
  );
  console.log("--- backlog");
  console.table(
    (
      await c.query(
        "select left(tx_sig, 12) as sig, kind, attempts, left(last_error, 60) as last_error from mirror_backlog order by first_seen_at desc limit 5",
      )
    ).rows,
  );
  console.log(
    "--- cursors",
    (await c.query("select name, last_slot, updated_at from sync_cursors")).rows,
  );
  console.log("--- layer rows (map_events_latest, current window) and feed jobs");
  console.table(
    (
      await c.query(
        "select layer, count(*)::int as rows_total, count(*) filter (where expires_at > now())::int as live, count(*) filter (where country is not null)::int as tagged, max(observed_at) as newest from map_events_latest group by layer order by layer",
      )
    ).rows,
  );
  console.table(
    (
      await c.query(
        "select job, layer, source, interval_secs, last_run_at, last_success_at, last_error, last_count from feed_jobs order by job",
      )
    ).rows,
  );
  console.log(
    "--- news_items",
    (
      await c.query(
        "select count(*)::int as n, count(*) filter (where country is not null)::int as tagged, max(published_at) as newest from news_items",
      )
    ).rows[0],
  );
  console.log("--- country_instability (top 8)");
  console.table(
    (
      await c.query(
        "select country, score::float8 as score, trend, sub_c::float8 as conflict, sub_u::float8 as unrest, sub_s::float8 as security, updated_at from country_instability order by score desc limit 8",
      )
    ).rows,
  );
  await c.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
