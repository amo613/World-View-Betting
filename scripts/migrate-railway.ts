// Apply the base schema (drizzle/0000_init.sql) to the Railway Postgres. The
// managed image (PostgreSQL 18) has no timescaledb/postgis, so hypertable,
// compression and retention statements are skipped (those tables stay plain
// tables). Every table, enum, index, constraint and the chat seed apply. The URL
// comes from the shared resolver (spec 0016 AC-6), never localhost.
// Run: npm run migrate:railway
import { readFileSync } from "node:fs";
import { config } from "dotenv";
import { Client } from "pg";
import { databaseSsl, hostOf, resolveDatabaseUrl } from "../packages/db/src/env";

config({ path: ".env.local" });

const SKIP = /timescaledb|create_hypertable|add_compression_policy|add_retention_policy/i;

async function main() {
  const url = resolveDatabaseUrl();
  const sql = readFileSync("drizzle/0000_init.sql", "utf8");
  const statements = sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);

  const c = new Client({ connectionString: url, ssl: databaseSsl(url) });
  await c.connect();
  let applied = 0;
  let skipped = 0;
  for (const s of statements) {
    if (SKIP.test(s)) {
      skipped++;
      continue;
    }
    try {
      await c.query(s);
      applied++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (/already exists|duplicate/i.test(msg)) {
        skipped++;
        continue;
      }
      console.error("FAILED:", s.slice(0, 90), "\n ", msg);
      throw e;
    }
  }
  const tables = await c.query(
    "select count(*)::int n from information_schema.tables where table_schema='public'",
  );
  const rooms = await c.query("select count(*)::int n from chat_rooms where type='global'");
  console.log(`[${hostOf(url)}] applied ${applied}, skipped ${skipped} (timescaledb/postgis)`);
  console.log(
    `public tables: ${tables.rows[0].n}, global chat room seeded: ${rooms.rows[0].n === 1}`,
  );
  await c.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
