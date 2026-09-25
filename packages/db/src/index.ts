// Drizzle schema and the single source of truth for the database (spec 0002).
// The Rust engine reads the same schema via sqlx; Drizzle Kit owns migrations.
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { databaseSsl, resolveDatabaseUrl, type Env } from "./env";
import * as schema from "./schema";

export * from "./schema";
export * from "./env";
export { schema };

/** A pool on an explicit URL (TLS chosen from the host: public proxy on, private off).
 * Connections stay open (pg would drop an idle one after 10 s, and the next request
 * then pays a new TCP and TLS handshake to Railway, about half a second) with TCP
 * keepalive; a connection Railway drops while idle is reported, not fatal (an
 * unhandled pool error would end the process). */
export function createDb(connectionString: string) {
  const pool = new Pool({
    connectionString,
    ssl: databaseSsl(connectionString),
    idleTimeoutMillis: 0,
    keepAlive: true,
  });
  pool.on("error", (e) => console.warn("[db] idle connection dropped:", e.message));
  return drizzle(pool, { schema });
}

/** A pool on the resolved Railway URL (spec 0016 AC-6); fails fast on a local host. */
export function createDbFromEnv(env: Env = process.env) {
  return createDb(resolveDatabaseUrl(env));
}

export type Database = ReturnType<typeof createDb>;
