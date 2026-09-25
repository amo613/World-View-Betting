// Apply a Drizzle migration file to the Railway Postgres, statement by statement
// and idempotently (re-runs skip "already exists"). TimescaleDB/PostGIS statements
// are skipped because the managed Railway image has neither extension (verified:
// PostgreSQL 18, pg_available_extensions lists none of them), so those tables
// stay plain tables with btree indexes. The URL comes from the shared resolver
// (spec 0016 AC-6): the public Railway URL locally, the private one deployed,
// never localhost.
// Usage:
//   npm run migrate                              # drizzle/0002_v1_additions.sql
//   npm run migrate -- drizzle/0004b_db_first.sql
import { readFileSync } from "node:fs";
import { config } from "dotenv";
import { Client } from "pg";
import { databaseSsl, hostOf, resolveDatabaseUrl } from "../packages/db/src/env";

config({ path: ".env.local" });

const SKIP =
  /timescaledb|create_hypertable|add_compression_policy|add_retention_policy|postgis|AddGeometryColumn/i;
const IDEMPOTENT = /already exists|duplicate/i;

async function main() {
  const url = resolveDatabaseUrl();
  const file = process.argv[2] ?? "drizzle/0002_v1_additions.sql";
  const target = hostOf(url);

  const sql = readFileSync(file, "utf8");
  // Strip line comments so header text (which may mention PostGIS/TimescaleDB) never
  // trips the SKIP filter; test and run the comment-free SQL.
  const statements = sql
    .split("--> statement-breakpoint")
    .map((s) => s.replace(/--[^\n]*$/gm, "").trim())
    .filter((s) => s.length > 0);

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
      if (IDEMPOTENT.test(msg)) {
        skipped++;
        continue;
      }
      console.error("FAILED:", s.replace(/\s+/g, " ").slice(0, 100), "\n  ", msg);
      throw e;
    }
  }
  const tables = await c.query(
    "select count(*)::int n from information_schema.tables where table_schema='public'",
  );
  console.log(
    `[${target}] ${file}: applied ${applied}, skipped ${skipped}; public tables now ${tables.rows[0].n}`,
  );
  await c.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
