// Shared by the spec 0020 live scripts (e2e-protection, protection-load,
// protection-calibrate): the edge target, the security events in Railway's private
// Redis (through scripts/railway-redis.ts), this machine's address as the edge sees
// it, the class bursts, and each API path's class read from the route files
// themselves. Never prints a secret.
import { execFile } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { config } from "dotenv";
import { ipKey, type ProtectionClass } from "../packages/domain/src/protection";
import { redisCall } from "./railway-redis";

config({ path: ".env.local" });

export function must(key: string): string {
  const v = process.env[key]?.trim();
  if (!v) throw new Error(`missing ${key}`);
  return v;
}

export const EDGE = must("EDGE_PUBLIC_URL").replace(/\/$/, "");
export const UA = { "user-agent": "gev-protection-check/1.0" };
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Ev = Record<string, string>;

export async function events(
  sinceMs: number,
  pred: (e: Ev) => boolean = () => true,
): Promise<Ev[]> {
  const [reply] = await redisCall([["XREVRANGE", "sec:events", "+", "-", "COUNT", 10_000]]);
  return (reply as [string, string[]][])
    .map(([, f]) => Object.fromEntries(f.flatMap((v, i) => (i % 2 ? [] : [[v, f[i + 1]!]]))) as Ev)
    .filter((e) => Number(e.ts) >= sinceMs && pred(e));
}

/** Poll `get` until it returns something or `ms` pass (a read of Railway's Redis
 * takes about 3 s, so the polls are that far apart). */
export async function until<T>(
  get: () => Promise<T | null | undefined>,
  ms: number,
): Promise<T | null> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(1_000)) {
    const v = await get();
    if (v) return v;
  }
  return null;
}

export const XSS = "q=%3Cscript%3Ealert(1)%3C/script%3E";
/** Probe paths start here; the load profile ignores their events. */
export const PROBE_PREFIX = "/e2e-";

/** Every address this machine reaches the edge with, as IP keys. Some connections go
 * out through more than one public address (the engineer's line uses two, about
 * half the connections each), so per address limits split. Harmless probes on
 * unique paths, read back from the edge's access log (no strike). */
