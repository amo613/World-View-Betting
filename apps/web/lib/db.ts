// Postgres client for the web API routes. `packages/db` is the single Drizzle
// schema (the Rust engine reads the same tables); this just memoizes one pool
// per process. The URL is resolved lazily on first real use through the shared
// resolver (spec 0016 AC-6: the Railway database only, public URL locally,
// private URL deployed, a localhost URL is refused), so `next build`/typecheck
// never needs a live database, but the first request that touches Postgres
// fails fast and loudly with a named error (AGENTS.md: no silent failures).
import { createDbFromEnv, type Database } from "@gev/db";

declare global {
  // `var` is required here (not a lint violation in an ambient `declare
  // global` block): a Next.js dev hot-reload singleton, the same pattern the
  // Drizzle/Prisma docs use, so route reloads do not leak pools.
  var __gevDb: Database | undefined;
}

/** The one Postgres pool for apps/web, created lazily on first use. */
export function getDb(): Database {
  if (!globalThis.__gevDb) {
    globalThis.__gevDb = createDbFromEnv();
  }
  return globalThis.__gevDb;
}
