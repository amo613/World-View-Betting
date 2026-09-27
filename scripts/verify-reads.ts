// Verify the web read routes against a running server (spec 0016 AC-5): hit each
// route once cold, then N times, report p95 and fail if any route misses the
// budget. Optionally scan a production build's route chunks for the Anchor client
// (no read route may bundle it). Run against a production build, not the dev
// server (the dev server compiles routes on first hit, which is not what users
// get):
//   npm run -w @gev/web build && npm run -w @gev/web start   # port 3003
//   BASE=http://localhost:3003 BUDGET_MS=400 npx tsx scripts/verify-reads.ts
// Through the edge (spec 0020 AC-28): EDGE_PUBLIC_URL=https://<edge domain> instead of BASE.
// BUDGET_MS defaults to 400 (the local budget over the public Railway URL; the in
// region budget of 150 applies to the deployed service).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const BASE = process.env.BASE ?? process.env.EDGE_PUBLIC_URL ?? "http://localhost:3003";
const BUDGET_MS = Number(process.env.BUDGET_MS ?? "400");
const SAMPLES = Number(process.env.SAMPLES ?? "10");
const WORLD = "bbox=-180,-85,180,85&zoom=2";
const EU = "bbox=-10,35,30,60&zoom=5";

// key = the route's name in the report, url = the request.
const ROUTES: Array<{ key: string; url: string }> = [
  { key: "markets", url: "/api/markets" },
  { key: "ticks", url: "/api/markets/1/ticks" },
  { key: "portfolio", url: "/api/portfolio?wallet=11111111111111111111111111111111" },
  { key: "session", url: "/api/session?wallet=11111111111111111111111111111111" },
  { key: "news", url: "/api/news?country=Ukraine" },
  { key: "country", url: "/api/country?name=Ukraine" },
  { key: "instability", url: "/api/map/instability" },
  { key: "map.quakes", url: `/api/map/quakes?${WORLD}` },
  { key: "map.news", url: `/api/map/news?${WORLD}` },
  { key: "map.conflict", url: `/api/map/conflict?${WORLD}` },
  { key: "map.fires", url: `/api/map/fires?${WORLD}` },
  { key: "map.flights", url: `/api/map/flights?${EU}` },
  { key: "map.ships", url: `/api/map/ships?${WORLD}` },
  { key: "map.cameras", url: `/api/map/cameras?${EU}` },
  { key: "map.volcanoes", url: `/api/map/volcanoes?${WORLD}` },
  { key: "map.storms", url: `/api/map/storms?${WORLD}` },
  { key: "map.cyclones", url: `/api/map/cyclones?${WORLD}` },
  { key: "map.disasters", url: `/api/map/disasters?${WORLD}` },
  { key: "map.aurora", url: `/api/map/aurora?${WORLD}` },
  { key: "map.airquality", url: `/api/map/airquality?${WORLD}` },
  { key: "map.satellites", url: `/api/map/satellites?${WORLD}` },
  { key: "map.quotes", url: `/api/map/quotes?${WORLD}` },
  { key: "quotes.history", url: "/api/quotes/NVDA?range=24h" },
];

const p95 = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(0.95 * (s.length - 1)))] ?? 0;
};

async function timeOnce(url: string): Promise<{ ms: number; status: number }> {
  const t = performance.now();
  const res = await fetch(BASE + url, { headers: { accept: "application/json" } });
  await res.arrayBuffer();
  return { ms: performance.now() - t, status: res.status };
}

/** Does a built route chunk (or any chunk it requires) mention the Anchor client? */
function routeBundlesAnchor(routeDir: string): boolean | null {
  const file = path.join(routeDir, "route.js");
  if (!existsSync(file)) return null;
  const seen = new Set<string>();
  const stack = [file];
  const needle = /anchor-lang|coral-xyz\/anchor|AnchorProvider/;
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f) || !existsSync(f)) continue;
    seen.add(f);
    const src = readFileSync(f, "utf8");
    if (needle.test(src)) return true;
    for (const m of src.matchAll(/require\("([^"]+\.js)"\)/g)) {
      const dep = path.resolve(path.dirname(f), m[1]!);
      if (dep.includes(`${path.sep}.next${path.sep}`)) stack.push(dep);
    }
  }
  return false;
}

/** The newest mirrored market id, so the ticks route is timed on a real market. */
async function newestMarketId(): Promise<string | null> {
  try {
    const res = await fetch(`${BASE}/api/markets`);
    const j = (await res.json()) as { markets?: { marketId: string }[] };
    return j.markets?.[0]?.marketId ?? null;
  } catch {
    return null;
  }
}

async function main() {
  console.log(`verify-reads: base ${BASE}, budget ${BUDGET_MS} ms, samples ${SAMPLES}`);
  const id = await newestMarketId();
  if (id)
    for (const r of ROUTES) if (r.key === "ticks") r.url = `/api/markets/${id}/ticks?range=7d`;
  let failed = 0;
  console.log("route".padEnd(28), "cold ms".padStart(8), "p95 ms".padStart(8), "status", "ok");
  for (const r of ROUTES) {
    try {
      const cold = await timeOnce(r.url);
      const warm: number[] = [];
      for (let i = 0; i < SAMPLES; i++) warm.push((await timeOnce(r.url)).ms);
      const p = p95(warm);
      const ok = cold.status < 500 && p <= BUDGET_MS;
      if (!ok) failed++;
      console.log(
        r.key.padEnd(28),
        cold.ms.toFixed(0).padStart(8),
        p.toFixed(0).padStart(8),
        String(cold.status).padStart(6),
        ok ? "yes" : "NO",
      );
    } catch (e) {
      failed++;
      console.log(r.key.padEnd(28), "FAILED", e instanceof Error ? e.message : String(e));
    }
  }

  // Bundle check over a production build, when one exists (NEXT_DIST_DIR picks the folder).
  const apiDir = path.join(
    process.cwd(),
    "apps/web",
    process.env.NEXT_DIST_DIR || ".next",
    "server/app/api",
  );
  if (existsSync(apiDir) && statSync(apiDir).isDirectory()) {
    // The transaction path, the faucet and the balance read (spec 0016 exceptions), plus the
    // money state read from the chain (the session, the admin treasury and reserve view).
    const allow = new Set([
      "tx/build",
      "tx/execute",
      "faucet",
      "account",
      "session",
      "admin/treasury",
    ]);
    const walk = (dir: string, rel = ""): string[] =>
      readdirSync(dir).flatMap((n) => {
        const full = path.join(dir, n);
        const r = rel ? `${rel}/${n}` : n;
        return statSync(full).isDirectory() ? walk(full, r) : n === "route.js" ? [rel] : [];
      });
    for (const rel of walk(apiDir)) {
      const bundles = routeBundlesAnchor(path.join(apiDir, rel));
      if (bundles && !allow.has(rel)) {
        failed++;
        console.log(`bundle: ${rel} contains the Anchor client (not allow listed)`);
      }
    }
    console.log("bundle check: done");
  } else {
    console.log("bundle check: skipped (no production build at apps/web/.next)");
  }

  if (failed > 0) {
    console.log(`verify-reads: ${failed} failure(s)`);
    process.exit(1);
  }
  console.log("verify-reads: all routes within budget");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
