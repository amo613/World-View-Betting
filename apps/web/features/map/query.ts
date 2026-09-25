// SQL builders for the dynamic layer pipeline (spec 0005 AC-3, AC-6) and market
// linking (AC-5). Pure string assembly with positional params, so the query shape
// is unit tested without a database. The route runs these once PostGIS is live
// (the spec 0002 migration adds the geometry columns and GiST indexes; the local
// TimescaleDB image gets PostGIS swapped in for the map feature).
import type { LayerConfig } from "./registry";

export interface BBox {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export interface SqlQuery {
  sql: string;
  params: (number | string)[];
}

/** feed_samples in the bbox and the layer's live time window, newest first.
 * Time is filtered first so the hypertable prunes chunks, then the bbox via the
 * GiST geometry index. */
export function layerSamplesQuery(config: LayerConfig, bbox: BBox, nowSecs: number): SqlQuery {
  const windowSecs = config.liveWindowSecs ?? 24 * 3_600;
  const since = nowSecs - windowSecs;
  return {
    sql: `SELECT lon, lat, value, observed_at
FROM feed_samples
WHERE source_id = $1
  AND observed_at >= to_timestamp($2)
  AND geom && ST_MakeEnvelope($3, $4, $5, $6, 4326)
ORDER BY observed_at DESC
LIMIT $7`,
    params: [config.id, since, bbox.minLon, bbox.minLat, bbox.maxLon, bbox.maxLat, config.pointCap],
  };
}

/** Server side hexbin aggregation for a dense layer at low zoom (AC-3). */
export function layerHexbinQuery(
  config: LayerConfig,
  bbox: BBox,
  nowSecs: number,
  cellDeg: number,
): SqlQuery {
  const windowSecs = config.liveWindowSecs ?? 24 * 3_600;
  const since = nowSecs - windowSecs;
  return {
    sql: `SELECT width_bucket(lon, $3, $5, $8) AS gx,
       width_bucket(lat, $4, $6, $8) AS gy,
       count(*) AS n,
       avg(lon) AS lon, avg(lat) AS lat
FROM feed_samples
WHERE source_id = $1
  AND observed_at >= to_timestamp($2)
  AND geom && ST_MakeEnvelope($3, $4, $5, $6, 4326)
GROUP BY gx, gy
LIMIT $7`,
    params: [
      config.id,
      since,
      bbox.minLon,
      bbox.minLat,
      bbox.maxLon,
      bbox.maxLat,
      config.pointCap,
      Math.max(1, Math.round((bbox.maxLon - bbox.minLon) / cellDeg)),
    ],
  };
}

/** Markets within a radius of an event, plus any with a matching binding (AC-5). */
export function linkedMarketsQuery(
  lon: number,
  lat: number,
  radiusM: number,
  bindingKey: string | null,
): SqlQuery {
  return {
    sql: `SELECT id, latitude, longitude, question
FROM markets
WHERE status = 'open'
  AND (
    ST_DWithin(geom::geography, ST_MakePoint($1, $2)::geography, $3)
    OR ($4 IS NOT NULL AND id IN (SELECT market_id FROM oracle_bindings WHERE binding_key = $4))
  )
ORDER BY ST_Distance(geom::geography, ST_MakePoint($1, $2)::geography)
LIMIT 50`,
    params: [lon, lat, radiusM, bindingKey ?? ""],
  };
}

/** True when the point lies in the bbox; a bbox whose minLon exceeds its maxLon
 * crosses the antimeridian and wraps (spec 0016 slice 12: the Redis snapshot is
 * filtered to the viewport in memory with this). */
export function inBbox(lon: number, lat: number, bbox: BBox): boolean {
  if (lat < bbox.minLat || lat > bbox.maxLat) return false;
  return bbox.minLon > bbox.maxLon
    ? lon >= bbox.minLon || lon <= bbox.maxLon
    : lon >= bbox.minLon && lon <= bbox.maxLon;
}
