// Dynamic layer data by bbox, zoom and the live time window (spec 0005 AC-3,
// AC-6; spec 0016 AC-1, AC-7). Every dynamic layer is read from
// `map_events_latest` in one query: the rows inside the bbox and the layer's
// current window, plus the layer's `feed_jobs` row for the stale badge. Dense
// layers aggregate server side into bins (AC-3); the rest are capped. The engine
// is the only writer; this route never touches an upstream source.
import { NextResponse, type NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { sql } from "drizzle-orm";
import {
  cellSizeDegForZoom,
  freshnessOf,
  hexbinAggregate,
  metaOf,
  shouldAggregate,
  capPoints,
  type MapLayerPoint,
  type LayerFreshness,
} from "@/features/map/aggregation";
import { inBbox, type BBox } from "@/features/map/query";
import { EVENT_LAYERS } from "@/features/map/timeline";
import { layerById, type LayerId } from "@/features/map/registry";
import { getDb } from "@/lib/db";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { cacheGet, cacheGetBuffer } from "@/lib/redis";
import { listPrices } from "@/lib/prices";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const ROW_CAP = 20_000;

function parseBbox(raw: string | null): BBox | null {
  if (!raw) return null;
  const parts = raw.split(",").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [minLon, minLat, maxLon, maxLat] = parts;
  if (minLon === undefined || minLat === undefined || maxLon === undefined || maxLat === undefined)
    return null;
  return { minLon, minLat, maxLon, maxLat };
}

interface RowPoint {
  lon: number;
  lat: number;
  name: string;
  observedAt: string | number;
  key: string;
  country: string | null;
  props: Record<string, unknown>;
}
interface JobRow {
  last_success_at: string | number | null;
  last_error: string | null;
  interval_secs: number;
}
interface Row {
  points: RowPoint[];
  job: JobRow | null;
}

interface Blob {
  points: RowPoint[];
  job: JobRow | null;
}

// The parsed snapshot per layer, kept per process and refreshed only when the
// engine's build stamp changes (one small GET per request, the blob only on change).
const memory = new Map<string, { stamp: string; blob: Blob }>();
// At most one refresh per layer in flight; requests meanwhile answer from the
// previous snapshot (stale while revalidate), so a 7 MB ships or 9 MB news blob
// never holds a request up. The gunzip runs on the thread pool.
const refreshing = new Map<string, Promise<void>>();
const gunzipAsync = promisify(gunzip);

function refresh(layer: LayerId, stamp: string): Promise<void> {
  let running = refreshing.get(layer);
  if (!running) {
    running = (async () => {
      const packed = await cacheGetBuffer(`map:${layer}:latest`);
      if (!packed) return;
      const blob = JSON.parse((await gunzipAsync(packed)).toString("utf8")) as Blob;
      memory.set(layer, { stamp, blob });
    })()
      .catch((e: unknown) =>
        console.warn(`[map] ${layer} snapshot unreadable:`, e instanceof Error ? e.message : e),
      )
      .finally(() => refreshing.delete(layer));
    refreshing.set(layer, running);
  }
  return running;
}

/** Fields the map list leaves out because only an opened card needs them: a news
 * pin's link (long opaque Google News tokens, most of the payload, loaded by the
 * card from /api/news/[id]) and its headline (the pin's name already). */
const DETAIL_ONLY: Partial<Record<LayerId, readonly string[]>> = { news: ["url", "headline"] };

function listMeta(
  layer: LayerId,
  key: string,
  country: string | null,
  props: Record<string, unknown>,
) {
  const drop = DETAIL_ONLY[layer];
  if (!drop) return metaOf(key, country, props);
  const kept = Object.fromEntries(Object.entries(props).filter(([k]) => !drop.includes(k)));
  return metaOf(key, country, kept);
}

/** The engine's whole layer snapshot (`map:{layer}:latest` gzipped JSON plus
 * `map:{layer}:stamp`, spec 0016 slice 12), filtered to the viewport in memory;
 * null when the snapshot is cold or Redis is unset. */
async function snapshotFor(
  layer: LayerId,
  bbox: BBox,
  wholeWorld: boolean,
): Promise<{ points: MapLayerPoint[]; freshness?: LayerFreshness } | null> {
  const stamp = await cacheGet(`map:${layer}:stamp`);
  if (!stamp) return null;
  if (memory.get(layer)?.stamp !== stamp) {
    const running = refresh(layer, stamp);
    // Only a process that has no snapshot of this layer yet waits for the first one.
    if (!memory.has(layer)) await running;
  }
  const blob = memory.get(layer)?.blob;
  if (!blob) return null;
  const rows = wholeWorld ? blob.points : blob.points.filter((p) => inBbox(p.lon, p.lat, bbox));
  const points: MapLayerPoint[] = rows.slice(0, ROW_CAP).map((p) => ({
    longitude: p.lon,
    latitude: p.lat,
    name: p.name,
    observedAt: Number(p.observedAt),
    meta: listMeta(layer, p.key, p.country, p.props),
  }));
  const job = blob.job
    ? {
        lastSuccessAt: blob.job.last_success_at === null ? null : Number(blob.job.last_success_at),
        lastError: blob.job.last_error,
        intervalSecs: blob.job.interval_secs,
      }
    : null;
  return { points, freshness: freshnessOf(job, Math.floor(Date.now() / 1_000)) };
}

async function rowsFor(
  layer: LayerId,
  bbox: BBox,
  wholeWorld: boolean,
  /** An event layer's history (spec 0019 AC-27, AC-31): every row observed in the
   * last `since` seconds, whether or not its live window has passed. */
  since: number | null = null,
): Promise<{ points: MapLayerPoint[]; freshness?: LayerFreshness }> {
  const wraps = bbox.minLon > bbox.maxLon; // antimeridian crossing
  const row = (
    (
      await getDb().execute(sql`
        select (select coalesce(json_agg(json_build_object('lon', e.longitude::float8, 'lat', e.latitude::float8, 'name', e.name,
                                                            'observedAt', extract(epoch from e.observed_at)::bigint, 'key', e.event_key,
                                                            'country', e.country, 'props', e.props) order by e.observed_at desc), '[]'::json)
                  from (select * from map_events_latest
                        where layer = ${layer}
                          and (case when ${since}::int is null then (expires_at is null or expires_at > now())
                                    else observed_at > now() - make_interval(secs => ${since}::int) end)
                          and (${wholeWorld}::boolean or (latitude between ${bbox.minLat} and ${bbox.maxLat}
                               and (case when ${wraps} then (longitude >= ${bbox.minLon} or longitude <= ${bbox.maxLon})
                                         else longitude between ${bbox.minLon} and ${bbox.maxLon} end)))
                        order by observed_at desc limit ${ROW_CAP}) e) as points,
               (select json_build_object('last_success_at', extract(epoch from j.last_success_at)::bigint, 'last_error', j.last_error, 'interval_secs', j.interval_secs)
                  from feed_jobs j where j.layer = ${layer} order by j.last_success_at desc nulls last limit 1) as job`)
    ).rows as unknown as Row[]
  )[0];
  const points: MapLayerPoint[] = (row?.points ?? []).map((p) => ({
    longitude: p.lon,
    latitude: p.lat,
    name: p.name,
    observedAt: Number(p.observedAt),
    meta: listMeta(layer, p.key, p.country, p.props),
  }));
  const job = row?.job
    ? {
        lastSuccessAt: row.job.last_success_at === null ? null : Number(row.job.last_success_at),
        lastError: row.job.last_error,
        intervalSecs: row.job.interval_secs,
      }
    : null;
  return { points, freshness: freshnessOf(job, Math.floor(Date.now() / 1_000)) };
}

/** The quotes layer (spec 0016 market sources): one pin per active instrument at
 * its exchange with its latest stored quote (lib/prices.ts, shared with the prices section). */
async function quotePoints(): Promise<{ points: MapLayerPoint[]; freshness?: LayerFreshness }> {
  const { rows, job } = await listPrices();
  const nowSecs = Math.floor(Date.now() / 1_000);
  const points: MapLayerPoint[] = rows.map((r) => ({
    longitude: r.lon,
    latitude: r.lat,
    name: `${r.symbol.toUpperCase()}${r.price !== null ? ` ${r.price.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : ""}`,
    observedAt: r.observedAt ?? nowSecs,
    meta: {
      _key: r.instrumentId,
      _country: null,
      instrument_id: r.instrumentId,
      symbol: r.symbol,
      name: r.name,
      kind: r.kind,
      exchange: r.exchange,
      price: r.price,
      prev_close: r.prevClose,
      change_pct: r.changePct,
      sources_agreeing: r.sourcesAgreeing,
      source: r.source,
      observed_at: r.observedAt,
    },
  }));
  return { points, freshness: freshnessOf(job, nowSecs) };
}

export const GET = protect(
  "map",
  async (req: NextRequest, { params }: { params: Promise<{ layer: string }> }) => {
    const { layer } = await params;
    const config = layerById(layer as LayerId);
    if (!config || config.source.kind !== "dynamic" || config.archetype === "choropleth") {
      return NextResponse.json({ error: "unknown dynamic layer" }, { status: 404 });
    }
    const sp = req.nextUrl.searchParams;
    const bbox = parseBbox(sp.get("bbox"));
    if (!bbox)
      return NextResponse.json(
        { error: "bbox required: minLon,minLat,maxLon,maxLat" },
        { status: 400 },
      );
    const zoom = Number(sp.get("zoom") ?? "1");
    const sinceRaw = Number(sp.get("since"));
    const since =
      EVENT_LAYERS.has(config.id) && Number.isInteger(sinceRaw) && sinceRaw >= 60
        ? Math.min(sinceRaw, 7 * 86_400)
        : null;
    const base = {
      layer: config.id,
      archetype: config.archetype,
      attribution: config.source.attribution ?? null,
    };

    let visible: MapLayerPoint[];
    let freshness: LayerFreshness | undefined;
    try {
      // Satellites are propagated in the browser from their element sets, so the
      // stored position is not a viewport filter: the whole set is returned. Quotes
      // are instrument pins with their latest stored quote, not ingest rows.
      // Quotes are instrument pins with their latest stored quote, not ingest rows;
      // every other layer reads the engine's Redis snapshot first, then the rows.
      const whole = config.id === "satellites";
      ({ points: visible, freshness } =
        config.id === "quotes"
          ? await quotePoints()
          : since !== null
            ? await rowsFor(config.id, bbox, whole, since)
            : ((await snapshotFor(config.id, bbox, whole)) ??
              (await rowsFor(config.id, bbox, whole))));
    } catch {
      return NextResponse.json(
        { ...base, aggregated: false, points: [], error: "database unavailable" },
        { status: 503 },
      );
    }

    // History is shown point by point: a bin has no time to filter by.
    if (since === null && shouldAggregate(config, zoom, visible.length)) {
      const bins = hexbinAggregate(visible, bbox, cellSizeDegForZoom(zoom)).slice(
        0,
        config.pointCap,
      );
      return jsonResponse(req, { ...base, freshness, aggregated: true, bins });
    }
    return jsonResponse(req, {
      ...base,
      freshness,
      aggregated: false,
      points: capPoints(config, visible),
    });
  },
);
