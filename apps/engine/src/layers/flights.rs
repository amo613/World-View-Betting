//! Flights (spec 0016 ingest schedule): adsb.lol, keyless. Two jobs feed the one
//! `flights` layer: every tracked military aircraft worldwide (`/v2/mil`, every 60
//! seconds) and civil traffic around 40 hub airports (`/v2/point`, one call every
//! 8 seconds round robin, so each hub refreshes every 320 seconds). adsb.lol rate
//! limits one client hard (420/429), so every call (these two jobs and the flights
//! oracle) goes through one gate that spaces them and pauses all after a throttle. Event key = ICAO24 hex; window 5
//! minutes; history 6 hours (tracks).
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::store;
use super::{get_text, LayerError, LayerSpec, MapEvent, FLIGHTS_CIVIL, FLIGHTS_MIL};
use crate::db::Db;

const BASE: &str = "https://api.adsb.lol/v2";
const POINT_RADIUS_NM: u32 = 250; // the /v2/point hard cap

/// The 40 hub anchors (lat, lon): the busiest airports on every continent, so
/// civil traffic shows across the map, not only where someone zoomed in.
pub const HUBS: &[(&str, f64, f64)] = &[
    ("LHR", 51.47, -0.46),
    ("CDG", 49.01, 2.55),
    ("FRA", 50.04, 8.57),
    ("AMS", 52.31, 4.76),
    ("MAD", 40.47, -3.57),
    ("FCO", 41.80, 12.24),
    ("IST", 41.26, 28.74),
    ("DXB", 25.25, 55.36),
    ("DOH", 25.27, 51.61),
    ("JFK", 40.64, -73.78),
    ("ORD", 41.97, -87.91),
    ("ATL", 33.64, -84.43),
    ("DFW", 32.90, -97.04),
    ("LAX", 33.94, -118.41),
    ("SFO", 37.62, -122.38),
    ("DEN", 39.86, -104.67),
    ("MIA", 25.80, -80.29),
    ("YYZ", 43.68, -79.63),
    ("MEX", 19.44, -99.07),
    ("GRU", -23.43, -46.47),
    ("EZE", -34.82, -58.54),
    ("BOG", 4.70, -74.15),
    ("JNB", -26.14, 28.25),
    ("CAI", 30.12, 31.41),
    ("LOS", 6.58, 3.32),
    ("NBO", -1.32, 36.93),
    ("ADD", 8.98, 38.80),
    ("DEL", 28.56, 77.10),
    ("BOM", 19.09, 72.87),
    ("SIN", 1.36, 103.99),
    ("HKG", 22.31, 113.91),
    ("PEK", 40.08, 116.58),
    ("PVG", 31.14, 121.81),
    ("NRT", 35.77, 140.39),
    ("ICN", 37.46, 126.44),
    ("BKK", 13.69, 100.75),
    ("KUL", 2.75, 101.71),
    ("SYD", -33.95, 151.18),
    ("MEL", -37.67, 144.84),
    ("AKL", -37.01, 174.79),
];

/// Aircraft from an adsb.lol `ac` array; `observed_at` is the response time.
pub fn parse_aircraft(body: &str, observed_at: i64) -> Result<Vec<MapEvent>, LayerError> {
    let v: Value = serde_json::from_str(body).map_err(|e| LayerError::Parse(e.to_string()))?;
    let ac = v
        .get("ac")
        .and_then(|a| a.as_array())
        .ok_or_else(|| LayerError::Parse("no ac array".into()))?;
    let now_ms = v
        .get("now")
        .and_then(|n| n.as_i64())
        .map(|ms| ms / 1000)
        .unwrap_or(observed_at);
    let mut out = Vec::with_capacity(ac.len());
    for a in ac {
        let (Some(lat), Some(lon)) = (
            a.get("lat").and_then(|x| x.as_f64()),
            a.get("lon").and_then(|x| x.as_f64()),
        ) else {
            continue;
        };
        let Some(hex) = a
            .get("hex")
            .and_then(|h| h.as_str())
            .map(|h| h.trim().to_uppercase())
            .filter(|h| !h.is_empty())
        else {
            continue;
        };
        let callsign = a
            .get("flight")
            .and_then(|f| f.as_str())
            .map(|f| f.trim().to_string())
            .filter(|f| !f.is_empty());
        let military = a
            .get("dbFlags")
            .and_then(|d| d.as_i64())
            .map(|d| d & 1 == 1)
            .unwrap_or(false);
        let alt: Value = match a.get("alt_baro") {
            Some(Value::String(s)) if s == "ground" => json!("ground"),
            Some(Value::Number(n)) => json!(n),
            _ => Value::Null,
        };
        // `seen` is seconds since the last position; an old fix is older than the response.
        let seen = a
            .get("seen_pos")
            .or_else(|| a.get("seen"))
            .and_then(|s| s.as_f64())
            .unwrap_or(0.0);
        let name = callsign.clone().unwrap_or_else(|| hex.clone());
        out.push(MapEvent {
            key: hex,
            name,
            lat,
            lon,
            observed_at: now_ms - seen as i64,
            country: None,
            props: json!({
                "callsign": callsign,
                "military": military,
                "kind": if military { "Military" } else { "Civil" },
                "type": a.get("t").cloned().unwrap_or(Value::Null),
                "reg": a.get("r").cloned().unwrap_or(Value::Null),
                "alt_ft": alt,
                "gs_kt": a.get("gs").and_then(|g| g.as_f64()).map(|g| g.round()),
                "heading": a.get("track").and_then(|t| t.as_f64()).map(|t| t.round()),
                // Navigation accuracy (0..11): 7 or below is a degraded GPS position (spec 0019 AC-21).
                "nac_p": a.get("nac_p").and_then(|n| n.as_i64()),
                "source": "adsb.lol",
            }),
        });
    }
    Ok(out)
}

