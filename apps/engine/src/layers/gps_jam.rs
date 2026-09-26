//! GPS interference (spec 0019 AC-21), from our own flight readings: every 15
//! minutes the aircraft seen in the last 15 minutes are counted per 1 degree cell,
//! with those whose ADS-B navigation accuracy (NACp) is 7 or below, into the hourly
//! `gps_jam_log` (the highest count of the hour stays). A cell with at least 5
//! aircraft and a degraded share of 10 % or more is drawn as the `gps_jam` layer,
//! and a market "does interference reach X % near a place" reads the log.
use std::sync::Arc;

use async_trait::async_trait;
use serde_json::json;

use super::{LayerError, MapEvent};
use crate::db::Db;
use crate::feeds::{FeedAdapter, FeedError, FeedReading};

/// A cell needs this many aircraft for a share to count.
pub const MIN_AIRCRAFT: i32 = 5;
/// The share (bps) from which a cell is drawn.
pub const DRAW_SHARE_BPS: i64 = 1_000;

/// The degraded share of a cell in bps, or None below MIN_AIRCRAFT.
pub fn share_bps(aircraft: i32, degraded: i32) -> Option<i64> {
    (aircraft >= MIN_AIRCRAFT).then(|| (degraded.max(0) as i64 * 10_000) / aircraft as i64)
}

async fn fold(db: &Db) -> Result<u64, tokio_postgres::Error> {
    db.client()
        .execute(
            "INSERT INTO gps_jam_log (cell_lat, cell_lon, hour, aircraft, degraded) \
             SELECT floor(latitude)::int, floor(longitude)::int, date_trunc('hour', now()), \
                    count(*)::int, count(*) FILTER (WHERE (props->>'nac_p')::int <= 7)::int \
             FROM map_events_latest \
             WHERE layer = 'flights' AND props->>'nac_p' IS NOT NULL AND props->>'alt_ft' IS DISTINCT FROM 'ground' \
               AND observed_at > now() - interval '15 minutes' \
             GROUP BY 1, 2 \
             ON CONFLICT (cell_lat, cell_lon, hour) DO UPDATE SET \
               aircraft = GREATEST(gps_jam_log.aircraft, EXCLUDED.aircraft), \
               degraded = GREATEST(gps_jam_log.degraded, EXCLUDED.degraded)",
            &[],
        )
        .await
}

/// The layer rows: this hour's and the last hour's cells at or above the draw share.
pub fn cell_event(lat: i32, lon: i32, hour: i64, aircraft: i32, degraded: i32) -> Option<MapEvent> {
    let share = share_bps(aircraft, degraded)?;
    (share >= DRAW_SHARE_BPS).then(|| MapEvent {
        key: format!("{lat}:{lon}"),
        name: format!("GPS interference: {}% of {aircraft} aircraft", share / 100),
        lat: lat as f64 + 0.5,
        lon: lon as f64 + 0.5,
        observed_at: hour,
        country: None,
        props: json!({
            "share_pct": share as f64 / 100.0,
            "aircraft": aircraft,
            "degraded": degraded,
            "cell": format!("{lat},{lon}"),
            "hour": hour,
            "source": "adsb.lol NACp (our readings)",
        }),
    })
}

/// Fold, then read the cells of the last two hours.
pub async fn fetch_layer(
    _client: reqwest::Client,
    db: Arc<Db>,
) -> Result<Vec<MapEvent>, LayerError> {
    let pg = |e: tokio_postgres::Error| LayerError::Db(e.to_string());
    fold(&db).await.map_err(pg)?;
    let rows = db
        .client()
        .query(
            "SELECT DISTINCT ON (cell_lat, cell_lon) cell_lat, cell_lon, extract(epoch from hour)::int8, aircraft, degraded \
             FROM gps_jam_log WHERE hour >= date_trunc('hour', now()) - interval '1 hour' \
             ORDER BY cell_lat, cell_lon, hour DESC",
            &[],
        )
        .await
        .map_err(pg)?;
    Ok(rows
        .into_iter()
        .filter_map(|r| cell_event(r.get(0), r.get(1), r.get(2), r.get(3), r.get(4)))
        .collect())
}

/// Parse `jam:<cell_lat>,<cell_lon>:<start>..<end>`.
pub fn parse_query(q: &str) -> Option<(i32, i32, i64, i64)> {
    let rest = q.trim().strip_prefix("jam:")?;
    let (cell, window) = rest.split_once(':')?;
    let (a, b) = cell.split_once(',')?;
    let (s, e) = window.split_once("..")?;
    let (lat, lon): (i32, i32) = (a.parse().ok()?, b.parse().ok()?);
    ((-90..90).contains(&lat) && (-180..180).contains(&lon))
        .then(|| Some((lat, lon, s.parse().ok()?, e.parse().ok()?)))
        .flatten()
}

/// `gps_jam`, query `jam:<cell>:<start>..<end>`: the highest hourly degraded share
/// (bps) of the cell in the window, 0 when it never had enough aircraft.
pub struct GpsJam {
    db: Arc<Db>,
}

impl GpsJam {
    pub fn new(db: Arc<Db>) -> Self {
        Self { db }
    }
}

#[async_trait]
impl FeedAdapter for GpsJam {
    fn source_id(&self) -> &str {
        "gps_jam"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let (lat, lon, start, end) =
            parse_query(query).ok_or_else(|| FeedError::Parse(format!("bad query {query}")))?;
        let rows = self
            .db
            .client()
            .query(
                "SELECT aircraft, degraded FROM gps_jam_log WHERE cell_lat = $1 AND cell_lon = $2 \
                 AND hour > to_timestamp($3::float8) - interval '1 hour' AND hour < to_timestamp($4::float8)",
                &[&lat, &lon, &(start as f64), &(end as f64)],
            )
            .await
            .map_err(|e| FeedError::Http(e.to_string()))?;
        let value = rows
            .iter()
            .filter_map(|r| share_bps(r.get(0), r.get(1)))
            .max()
            .unwrap_or(0);
        Ok(FeedReading {
            value,
            observed_at: crate::feeds::observed_at(Some(end)),
        })
    }

    fn as_of(&self, query: &str) -> Option<i64> {
        parse_query(query).map(|(_, _, _, end)| end)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_share_needs_five_aircraft() {
        assert_eq!(share_bps(4, 4), None);
        assert_eq!(share_bps(20, 5), Some(2_500));
        assert_eq!(share_bps(7, 0), Some(0));
    }

    #[test]
    fn draws_cells_from_ten_percent() {
        let e = cell_event(33, 35, 1_790_000_000, 40, 12).unwrap();
        assert_eq!((e.lat, e.lon), (33.5, 35.5));
        assert_eq!(e.key, "33:35");
        assert_eq!(e.props["share_pct"], 30.0);
        assert!(cell_event(33, 35, 0, 40, 3).is_none());
        assert!(cell_event(33, 35, 0, 4, 4).is_none());
    }

    #[test]
    fn reads_the_query() {
        assert_eq!(parse_query("jam:33,35:1..2"), Some((33, 35, 1, 2)));
        assert_eq!(parse_query("jam:-12,-77:1..2"), Some((-12, -77, 1, 2)));
        assert_eq!(parse_query("jam:95,35:1..2"), None);
        assert_eq!(parse_query("jam:33:1..2"), None);
    }
}
