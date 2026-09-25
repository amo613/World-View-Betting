// The one place the database URL is resolved (spec 0016 AC-6). The database is
// the Railway Postgres, only: locally the app reaches it through the public proxy
// (RAILWAY_DATABASE_PUBLIC_URL), deployed on Railway through the private network
// (RAILWAY_DATABASE_URL). A localhost URL is refused so nobody builds against a
// local docker database by accident. Every reader of the database (web, engine
// scripts, drizzle-kit) goes through this; the Rust engine mirrors the same rule.
export type Env = Record<string, string | undefined>;

export class DatabaseUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatabaseUrlError";
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** True when the process runs inside a Railway service (Railway sets these). */
export const isDeployedOnRailway = (env: Env = process.env): boolean =>
  Boolean(env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID || env.RAILWAY_SERVICE_ID);

/** Hostname of a Postgres URL, tolerant of passwords with special characters. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    const m = /@([^/:?]+)/.exec(url) ?? /:\/\/([^/:?]+)/.exec(url);
    return (m?.[1] ?? "").toLowerCase();
  }
}

const HINT =
  "DATABASE_URL must be the Railway database: set RAILWAY_DATABASE_PUBLIC_URL (local) or RAILWAY_DATABASE_URL (deployed)";

/**
 * Resolve the database URL: deployed → the private URL, else the public URL,
 * with a plain DATABASE_URL accepted last only when it is not a local host.
 * Throws a DatabaseUrlError (fail fast at start) when nothing usable is set.
 */
export function resolveDatabaseUrl(env: Env = process.env): string {
  const order = isDeployedOnRailway(env)
    ? ["RAILWAY_DATABASE_URL", "DATABASE_URL"]
    : ["RAILWAY_DATABASE_PUBLIC_URL", "DATABASE_URL"];
  for (const name of order) {
    const value = env[name]?.trim();
    if (!value) continue;
    const host = hostOf(value);
    if (LOCAL_HOSTS.has(host)) throw new DatabaseUrlError(`${name} points at ${host}. ${HINT}.`);
    return value;
  }
  throw new DatabaseUrlError(`No database URL set. ${HINT}.`);
}

/** SSL options for node-postgres: the public proxy is reached over TLS, the
 * private Railway network is not. */
export function databaseSsl(url: string): false | { rejectUnauthorized: boolean } {
  const host = hostOf(url);
  if (host.endsWith(".railway.internal") || LOCAL_HOSTS.has(host)) return false;
  return { rejectUnauthorized: false };
}
