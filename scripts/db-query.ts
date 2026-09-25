// Ad hoc read only query against the Railway database (dev helper, prints rows).
// Usage: npx tsx scripts/db-query.ts "select ..."
import { config } from "dotenv";
import { sql } from "drizzle-orm";
import { createDbFromEnv } from "../packages/db/src/index";

config({ path: ".env.local" });

async function main() {
  const q = process.argv[2];
  if (!q || !/^\s*(select|with|explain)\b/i.test(q)) throw new Error("read only: pass a select");
  const r = await createDbFromEnv().execute(sql.raw(q));
  for (const row of r.rows) console.log(JSON.stringify(row));
  console.log(`(${r.rows.length} rows)`);
  process.exit(0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
