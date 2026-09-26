//! Map layer snapshots (spec 0016 slice 12, the "map tiles" write through): every
//! `every` seconds each dynamic layer whose rows changed is rebuilt from
//! `map_events_latest` into one JSON blob (the same point shape the web's
//! `/api/map/[layer]` route produces, plus the job freshness), gzipped (about a
//! tenth of the size) and written to Redis under `map:{layer}:latest` with its
//! build stamp under `map:{layer}:stamp`. The web route checks the stamp, keeps
//! the parsed blob in memory per process, and filters the bounding box there, so a
//! viewer's map read costs no Postgres query; a missing key falls back to rows.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use std::io::Write;

use flate2::write::GzEncoder;
use flate2::Compression;
use serde_json::{json, Value};

use crate::db::Db;

use super::bus::Bus;

/// The dynamic layers served from rows (quotes has its own source; instability is a paint layer).
pub const LAYERS: &[&str] = &[
    "quakes",
    "conflict",
    "news",
    "flights",
    "ships",
    "fires",
    "volcanoes",
    "storms",
    "aurora",
    "cyclones",
    "disasters",
    "power_prices",
    "launches",
    "outbreaks",
    "sanctions",
    "ground_stops",
    "gps_jam",
    "osint",
    "airquality",
    "satellites",
    "cameras",
];
/// A layer's change stamp: newest observed_at, row count, its job's last run.
type Stamp = (i64, i64, i64);

/// Rows the blob holds at most (matches the route's ROW_CAP).
const ROW_CAP: i64 = 20_000;
/// The blob's safety net TTL (a dead engine's map goes back to rows)...
const TTL_SECS: u64 = 180;
/// ...so a live engine renews an unchanged layer's blob well within it.
const RENEW_EVERY: Duration = Duration::from_secs(TTL_SECS / 3);

/// The change stamp of a layer: its newest row time and row count.
/// Every layer's change stamp in one query: its newest row, its row count and its
/// job's last run. A job run re-upserts rows in place (a revised quake magnitude)
/// and moves the freshness the blob carries, so every run rebuilds the blob.
async fn stamps(db: &Db) -> Result<HashMap<String, Stamp>, tokio_postgres::Error> {
    let layers: Vec<&str> = LAYERS.to_vec();
    let rows = db
        .client()
        .query(
            "SELECT l.layer, coalesce(extract(epoch from max(e.observed_at))::bigint, 0), count(e.event_key)::bigint, \
                    coalesce((SELECT extract(epoch from max(j.last_run_at))::bigint FROM feed_jobs j WHERE j.layer = l.layer), 0) \
             FROM unnest($1::text[]) AS l(layer) \
             LEFT JOIN map_events_latest e ON e.layer = l.layer AND (e.expires_at IS NULL OR e.expires_at > now()) \
             GROUP BY l.layer",
            &[&layers],
        )
        .await?;
    Ok(rows
        .iter()
        .map(|r| (r.get(0), (r.get(1), r.get(2), r.get(3))))
        .collect())
}

/// gzip a blob (the web gunzips with zlib).
pub fn gzip(bytes: &[u8]) -> Vec<u8> {
    let mut enc = GzEncoder::new(Vec::with_capacity(bytes.len() / 6), Compression::fast());
    let _ = enc.write_all(bytes);
    enc.finish().unwrap_or_default()
}

