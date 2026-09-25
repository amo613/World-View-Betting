// Pure viewport and aggregation rules (spec 0005 AC-3). A dense layer aggregates
// server side below a zoom or over a count; other layers cap client side. Kept
// free of deck.gl so the budget rules are unit tested.
import type { Archetype, LayerConfig, LayerId } from "./registry";
import type { BBox } from "./query";

/** Whether the layer renders at this zoom (its registry zoom range). */
export function isVisibleAtZoom(config: LayerConfig, zoom: number): boolean {
  return zoom >= config.zoom[0] && zoom <= config.zoom[1];
}

/** Whether a dense layer should be aggregated server side at this zoom/count. */
export function shouldAggregate(config: LayerConfig, zoom: number, visibleCount: number): boolean {
  if (config.archetype !== "dense") return false;
  const agg = config.aggregation;
  if (!agg) return false;
  if (agg.switchZoomBelow !== undefined && zoom < agg.switchZoomBelow) return true;
  if (agg.switchCountOver !== undefined && visibleCount > agg.switchCountOver) return true;
  return false;
}

/** Cap a point set to the layer's budget when it is drawn as individual points. */
export function capPoints<T>(config: LayerConfig, points: readonly T[]): T[] {
  return points.length > config.pointCap ? points.slice(0, config.pointCap) : [...points];
}

// --- The /api/map/[layer] response contract (spec 0005 AC-3, AC-6) ---------
// Shared by the route (server) and useLiveLayerData (client) so the payload
// shape is one source of truth. A discriminated union on `aggregated`: bins at
// low zoom/high density, individual points once zoomed in or under the count.

export interface MapLayerPoint {
  longitude: number;
  latitude: number;
  name: string;
  /** Unix seconds; within the layer's live time window (AC-6). */
  observedAt: number;
  /** Optional oracle binding key so a click can match a market by binding (AC-5). */
  bindingKey?: string;
  /** Real per-event metadata for the detail panel (magnitude, source, url, ...).
   * Kept as a flat scalar map so the payload stays JSON and the panel renders it
   * generically (spec 0005 AC-4: "the event, its magnitude/count/source/time"). */
  meta?: Record<string, string | number | null>;
}

export interface MapLayerBin {
  longitude: number;
  latitude: number;
  count: number;
}

/** The layer's ingest job freshness (spec 0016 AC-7), from its `feed_jobs` row:
 * staleness is data, never a request timing. Absent for layers not yet ingested. */
export interface LayerFreshness {
  /** Unix seconds of the last run that wrote rows; null when none yet. */
  lastSuccessAt: number | null;
  lastError: string | null;
  intervalSecs: number;
  /** True when the job failed or its last success is older than two intervals. */
  stale: boolean;
}

interface MapLayerResponseBase {
  layer: LayerId;
  archetype: Archetype;
  attribution: string | null;
  freshness?: LayerFreshness;
}

/** A row's card fields as the flat scalar meta the panel and cards read (the props
 * keys are the ingest contract, spec 0016 click model child); a nested value (a
 * satellite's element set) travels as JSON text. */
export function metaOf(
  key: string,
  country: string | null,
  props: Record<string, unknown>,
): Record<string, string | number | null> {
  const meta: Record<string, string | number | null> = { _key: key, _country: country };
  for (const [k, v] of Object.entries(props)) {
    if (v === null || typeof v === "string" || typeof v === "number") meta[k] = v;
    else if (typeof v === "boolean") meta[k] = v ? 1 : 0;
    else if (typeof v === "object") meta[k] = JSON.stringify(v);
  }
  return meta;
}

/** Stale when the last success is older than two intervals (plus a minute of
 * grace), or when the job is erroring and its data is already older than one
 * interval; a transient upstream error with fresh rows is not stale. */
export function freshnessOf(
  job: { lastSuccessAt: number | null; lastError: string | null; intervalSecs: number } | null,
  nowSecs: number,
): LayerFreshness | undefined {
  if (!job) return undefined;
  const age = job.lastSuccessAt === null ? Number.POSITIVE_INFINITY : nowSecs - job.lastSuccessAt;
  const stale =
    age > 2 * job.intervalSecs + 60 || (job.lastError !== null && age > job.intervalSecs);
  return { ...job, stale };
}

export type MapLayerResponse =
  | (MapLayerResponseBase & { aggregated: true; bins: MapLayerBin[] })
  | (MapLayerResponseBase & { aggregated: false; points: MapLayerPoint[] });

/** Keep only points inside the viewport bbox (AC-3: "only the current bounding
 * box"). Defensive: the mock/real source is expected to already respect it. */
export function pointsInBbox<T>(
  points: readonly T[],
  bbox: BBox,
  lonOf: (p: T) => number,
  latOf: (p: T) => number,
): T[] {
  return points.filter((p) => {
    const lon = lonOf(p);
    const lat = latOf(p);
    return lon >= bbox.minLon && lon <= bbox.maxLon && lat >= bbox.minLat && lat <= bbox.maxLat;
  });
}

/** Grid cell size in degrees for the server hexbin at a given zoom: coarser
 * bins when zoomed out, finer as you zoom in (still below the aggregation
 * switch). Mirrors query.ts's `width_bucket` grid so the mock and real SQL
 * paths aggregate the same way. */
export function cellSizeDegForZoom(zoom: number): number {
  const raw = 45 / Math.pow(2, Math.max(0, zoom));
  return Math.min(45, Math.max(0.25, raw));
}

/** Server side hexbin aggregation (AC-3): group points into a lon/lat grid of
 * `cellDeg` degrees, output each bin's count and centroid. Pure port of
 * query.ts's `layerHexbinQuery` SQL (`width_bucket` + `count(*)` + `avg`) for
 * the in memory mock feed. */
export function hexbinAggregate(
  points: readonly MapLayerPoint[],
  bbox: BBox,
  cellDeg: number,
): MapLayerBin[] {
  const cell = cellDeg > 0 ? cellDeg : 1;
  const buckets = new Map<string, { lonSum: number; latSum: number; count: number }>();
  for (const p of points) {
    const gx = Math.floor((p.longitude - bbox.minLon) / cell);
    const gy = Math.floor((p.latitude - bbox.minLat) / cell);
    const key = `${gx}:${gy}`;
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.lonSum += p.longitude;
      bucket.latSum += p.latitude;
      bucket.count += 1;
    } else {
      buckets.set(key, { lonSum: p.longitude, latSum: p.latitude, count: 1 });
    }
  }
  return Array.from(buckets.values()).map((b) => ({
    longitude: b.lonSum / b.count,
    latitude: b.latSum / b.count,
    count: b.count,
  }));
}
