// Country instability choropleth (spec 0005 AC-7) from mirror rows (spec 0016
// AC-1): one query reads the engine's `country_instability` scores, the 24 hour
// conflict event counts per country (tagged at ingest) and the index job's
// freshness; the bundled polygons are filled in memory. Never bounding boxes,
// never an upstream fetch.
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { freshnessOf } from "@/features/map/aggregation";
import { countriesGeo, scoreCountries } from "@/features/map/instability-data";
import { getDb } from "@/lib/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

interface Row {
  scores: Record<string, number> | null;
  events: Record<string, number> | null;
  job: {
    last_success_at: string | number | null;
    last_error: string | null;
    interval_secs: number;
  } | null;
}

export const GET = protect("map", async () => {
  let row: Row | undefined;
  try {
    row = (
      (
        await getDb().execute(sql`
          select (select coalesce(json_object_agg(country, score::float8), '{}'::json) from country_instability where score is not null) as scores,
                 (select coalesce(json_object_agg(country, n), '{}'::json)
                    from (select country, count(*)::int as n from map_events_latest
                          where layer = 'conflict' and country is not null and observed_at > now() - interval '24 hours'
                            and event_key not like 'ucdp:%' group by country) c) as events,
                 (select json_build_object('last_success_at', extract(epoch from j.last_success_at)::bigint, 'last_error', j.last_error, 'interval_secs', j.interval_secs)
                    from feed_jobs j where j.job = 'instability') as job`)
      ).rows as unknown as Row[]
    )[0];
  } catch {
    return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  }
  const geojson = scoreCountries(countriesGeo(), row?.scores ?? {}, row?.events ?? {});
  const job = row?.job
    ? {
        lastSuccessAt: row.job.last_success_at === null ? null : Number(row.job.last_success_at),
        lastError: row.job.last_error,
        intervalSecs: row.job.interval_secs,
      }
    : null;
  return NextResponse.json({
    layer: "instability",
    archetype: "choropleth",
    attribution: "GEV instability index (GDELT, USGS, news; engine CII)",
    freshness: freshnessOf(job, Math.floor(Date.now() / 1_000)),
    geojson,
  });
});
