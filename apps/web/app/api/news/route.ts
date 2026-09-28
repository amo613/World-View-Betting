// GET /api/news?country=Ukraine|UA | ?lat=..&lon=..&radiusKm=..: headlines from
// the `news_items` mirror (spec 0005 AC-8, spec 0016 AC-1), shown IN-APP. The
// engine ingests the free RSS wire (and, per country, Google News and webz.io
// from slice 7); this route only reads rows: by the ISO2 the ingest tagged, or by
// proximity to a clicked point (a bounding box in SQL, exact haversine here). The
// world feed (no country, point or provider) pages on with `before` from `next`.
import { NextResponse, type NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { sql } from "drizzle-orm";
import { countriesGeo } from "@/features/map/instability-data";
import { isoOfName } from "@gev/domain/geo";
import { getDb } from "@/lib/db";
import { protect } from "@/features/protection/protect";
import { numberParam, parseCursor } from "@/lib/params";

export const dynamic = "force-dynamic";

const R = 6_371;
/** Headlines per feed in the world feed. */
const WORLD_PER_SOURCE = 3;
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
  cursor: string;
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
  // The world feed (the News panel): no country, point or provider. It mixes the feeds,
  // a few newest per feed, so neither webz (first in a country brief) nor the 20,000
  // Google News rows a day fill it alone.
  const world = !countryParam && !byPoint && !source;

  const iso = countryParam ? isoOfName(countryParam, countriesGeo().features) : null;
  if (countryParam && !iso)
    return NextResponse.json({ items: [], error: "unknown country" }, { status: 400 });
  const beforeParam = sp.get("before");
  const before = beforeParam ? parseCursor(beforeParam) : null;
  if (beforeParam && (!before || !world))
    return NextResponse.json(
      { items: [], error: "before is <published epoch>:<id>, for the world feed" },
      { status: 400 },
    );

  // A bounding box prefilter for the proximity case (1 degree of latitude ≈ 111 km).
  const dLat = byPoint ? radiusKm / 111 : 0;
  const dLon = byPoint ? radiusKm / (111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180))) : 0;

  let rows: Row[];
  try {
    rows = (
      await getDb().execute(sql`
        select id, headline, source, url, country, observed_at, lat, lon, sentiment_label, summary, cursor
        from (
          select id, headline, source, url, country, published_at, extract(epoch from published_at)::bigint as observed_at,
                 extract(epoch from published_at)::text as cursor,
                 latitude::float8 as lat, longitude::float8 as lon, sentiment_label, left(summary, 300) as summary,
                 row_number() over (partition by source order by published_at desc) as per_source
          from news_items
          where published_at > now() - interval '48 hours'
            and (${iso}::text is null or country = ${iso})
            and (${source}::text is null or source = ${source})
            and (${!byPoint}::boolean or (latitude between ${lat - dLat} and ${lat + dLat} and longitude between ${lon - dLon} and ${lon + dLon}))
            and (${before?.at ?? null}::numeric is null
                 or (published_at, id) < ('epoch'::timestamptz + ${before?.at ?? null}::numeric * interval '1 second', ${before?.id ?? null}::bigint))
        ) n
        where not ${world}::boolean or per_source <= ${WORLD_PER_SOURCE}
        order by (not ${world}::boolean and source = 'webz') desc, published_at desc, id desc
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
  // The world feed is ordered by (published_at, id) alone, so it can page on.
  const last = rows[rows.length - 1];
  const next = world && rows.length === limit && last ? `${last.cursor}:${String(last.id)}` : null;
  return jsonResponse(req, { items, next });
});
