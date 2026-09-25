//! Ships (spec 0016 ingest schedule): the AISStream WebSocket (one connection for
//! the whole world, `AISSTREAM_API_KEY`), position reports batched and flushed
//! every 5 seconds into the `ships` layer. Static data frames (name, type,
//! destination) enrich later positions from an in memory cache; the flag comes
//! from the MMSI's maritime identification digits; the nearest port from the
//! bundled ports layer, computed at ingest. Key = MMSI; window 30 minutes;
//! history 24 hours.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

use super::store;
use super::{LayerSpec, MapEvent, SHIPS};
use crate::db::Db;

const AISSTREAM_WS: &str = "wss://stream.aisstream.io/v0/stream";
static PORTS_GEOJSON: &str = include_str!("../../../web/public/map/ports.geojson");

/// Maritime identification digits (the first three MMSI digits) to ISO2 for the
/// common flags; anything else reads as an unknown flag (null), never a guess.
const MID: &[(u32, &str)] = &[
    (201, "AL"),
    (205, "BE"),
    (209, "CY"),
    (210, "CY"),
    (211, "DE"),
    (212, "CY"),
    (215, "MT"),
    (218, "DE"),
    (219, "DK"),
    (220, "DK"),
    (224, "ES"),
    (225, "ES"),
    (226, "FR"),
    (227, "FR"),
    (228, "FR"),
    (229, "MT"),
    (230, "FI"),
    (232, "GB"),
    (233, "GB"),
    (234, "GB"),
    (235, "GB"),
    (237, "GR"),
    (239, "GR"),
    (240, "GR"),
    (241, "GR"),
    (244, "NL"),
    (245, "NL"),
    (246, "NL"),
    (247, "IT"),
    (248, "MT"),
    (249, "MT"),
    (256, "MT"),
    (257, "NO"),
    (258, "NO"),
    (259, "NO"),
    (261, "PL"),
    (263, "PT"),
    (265, "SE"),
    (266, "SE"),
    (271, "TR"),
    (272, "UA"),
    (273, "RU"),
    (304, "AG"),
    (305, "AG"),
    (308, "BS"),
    (309, "BS"),
    (310, "BM"),
    (311, "BS"),
    (316, "CA"),
    (338, "US"),
    (345, "MX"),
    (351, "PA"),
    (352, "PA"),
    (353, "PA"),
    (354, "PA"),
    (355, "PA"),
    (356, "PA"),
    (357, "PA"),
    (366, "US"),
    (367, "US"),
    (368, "US"),
    (369, "US"),
    (370, "PA"),
    (371, "PA"),
    (372, "PA"),
    (373, "PA"),
    (403, "SA"),
    (412, "CN"),
    (413, "CN"),
    (414, "CN"),
    (416, "TW"),
    (419, "IN"),
    (422, "IR"),
    (431, "JP"),
    (432, "JP"),
    (440, "KR"),
    (441, "KR"),
    (470, "AE"),
    (471, "AE"),
    (477, "HK"),
    (503, "AU"),
    (525, "ID"),
    (533, "MY"),
    (538, "MH"),
    (548, "PH"),
    (563, "SG"),
    (564, "SG"),
    (565, "SG"),
    (566, "SG"),
    (567, "TH"),
    (574, "VN"),
    (601, "ZA"),
    (622, "EG"),
    (636, "LR"),
    (637, "LR"),
    (657, "NG"),
    (701, "AR"),
    (710, "BR"),
    (725, "CL"),
];

pub fn flag_of(mmsi: i64) -> Option<&'static str> {
    let mid = (mmsi / 1_000_000) as u32;
    MID.iter().find(|(m, _)| *m == mid).map(|(_, iso)| *iso)
}

/// AIS ship type codes to a label (the ITU ranges).
pub fn ship_type_label(code: i64) -> Option<&'static str> {
    Some(match code {
        30 => "Fishing",
        31 | 32 => "Towing",
        33 => "Dredging",
        34 => "Diving",
        35 => "Military",
        36 => "Sailing",
        37 => "Pleasure craft",
        40..=49 => "High speed craft",
        50 => "Pilot vessel",
        51 => "Search and rescue",
        52 => "Tug",
        53 => "Port tender",
        55 => "Law enforcement",
        58 => "Medical transport",
        60..=69 => "Passenger",
        70..=79 => "Cargo",
        80..=89 => "Tanker",
        90..=99 => "Other",
        _ => return None,
    })
}

