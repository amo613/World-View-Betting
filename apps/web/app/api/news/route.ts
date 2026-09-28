// GET /api/news?country=Ukraine|UA | ?lat=..&lon=..&radiusKm=..: headlines from
// the `news_items` mirror (spec 0005 AC-8, spec 0016 AC-1), shown IN-APP. The
// engine ingests the free RSS wire (and, per country, Google News and webz.io
// from slice 7); this route only reads rows: by the ISO2 the ingest tagged, or by
// proximity to a clicked point (a bounding box in SQL, exact haversine here).
import { NextResponse, type NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { sql } from "drizzle-orm";
import { countriesGeo } from "@/features/map/instability-data";
import { isoOfName } from "@gev/domain/geo";
import { getDb } from "@/lib/db";
import { protect } from "@/features/protection/protect";
import { numberParam } from "@/lib/params";

export const dynamic = "force-dynamic";

const R = 6_371;
function km(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

interface Row {
  id: string | number;
  headline: string;
  source: string | null;
  url: string;
  country: string | null;
  observed_at: string | number | null;
  lat: number | null;
  lon: number | null;
  sentiment_label: string | null;
  summary: string | null;
}

export const GET = protect("public_read", async (req: NextRequest) => {
  const sp = req.nextUrl.searchParams;
  const countryParam = sp.get("country")?.trim() || null;
  // Without lat and lon this is no point query (the News panel reads the latest).
  const lat = numberParam(sp, "lat");
  const lon = numberParam(sp, "lon");
  const radiusKm = Math.min(3_000, Number(sp.get("radiusKm") ?? "600"));
  const limit = Math.min(40, Math.max(1, Number(sp.get("limit") ?? "20")));
  const byPoint = !countryParam && Number.isFinite(lat) && Number.isFinite(lon);
  // Optional provider filter: webz (with sentiment), google_news, or an RSS feed name.
  const source = sp.get("source")?.trim() || null;

  const iso = countryParam ? isoOfName(countryParam, countriesGeo().features) : null;
  if (countryParam && !iso)
    return NextResponse.json({ items: [], error: "unknown country" }, { status: 400 });

  // A bounding box prefilter for the proximity case (1 degree of latitude ≈ 111 km).
  const dLat = byPoint ? radiusKm / 111 : 0;
  const dLon = byPoint ? radiusKm / (111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180))) : 0;

  let rows: Row[];
  try {
    rows = (
      await getDb().execute(sql`
        select id, headline, source, url, country, extract(epoch from published_at)::bigint as observed_at,
               latitude::float8 as lat, longitude::float8 as lon, sentiment_label, left(summary, 300) as summary
        from news_items
        where published_at > now() - interval '48 hours'
          and (${iso}::text is null or country = ${iso})
          and (${source}::text is null or source = ${source})
          and (${!byPoint}::boolean or (latitude between ${lat - dLat} and ${lat + dLat} and longitude between ${lon - dLon} and ${lon + dLon}))
        order by (source = 'webz') desc, published_at desc
        limit ${byPoint ? limit * 4 : limit}`)
    ).rows as unknown as Row[];
  } catch {
    return NextResponse.json({ items: [], error: "database unavailable" }, { status: 503 });
  }

  const items = rows
    .filter(
      (r) =>
        !byPoint || (r.lat !== null && r.lon !== null && km(lat, lon, r.lat, r.lon) <= radiusKm),
    )
    .slice(0, limit)
    .map((r) => ({
      id: String(r.id),
      headline: r.headline,
      source: r.source,
      url: r.url,
      country: r.country,
      observedAt: Number(r.observed_at ?? 0),
      lat: r.lat,
      lon: r.lon,
      sentimentLabel: r.sentiment_label,
      summary: r.summary,
    }));
  return jsonResponse(req, { items });
});