/// Every call waits its turn at the engine's one adsb.lol gate (crate::adsb_gate).
async fn fetch_url(client: &reqwest::Client, url: &str) -> Result<Vec<MapEvent>, LayerError> {
    crate::adsb_gate::wait_turn().await;
    let body = get_text(client, url).await.inspect_err(|e| {
        if e.is_throttle() {
            crate::adsb_gate::throttled();
        }
    })?;
    parse_aircraft(&body, chrono::Utc::now().timestamp())
}

/// Global military every 20 seconds (a regular layer job).
pub async fn fetch_mil(client: reqwest::Client) -> Result<Vec<MapEvent>, LayerError> {
    fetch_url(&client, &format!("{BASE}/mil")).await
}

/// Civil traffic: one hub every 2 seconds, forever; feed_jobs per completed round.
pub async fn run_civil(db: Arc<Db>, client: reqwest::Client, spec: LayerSpec) {
    let _ = db.ensure_feed(spec.source).await;
    let mut empty_rounds = 0u32;
    loop {
        let mut round = 0usize;
        let mut last_error: Option<String> = None;
        for (code, lat, lon) in HUBS {
            let url = format!("{BASE}/point/{lat:.3}/{lon:.3}/{POINT_RADIUS_NM}");
            match fetch_url(&client, &url).await {
                Ok(events) => {
                    let n = events.len();
                    // The runner's country tag: civil fixes come without one.
                    let events: Vec<MapEvent> = events
                        .into_iter()
                        .map(|mut e| {
                            e.country = crate::geo::country_of(e.lon, e.lat);
                            e
                        })
                        .collect();
                    match store::write_layer(&db, spec.layer, &events, Some(spec.window_secs)).await
                    {
                        Ok(_) => round += n,
                        Err(e) => last_error = Some(e.to_string()),
                    }
                }
                Err(e) => {
                    last_error = Some(e.to_string());
                    if e.is_throttle() {
                        tracing::warn!(
                            hub = code,
                            "flights civil: rate limited; every adsb.lol call pauses 120 s"
                        );
                    } else {
                        tracing::debug!(hub = code, error = %e, "flights civil: hub failed");
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(8)).await;
        }
        let error = last_error
            .as_deref()
            .or(super::empty_result_error(round, empty_rounds));
        empty_rounds = if round == 0 { empty_rounds + 1 } else { 0 };
        if let Err(e) = store::job_result(&db, &spec, Some(round as i32), error).await {
            tracing::warn!(error = %e, "flights civil: feed_jobs write failed");
        }
        tracing::info!(job = spec.job, aircraft = round, "layer job: round done");
    }
}

/// Spawn both flight jobs.
pub fn spawn(db: Arc<Db>, client: reqwest::Client) {
    {
        let c = client.clone();
        tokio::spawn(super::run_layer_job(db.clone(), FLIGHTS_MIL, move |_| {
            fetch_mil(c.clone())
        }));
    }
    tokio::spawn(run_civil(db, client, FLIGHTS_CIVIL));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_civil_and_military_aircraft_with_the_card_fields() {
        let body = r#"{"now":1758470000500,"ac":[
          {"hex":"abc123","flight":"BAW123 ","lat":51.5,"lon":-0.1,"alt_baro":36000,"gs":450.6,"track":270.4,"t":"A320","r":"G-EUYA","dbFlags":0,"seen_pos":1.5},
          {"hex":"ae1234","flight":"RCH400","lat":49.0,"lon":9.0,"alt_baro":"ground","dbFlags":1},
          {"hex":"nolatlon","flight":"X"}
        ]}"#;
        let out = parse_aircraft(body, 0).unwrap();
        assert_eq!(out.len(), 2);
        let civil = &out[0];
        assert_eq!(civil.key, "ABC123");
        assert_eq!(civil.name, "BAW123");
        assert_eq!(
            civil.observed_at, 1_758_469_999,
            "response time minus the fix age (1.5 s floors to 1)"
        );
        assert_eq!(civil.props["military"], false);
        assert_eq!(civil.props["kind"], "Civil");
        assert_eq!(civil.props["type"], "A320");
        assert_eq!(civil.props["reg"], "G-EUYA");
        assert_eq!(civil.props["alt_ft"], 36000);
        assert_eq!(civil.props["gs_kt"], 451.0);
        assert_eq!(civil.props["heading"], 270.0);
        let mil = &out[1];
        assert_eq!(mil.props["military"], true);
        assert_eq!(mil.props["alt_ft"], "ground");
        assert_eq!(mil.name, "RCH400");
    }

    #[test]
    fn forty_hubs_cover_every_continent_and_a_missing_ac_array_is_an_error() {
        assert_eq!(HUBS.len(), 40);
        assert!(
            HUBS.iter().any(|(_, lat, _)| *lat < -30.0),
            "southern hemisphere hubs"
        );
        assert!(
            HUBS.iter().any(|(_, _, lon)| *lon > 100.0),
            "east asian hubs"
        );
        assert!(parse_aircraft(r#"{"total":0}"#, 0).is_err());
        assert!(parse_aircraft("nope", 0).is_err());
    }
}
