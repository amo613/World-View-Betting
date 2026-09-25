// Proxied, cached place search (spec 0005 AC-11). It sets a User Agent, caches
// results in memory, and returns a small normalized list. The client debounces;
// there is no per keystroke autocomplete against the public instance. Configure
// GEOCODER_URL (Photon or Nominatim, both free and keyless).
import { NextResponse, type NextRequest } from "next/server";
import { isQueryTooShort, normalizePhoton, type GeocodeResult } from "@/features/map/geocode";

const GEOCODER_URL = process.env.GEOCODER_URL ?? "https://photon.komoot.io/api";
const TTL_MS = 60 * 60 * 1_000;
const cache = new Map<string, { at: number; results: GeocodeResult[] }>();

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q")?.trim() ?? "";
  if (isQueryTooShort(q)) return NextResponse.json({ results: [] });

  const key = q.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return NextResponse.json({ results: hit.results });

  try {
    const res = await fetch(`${GEOCODER_URL}?q=${encodeURIComponent(q)}&limit=5`, {
      headers: { "User-Agent": "gods-eye-view/0.1 (+https://github.com)" },
    });
    if (!res.ok) return NextResponse.json({ results: [] }, { status: 502 });
    const results = normalizePhoton(await res.json());
    cache.set(key, { at: Date.now(), results });
    return NextResponse.json({ results });
  } catch {
    return NextResponse.json({ results: [] }, { status: 502 });
  }
}
