// Proxied, cached place search (spec 0005 AC-11, spec 0020 AC-19). It sets a User
// Agent, caches results 24 hours in Redis, sends at most 1 request per second to the
// provider for the whole platform (503 `geocoder_busy` otherwise), and returns a small
// normalized list. The client debounces. Configure GEOCODER_URL (Photon or Nominatim).
import { NextResponse, type NextRequest } from "next/server";
import { isQueryTooShort, normalizePhoton } from "@/features/map/geocode";
import { cacheResults, cachedResults, platformPace, takeSlot } from "@/features/map/geocoder";
import { protect } from "@/features/protection/protect";

const GEOCODER_URL = process.env.GEOCODER_URL ?? "https://photon.komoot.io/api";

export const GET = protect("proxy_geocode", async (req: NextRequest) => {
  const q = req.nextUrl.searchParams.get("q")?.trim() ?? "";
  if (isQueryTooShort(q)) return NextResponse.json({ results: [] });

  const hit = await cachedResults(q);
  if (hit) return NextResponse.json({ results: hit });

  if (!(await takeSlot(platformPace)))
    return NextResponse.json({ results: [], error: "geocoder_busy" }, { status: 503 });

  try {
    const res = await fetch(`${GEOCODER_URL}?q=${encodeURIComponent(q)}&limit=5`, {
      headers: { "User-Agent": "gods-eye-view/0.1 (+https://github.com)" },
    });
    if (!res.ok) return NextResponse.json({ results: [] }, { status: 502 });
    const results = normalizePhoton(await res.json());
    await cacheResults(q, results);
    return NextResponse.json({ results });
  } catch {
    return NextResponse.json({ results: [] }, { status: 502 });
  }
});