struct Port {
    name: String,
    lat: f64,
    lon: f64,
}

fn ports() -> &'static [Port] {
    static CELL: std::sync::OnceLock<Vec<Port>> = std::sync::OnceLock::new();
    CELL.get_or_init(|| {
        let v: Value = serde_json::from_str(PORTS_GEOJSON).unwrap_or(Value::Null);
        v.get("features")
            .and_then(|f| f.as_array())
            .map(|fs| {
                fs.iter()
                    .filter_map(|f| {
                        let c = f.get("geometry")?.get("coordinates")?.as_array()?;
                        Some(Port {
                            name: f.get("properties")?.get("name")?.as_str()?.to_string(),
                            lon: c.first()?.as_f64()?,
                            lat: c.get(1)?.as_f64()?,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default()
    })
}

fn km(a_lat: f64, a_lon: f64, b_lat: f64, b_lon: f64) -> f64 {
    let (la1, la2) = (a_lat.to_radians(), b_lat.to_radians());
    let dlat = la2 - la1;
    let dlon = (b_lon - a_lon).to_radians();
    let s = (dlat / 2.0).sin().powi(2) + la1.cos() * la2.cos() * (dlon / 2.0).sin().powi(2);
    2.0 * 6_371.0 * s.sqrt().min(1.0).asin()
}

/// The nearest bundled port and its distance in km.
pub fn nearest_port(lat: f64, lon: f64) -> Option<(&'static str, f64)> {
    ports()
        .iter()
        .map(|p| (p.name.as_str(), km(lat, lon, p.lat, p.lon)))
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(n, d)| (n, (d * 10.0).round() / 10.0))
}

#[derive(Clone, Debug, Default)]
pub struct StaticInfo {
    pub name: Option<String>,
    pub ship_type: Option<i64>,
    pub destination: Option<String>,
}

fn parse_time(md: &Value) -> i64 {
    md.get("time_utc")
        .and_then(|t| t.as_str())
        .and_then(|t| {
            // "2026-09-22 12:34:56.123456789 +0000 UTC": keep date and time to the second.
            let head: String = t.chars().take(19).collect();
            chrono::NaiveDateTime::parse_from_str(&head, "%Y-%m-%d %H:%M:%S")
                .ok()
                .map(|n| n.and_utc().timestamp())
        })
        .unwrap_or_else(|| chrono::Utc::now().timestamp())
}

/// One AISStream frame: a position becomes an event (enriched from `statics`), a
/// static data frame updates `statics`. Returns the event, if any.
pub fn handle_frame(text: &str, statics: &mut HashMap<i64, StaticInfo>) -> Option<MapEvent> {
    let v: Value = serde_json::from_str(text).ok()?;
    let kind = v.get("MessageType")?.as_str()?;
    let md = v.get("MetaData")?;
    let mmsi = md.get("MMSI")?.as_i64()?;
    match kind {
        "ShipStaticData" => {
            let m = v.get("Message")?.get("ShipStaticData")?;
            let entry = statics.entry(mmsi).or_default();
            if let Some(n) = m
                .get("Name")
                .and_then(|n| n.as_str())
                .map(str::trim)
                .filter(|n| !n.is_empty())
            {
                entry.name = Some(n.to_string());
            }
            if let Some(t) = m.get("Type").and_then(|t| t.as_i64()) {
                entry.ship_type = Some(t);
            }
            if let Some(d) = m
                .get("Destination")
                .and_then(|d| d.as_str())
                .map(str::trim)
                .filter(|d| !d.is_empty())
            {
                entry.destination = Some(d.to_string());
            }
            None
        }
        "PositionReport" => {
            let lat = md.get("latitude")?.as_f64()?;
            let lon = md.get("longitude")?.as_f64()?;
            if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
                return None;
            }
            let report = v
                .get("Message")
                .and_then(|m| m.get("PositionReport"))
                .cloned()
                .unwrap_or(Value::Null);
            let st = statics.get(&mmsi).cloned().unwrap_or_default();
            let name = md
                .get("ShipName")
                .and_then(|n| n.as_str())
                .map(str::trim)
                .filter(|n| !n.is_empty())
                .map(String::from)
                .or(st.name.clone())
                .unwrap_or_else(|| format!("MMSI {mmsi}"));
            let observed_at = parse_time(md);
            let port = nearest_port(lat, lon);
            Some(MapEvent {
                key: mmsi.to_string(),
                name: name.clone(),
                lat,
                lon,
                observed_at,
                country: None,
                props: json!({
                    "name": name,
                    "ship_type": st.ship_type.and_then(ship_type_label),
                    "ship_type_code": st.ship_type,
                    "flag": flag_of(mmsi),
                    "mmsi": mmsi,
                    "sog_kt": report.get("Sog").and_then(|s| s.as_f64()).map(|s| (s * 10.0).round() / 10.0),
                    "cog": report.get("Cog").and_then(|c| c.as_f64()).map(|c| c.round()),
                    "heading": report.get("TrueHeading").and_then(|h| h.as_i64()).filter(|h| *h != 511),
                    "destination": st.destination,
                    "nearest_port": port.map(|(n, _)| n),
                    "nearest_port_km": port.map(|(_, d)| d),
                    "observed_at": observed_at,
                    "source": "AISStream",
                }),
            })
        }
        _ => None,
    }
}

/// The stream loop: reconnect with backoff, batch positions, flush every 5 seconds.
pub async fn run(db: Arc<Db>, spec: LayerSpec) {
    let api_key = match std::env::var("AISSTREAM_API_KEY") {
        Ok(k) if !k.trim().is_empty() => k,
        _ => {
            tracing::warn!("AISSTREAM_API_KEY not set; ships layer job disabled");
            let _ = store::job_result(&db, &spec, None, Some("AISSTREAM_API_KEY not set")).await;
            return;
        }
    };
    let _ = db.ensure_feed(spec.source).await;
    let subscribe = json!({
        "APIKey": api_key,
        "BoundingBoxes": [[[-90, -180], [90, 180]]],
        "FilterMessageTypes": ["PositionReport", "ShipStaticData"],
    })
    .to_string();
    let mut backoff = 1u64;
    let mut statics: HashMap<i64, StaticInfo> = HashMap::new();
    loop {
        match connect_async(AISSTREAM_WS).await {
            Ok((mut stream, _)) => {
                if stream.send(Message::Text(subscribe.clone())).await.is_err() {
                    tracing::warn!("ships: subscribe send failed; reconnecting");
                } else {
                    tracing::info!("ships: aisstream connected");
                    backoff = 1;
                    let mut batch: HashMap<String, MapEvent> = HashMap::new();
                    let mut flush = tokio::time::interval(Duration::from_secs(spec.interval_secs));
                    flush.tick().await; // the first tick fires immediately
                    let mut empty_flushes = 0u32;
                    let mut frames = 0u64;
                    loop {
                        tokio::select! {
                            msg = stream.next() => {
                                match msg {
                                    Some(Ok(Message::Text(text))) => {
                                        frames += 1;
                                        if frames <= 2 {
                                            // The first frames tell whether the subscription was accepted.
                                            tracing::info!(frame = %text.chars().take(240).collect::<String>(), "ships: frame");
                                        }
                                        if let Some(e) = handle_frame(&text, &mut statics) {
                                            batch.insert(e.key.clone(), e);
                                        }
                                    }
                                    Some(Ok(Message::Binary(bytes))) => {
                                        frames += 1;
                                        // AISStream delivers its JSON as binary frames (measured 2026-09-22).
                                        let text = String::from_utf8_lossy(&bytes);
                                        if frames <= 2 {
                                            tracing::info!(frame = %text.chars().take(240).collect::<String>(), "ships: binary frame");
                                        }
                                        if let Some(e) = handle_frame(&text, &mut statics) {
                                            batch.insert(e.key.clone(), e);
                                        }
                                    }
                                    Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => {}
                                    Some(Ok(Message::Close(c))) => {
                                        tracing::warn!(close = ?c, "ships: server closed the stream");
                                        break;
                                    }
                                    Some(Err(e)) => {
                                        tracing::warn!(error = %e, "ships: stream error");
                                        break;
                                    }
                                    None => break,
                                    Some(Ok(other)) => tracing::info!(kind = ?other, "ships: other frame"),
                                }
                            }
                            _ = flush.tick() => {
                                let events: Vec<MapEvent> = batch.drain().map(|(_, mut e)| { e.country = crate::geo::country_of(e.lon, e.lat); e }).collect();
                                match store::write_layer(&db, spec.layer, &events, Some(spec.window_secs)).await {
                                    Ok(n) => {
                                        let error = super::empty_result_error(n, empty_flushes);
                                        empty_flushes = if n == 0 { empty_flushes + 1 } else { 0 };
                                        let _ = store::job_result(&db, &spec, Some(n as i32), error).await;
                                        if n > 0 { tracing::debug!(vessels = n, frames, "ships: flushed"); }
                                        else if empty_flushes.is_multiple_of(2) { tracing::warn!(frames, statics = statics.len(), "ships: a minute without a position report"); }
                                    }
                                    Err(e) => tracing::warn!(error = %e, "ships: flush failed"),
                                }
                                if statics.len() > 200_000 { statics.clear(); }
                            }
                        }
                    }
                }
                tracing::warn!("ships: stream ended; reconnecting");
            }
            Err(e) => {
                tracing::warn!(error = %e, "ships: connect failed");
                let _ = store::job_result(&db, &spec, None, Some(&e.to_string())).await;
            }
        }
        tokio::time::sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(30);
    }
}

pub fn spawn(db: Arc<Db>) {
    tokio::spawn(run(db, SHIPS));
}

#[cfg(test)]
mod tests {
    use super::*;

    const STATIC: &str = r#"{"MessageType":"ShipStaticData","MetaData":{"MMSI":636012345},"Message":{"ShipStaticData":{"Name":"EVER GIVEN ","Type":70,"Destination":"ROTTERDAM"}}}"#;
    const POSITION: &str = r#"{"MessageType":"PositionReport","MetaData":{"MMSI":636012345,"ShipName":"","latitude":31.4,"longitude":121.9,"time_utc":"2026-09-22 12:34:56.123456789 +0000 UTC"},"Message":{"PositionReport":{"Sog":12.34,"Cog":89.6,"TrueHeading":90}}}"#;

    #[test]
    fn a_position_is_enriched_from_static_data_flag_and_nearest_port() {
        let mut statics = HashMap::new();
        assert!(handle_frame(STATIC, &mut statics).is_none());
        let e = handle_frame(POSITION, &mut statics).expect("position event");
        assert_eq!(e.key, "636012345");
        assert_eq!(e.name, "EVER GIVEN");
        assert_eq!(e.props["ship_type"], "Cargo");
        assert_eq!(e.props["flag"], "LR");
        assert_eq!(e.props["destination"], "ROTTERDAM");
        assert_eq!(e.props["sog_kt"], 12.3);
        assert_eq!(e.props["cog"], 90.0);
        assert_eq!(e.props["heading"], 90);
        assert_eq!(e.props["nearest_port"], "Shanghai");
        assert!(e.props["nearest_port_km"].as_f64().unwrap() < 100.0);
        assert_eq!(e.observed_at, 1_790_080_496);
    }

    #[test]
    fn unknown_flags_types_and_bad_frames_are_null_or_skipped() {
        assert_eq!(flag_of(999_000_001), None);
        assert_eq!(flag_of(351_000_001), Some("PA"));
        assert_eq!(ship_type_label(84), Some("Tanker"));
        assert_eq!(ship_type_label(0), None);
        let mut statics = HashMap::new();
        assert!(handle_frame("not json", &mut statics).is_none());
        assert!(handle_frame(r#"{"MessageType":"PositionReport","MetaData":{"MMSI":1,"latitude":95.0,"longitude":0.0}}"#, &mut statics).is_none());
        assert!(handle_frame(
            r#"{"MessageType":"Other","MetaData":{"MMSI":1}}"#,
            &mut statics
        )
        .is_none());
    }
}
