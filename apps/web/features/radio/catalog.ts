// The station catalog: a small fetch-and-cache in front of the free, keyless
// Radio Browser API (spec 0014 AC-5). The real deployment runs this in the
// single spec 0012 engine worker with a Redis GEO set the gateway replicas
// read; apps/web has neither yet, so this is a process-local, TTL-cached
// stand in — same shape as `app/api/geocode/route.ts`'s in-memory cache — that
// attempts one real, host-guarded fetch and degrades to sample stations on any
// failure (AC-11: a total catalog failure degrades quietly, never breaks the
// map). Never re-hosts audio; only station metadata is cached (AC-10).
import { isAllowedCatalogHost } from "./guard";
import type { Station } from "./types";

const RADIO_USER_AGENT = process.env.RADIO_USER_AGENT ?? "GodsEyeView/0.1 (+https://github.com/)";
const BASE_URL = process.env.RADIO_BROWSER_BASE_URL ?? "https://de1.api.radio-browser.info";
const CACHE_TTL_MS = 10 * 60_000; // RADIO_CACHE_TTL_SECS placeholder
const FETCH_TIMEOUT_MS = 5_000;

interface RawStation {
  stationuuid: string;
  name: string;
  url_resolved?: string;
  url?: string;
  favicon?: string;
  countrycode?: string;
  country?: string;
  geo_lat: number | null;
  geo_long: number | null;
  codec?: string;
  bitrate?: number;
}

function normalize(raw: RawStation): Station | null {
  const url = raw.url_resolved || raw.url || "";
  const { geo_lat: lat, geo_long: lon } = raw;
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  return {
    uuid: raw.stationuuid,
    name: raw.name,
    country: raw.country || raw.countrycode || "",
    url,
    favicon: raw.favicon || null,
    lat,
    lon,
    hasGeo: true,
    https: url.toLowerCase().startsWith("https://"),
    codec: raw.codec,
    bitrate: raw.bitrate,
  };
}

async function fetchLive(): Promise<Station[] | null> {
  const endpoint = `${BASE_URL}/json/stations/search?has_geo_info=true&limit=500`;
  if (!isAllowedCatalogHost(endpoint)) {
    console.error(`radio catalog: refusing disallowed host for "${endpoint}"`);
    return null;
  }
  try {
    const res = await fetch(endpoint, {
      headers: { "User-Agent": RADIO_USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as RawStation[];
    return raw
      .map(normalize)
      .filter((s): s is Station => s !== null && s.https && s.url.length > 0);
  } catch (err) {
    console.error("radio catalog: live fetch failed", err);
    return null;
  }
}

let cache: { at: number; stations: Station[] } | null = null;

export async function getCatalog(): Promise<{ stations: Station[]; source: "live" | "sample" }> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) return { stations: cache.stations, source: "live" };

  const live = await fetchLive();
  if (live && live.length > 0) {
    cache = { at: now, stations: live };
    return { stations: live, source: "live" };
  }
  // Radio Browser (keyless) is the real source; if it is briefly unreachable we
  // return an empty catalog, never a fabricated sample.
  return { stations: [], source: "sample" };
}

/** Resolves and "counts" a play the way `/json/url/{uuid}` does (AC-6): fresh
 * catalogs already carry the last resolved url, so this looks the station up
 * and re-validates it is still https (AC-7) rather than trusting a stale url
 * forever. A dedicated resolve call against Radio Browser is the next
 * thickening pass once the engine proxy is wired. */
export async function resolvePlay(stationuuid: string): Promise<Station | null> {
  const { stations } = await getCatalog();
  const station = stations.find((s) => s.uuid === stationuuid) ?? null;
  if (!station || !station.https || station.url.length === 0) return null;
  return station;
}