export async function myAddresses(probes = 24): Promise<string[]> {
  const route = `${PROBE_PREFIX}ip-${Date.now()}`;
  // All at once: the line picks the address per connection, and parallel requests
  // open their own connections, so every address shows up.
  await Promise.all(
    Array.from({ length: probes }, (_, i) =>
      fetch(`${EDGE}${route}-${i}`, { headers: UA }).then((r) => r.body?.cancel()),
    ),
  );
  const line = new RegExp(`ip="([^"]+)"[^\\n]*path="${route}-\\d+"`, "g");
  let seen: string[] = [];
  const all = await until(async () => {
    const { stdout } = await promisify(execFile)(
      "railway",
      ["logs", "--service", "edge", "--lines", "3000"],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    seen = [...stdout.matchAll(line)].map((m) => m[1]!);
    return seen.length >= probes ? seen : null;
    // Railway's log ingestion lags up to a minute or two after a flood of lines.
  }, 150_000);
  const keys = new Set((all ?? seen).map((ip) => ipKey(ip)).filter((k): k is string => !!k));
  if (keys.size === 0) throw new Error(`the edge log shows none of the probes ${route}-*`);
  return [...keys];
}

/** One attack probe on a unique path; its shield event (one strike on one address). */
export async function attackProbe(): Promise<Ev | null> {
  const since = Date.now() - 1_000;
  const route = `${PROBE_PREFIX}attack-${Date.now()}`;
  await fetch(`${EDGE}${route}?${XSS}`, { headers: UA });
  return until(async () => (await events(since, (e) => e.route === route))[0], 30_000);
}

export interface Burst {
  cls: ProtectionClass;
  method: "GET" | "POST";
  path: (i: number) => string;
  body?: unknown;
}

/** One visitor request per class (a cache busting counter where the edge caches). */
export const BURSTS: Burst[] = [
  { cls: "public_read", method: "GET", path: (i) => `/api/markets?e2e=${i}` },
  {
    cls: "map",
    method: "GET",
    // A small view: the limit counts requests, not bytes.
    path: (i) => `/api/map/quakes?bbox=10,50,11,51&zoom=8&e2e=${i}`,
  },
  { cls: "public_api", method: "GET", path: (i) => `/api/public/v1/markets?limit=1&e2e=${i}` },
  { cls: "social", method: "POST", path: () => "/api/follows", body: {} },
  { cls: "money", method: "POST", path: () => "/api/faucet", body: {} },
  { cls: "proxy_geocode", method: "GET", path: () => "/api/geocode?q=Berlin" },
  {
    cls: "proxy_rpc",
    method: "POST",
    path: () => "/api/rpc",
    body: { jsonrpc: "2.0", id: 1, method: "getHealth" },
  },
  { cls: "admin", method: "GET", path: () => "/api/admin/audit" },
];

/** `count` requests of a burst at `perSecond`, in batches sized to the rate; returns
 * each answer with the time it was sent. */
export async function burst(
  b: Burst,
  count: number,
  perSecond = 30,
): Promise<{ at: number; res: Response }[]> {
  const out: { at: number; res: Response }[] = [];
  // Enough requests in flight to keep the rate while each one takes a few hundred ms.
  const size = Math.max(10, Math.ceil(perSecond / 3));
  for (let i = 0; i < count; i += size) {
    const started = Date.now();
    const batch = await Promise.all(
      Array.from({ length: Math.min(size, count - i) }, async (_, k) => {
        const at = Date.now();
        const res = await fetch(`${EDGE}${b.path(i + k)}`, {
          method: b.method,
          headers: { ...UA, accept: "application/json", "content-type": "application/json" },
          body: b.body === undefined ? undefined : JSON.stringify(b.body),
        });
        return { at, res };
      }),
    );
    out.push(...batch);
    await sleep(Math.max(0, (size * 1000) / perSecond - (Date.now() - started)));
  }
  return out;
}

/** Each API path pattern with its class per method, from `apps/web/app/api/**\/route.ts`
 * (`export const GET = protect("<class>", ...)`); static paths before dynamic ones. */
export function routeClasses(): { re: RegExp; methods: Record<string, string> }[] {
  const root = "apps/web/app/api";
  const out: { re: RegExp; methods: Record<string, string>; dynamic: number }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name === "route.ts") {
        const src = readFileSync(p, "utf8");
        const methods: Record<string, string> = {};
        for (const m of src.matchAll(
          /export const (GET|POST|DELETE|PUT|PATCH) = protect\(\s*"([a-z_]+)"/g,
        ))
          methods[m[1]!] = m[2]!;
        const segs = path.relative("apps/web/app", dir).split(path.sep);
        const dynamic = segs.filter((s) => s.startsWith("[")).length;
        const re = new RegExp(
          `^/${segs.map((s) => (s.startsWith("[...") ? ".+" : s.startsWith("[") ? "[^/]+" : s)).join("/")}$`,
        );
        out.push({ re, methods, dynamic });
      }
    }
  };
  walk(root);
  return out.sort((a, b) => a.dynamic - b.dynamic);
}

/** The class of a request, or null for pages, assets and the socket. */
export function classOf(
  table: ReturnType<typeof routeClasses>,
  method: string,
  pathname: string,
): string | null {
  const hit = table.find((r) => r.re.test(pathname));
  return hit?.methods[method] ?? null;
}

/** The most requests inside any 60 s window of these send times. */
export function peakPerMinute(times: number[]): number {
  const t = [...times].sort((a, b) => a - b);
  let best = 0;
  for (let i = 0, j = 0; j < t.length; j++) {
    while (t[j]! - t[i]! >= 60_000) i++;
    best = Math.max(best, j - i + 1);
  }
  return best;
}
