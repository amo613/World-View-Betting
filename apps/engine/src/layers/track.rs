//! Recent positions of the moving layers (flights, ships) for the map card's track
//! line, kept in Redis only: `track:{layer}:{key}` is a list of `t,lon,lat` points,
//! newest last, capped and expiring with the trail. Postgres keeps no position
//! history (a day of ship reports filled the 5 GB volume on 2026-09-25).
use std::sync::OnceLock;

use redis::aio::ConnectionManager;

use super::MapEvent;

/// The layers whose features move and draw a track.
pub const TRACKED: &[&str] = &["flights", "ships"];
/// How far back a track reaches; the web route serves at most this.
pub const TRAIL_SECS: i64 = 30 * 60;
/// Points kept per feature: one per ships flush (30 s) over the whole trail.
const MAX_POINTS: isize = 60;

static REDIS: OnceLock<ConnectionManager> = OnceLock::new();

/// Give the track store its Redis connection (once, at startup); without it
/// `record` is a no op and the card simply draws no track.
pub fn init(conn: ConnectionManager) {
    let _ = REDIS.set(conn);
}

pub fn key(layer: &str, event_key: &str) -> String {
    format!("track:{layer}:{event_key}")
}

pub fn point(e: &MapEvent) -> String {
    format!("{},{:.5},{:.5}", e.observed_at, e.lon, e.lat)
}

/// Append each feature's position to its track (one pipelined round trip).
pub async fn record(layer: &str, events: &[&MapEvent]) {
    if !TRACKED.contains(&layer) || events.is_empty() {
        return;
    }
    let Some(conn) = REDIS.get() else {
        return;
    };
    let mut pipe = redis::pipe();
    for e in events {
        let k = key(layer, &e.key);
        pipe.rpush(&k, point(e))
            .ignore()
            .ltrim(&k, -MAX_POINTS, -1)
            .ignore()
            .expire(&k, TRAIL_SECS)
            .ignore();
    }
    if let Err(e) = pipe.query_async::<()>(&mut conn.clone()).await {
        tracing::debug!(layer, error = %e, "track: redis write failed");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_point_is_time_then_rounded_lon_lat_under_the_layer_key() {
        let e = MapEvent {
            key: "636012345".into(),
            name: "EVER GIVEN".into(),
            lat: 31.4000049,
            lon: -121.9,
            observed_at: 1_790_000_000,
            country: None,
            props: serde_json::Value::Null,
        };
        assert_eq!(point(&e), "1790000000,-121.90000,31.40000");
        assert_eq!(key("ships", &e.key), "track:ships:636012345");
    }

    #[tokio::test]
    async fn without_redis_or_for_a_still_layer_recording_does_nothing() {
        let e = MapEvent {
            key: "k".into(),
            name: String::new(),
            lat: 0.0,
            lon: 0.0,
            observed_at: 0,
            country: None,
            props: serde_json::Value::Null,
        };
        record("quakes", &[&e]).await;
        record("ships", &[&e]).await;
        assert!(REDIS.get().is_none());
    }
}
