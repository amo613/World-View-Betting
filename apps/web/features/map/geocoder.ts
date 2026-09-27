// The geocoder proxy's cache and pace (spec 0020 AC-19): answers are cached 24 hours
// in Redis, and the whole platform sends at most 1 request per second upstream (the
// Nominatim usage policy, applied to whichever provider GEOCODER_URL names).
import { createHash } from "node:crypto";
import { withBudget } from "@/features/protection/store";
import type { GeocodeResult } from "./geocode";

export const GEO_CACHE_SECS = 24 * 3600;

/** Trimmed, lower case, spaces collapsed: one cache entry per meaning. */
export const normalizeGeoQuery = (q: string): string => q.trim().toLowerCase().replace(/\s+/g, " ");

export const geoCacheKey = (q: string): string =>
  `geo:${createHash("sha256").update(normalizeGeoQuery(q)).digest("hex").slice(0, 32)}`;

export async function cachedResults(q: string): Promise<GeocodeResult[] | null> {
  const raw = await withBudget((r) => r.get(geoCacheKey(q)));
  return raw ? (JSON.parse(raw) as GeocodeResult[]) : null;
}

export async function cacheResults(q: string, results: GeocodeResult[]): Promise<void> {
  await withBudget((r) => r.set(geoCacheKey(q), JSON.stringify(results), "EX", GEO_CACHE_SECS));
}

export interface PaceDeps {
  /** Take one request in second `sec`; returns how many were taken in it so far. */
  count: (sec: number) => Promise<number>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

/** A slot for one upstream call: this second, else the next one; false when both are taken. */
export async function takeSlot(deps: PaceDeps): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const now = deps.now();
    if ((await deps.count(Math.floor(now / 1000))) <= 1) return true;
    if (attempt === 0) await deps.sleep(1000 - (now % 1000));
  }
  return false;
}

let memorySec = 0;
let memoryCount = 0;

/** The shared counter in Redis, or this process's own when Redis is unusable. */
async function countSecond(sec: number): Promise<number> {
  const key = `rl:global:nominatim:${sec}`;
  const n = await withBudget(async (r) => {
    const [[, v]] = (await r.multi().incr(key).expire(key, 2).exec()) as [[unknown, number]];
    return v;
  });
  if (n !== null) return n;
  if (memorySec !== sec) {
    memorySec = sec;
    memoryCount = 0;
  }
  return ++memoryCount;
}

export const platformPace: PaceDeps = {
  count: countSecond,
  now: Date.now,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};