/// The whole current layer as the route's payload shape.
pub async fn build(db: &Db, layer: &str) -> Result<String, tokio_postgres::Error> {
    let row = db
        .client()
        .query_one(
            "SELECT (SELECT coalesce(json_agg(json_build_object('lon', e.longitude::float8, 'lat', e.latitude::float8, 'name', e.name, \
                                                          'observedAt', extract(epoch from e.observed_at)::bigint, 'key', e.event_key, \
                                                          'country', e.country, 'props', e.props) ORDER BY e.observed_at DESC), '[]'::json)::text \
                       FROM (SELECT * FROM map_events_latest WHERE layer = $1 AND (expires_at IS NULL OR expires_at > now()) ORDER BY observed_at DESC LIMIT $2) e), \
                    (SELECT json_build_object('last_success_at', extract(epoch from j.last_success_at)::bigint, 'last_error', j.last_error, 'interval_secs', j.interval_secs)::text \
                       FROM feed_jobs j WHERE j.layer = $1 ORDER BY j.last_success_at DESC NULLS LAST LIMIT 1)",
            &[&layer, &ROW_CAP],
        )
        .await?;
    let points: String = row.get(0);
    let job: Option<String> = row.get(1);
    let points_v: Value = serde_json::from_str(&points).unwrap_or(Value::Array(Vec::new()));
    let job_v: Value = job
        .and_then(|j| serde_json::from_str(&j).ok())
        .unwrap_or(Value::Null);
    Ok(json!({ "layer": layer, "builtAt": chrono::Utc::now().timestamp(), "points": points_v, "job": job_v }).to_string())
}

/// The loop: rebuild a layer's blob when its rows changed since the last build; an
/// unchanged layer only has its keys renewed, so a quiet layer (fires, conflict)
/// never expires into the slow row fallback.
pub async fn run(db: Arc<Db>, bus: Bus, every: Duration) {
    let mut last: HashMap<&'static str, (Stamp, Instant)> = HashMap::new();
    loop {
        let all = match stamps(&db).await {
            Ok(s) => s,
            Err(e) => {
                tracing::warn!(error = %e, "map cache: stamps failed");
                tokio::time::sleep(every).await;
                continue;
            }
        };
        for layer in LAYERS {
            let Some(&now) = all.get(*layer) else {
                continue;
            };
            if let Some((built, renewed)) = last.get(layer) {
                if *built == now {
                    if renewed.elapsed() < RENEW_EVERY {
                        continue;
                    }
                    // Rebuilt below only when Redis lost the keys.
                    if bus
                        .cache_touch(&format!("map:{layer}:latest"), TTL_SECS)
                        .await
                        && bus
                            .cache_touch(&format!("map:{layer}:stamp"), TTL_SECS)
                            .await
                    {
                        last.insert(layer, (now, Instant::now()));
                        continue;
                    }
                }
            }
            let started = std::time::Instant::now();
            match build(&db, layer).await {
                Ok(blob) => {
                    let packed = gzip(blob.as_bytes());
                    let stamp = format!("{}:{}:{}", now.0, now.1, now.2);
                    if bus
                        .cache_put_bytes(&format!("map:{layer}:latest"), &packed, TTL_SECS)
                        .await
                        && bus
                            .cache_put(&format!("map:{layer}:stamp"), &stamp, TTL_SECS)
                            .await
                    {
                        last.insert(layer, (now, Instant::now()));
                        tracing::debug!(
                            layer,
                            bytes = blob.len(),
                            gz = packed.len(),
                            ms = started.elapsed().as_millis() as u64,
                            "map cache: written"
                        );
                    }
                }
                Err(e) => tracing::warn!(layer, error = %e, "map cache: build failed"),
            }
        }
        tokio::time::sleep(every).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gzip_round_trips_and_shrinks_json() {
        let json = r#"{"points":[{"lon":1.0,"lat":2.0,"name":"a"},{"lon":1.0,"lat":2.0,"name":"a"},{"lon":1.0,"lat":2.0,"name":"a"}]}"#.repeat(50);
        let packed = gzip(json.as_bytes());
        assert!(
            packed.len() < json.len() / 4,
            "{} vs {}",
            packed.len(),
            json.len()
        );
        let mut dec = flate2::read::GzDecoder::new(&packed[..]);
        let mut out = String::new();
        std::io::Read::read_to_string(&mut dec, &mut out).unwrap();
        assert_eq!(out, json);
    }
}
