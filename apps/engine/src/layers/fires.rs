//! Active fires (spec 0016 ingest schedule): NASA FIRMS VIIRS (NOAA-20 and Suomi
//! NPP near real time), the world CSV for the last two days every 10 minutes,
//! filtered to detections inside the 24 hour window. Key =
//! `satellite:acq_date acq_time:lat6:lon6`. A run only ships detections it has
//! not shipped in the last hour (the keys are stable), so the recurring 100k row
//! product costs one transfer, not one every 10 minutes. Needs `NASA_FIRMS_API_KEY`.
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use serde_json::json;

use super::{get_text, LayerError, MapEvent};

const BASE: &str = "https://firms.modaps.eosdis.nasa.gov/api/area/csv";
const SOURCES: &[&str] = &["VIIRS_NOAA20_NRT", "VIIRS_SNPP_NRT"];
const WINDOW_SECS: i64 = 24 * 3_600;

/// FIRMS categorical confidence (l/n/h) or percent to 0..1.
pub fn confidence_score(raw: &str) -> Option<f64> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "l" | "low" => Some(0.3),
        "n" | "nominal" => Some(0.6),
        "h" | "high" => Some(0.9),
        s => s.parse::<f64>().ok().map(|n| (n / 100.0).clamp(0.0, 1.0)),
    }
}

/// Detections from a FIRMS area CSV inside the window ending at `now`.
pub fn parse_csv(text: &str, now: i64) -> Result<Vec<MapEvent>, LayerError> {
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    let header: Vec<&str> = lines
        .next()
        .ok_or_else(|| LayerError::Parse("empty FIRMS response".into()))?
        .split(',')
        .collect();
    let idx = |name: &str| header.iter().position(|h| *h == name);
    let (Some(i_lat), Some(i_lon)) = (idx("latitude"), idx("longitude")) else {
        return Err(LayerError::Parse(format!(
            "unexpected FIRMS response: {}",
            header.join(",")
        )));
    };
    let (i_conf, i_frp, i_date, i_time, i_sat) = (
        idx("confidence"),
        idx("frp"),
        idx("acq_date"),
        idx("acq_time"),
        idx("satellite"),
    );
    let mut out = Vec::new();
    for line in lines {
        let c: Vec<&str> = line.split(',').collect();
        let (Some(lat), Some(lon)) = (
            c.get(i_lat).and_then(|s| s.parse::<f64>().ok()),
            c.get(i_lon).and_then(|s| s.parse::<f64>().ok()),
        ) else {
            continue;
        };
        let date = i_date.and_then(|i| c.get(i)).copied().unwrap_or("");
        let hhmm = i_time
            .and_then(|i| c.get(i))
            .map(|t| format!("{:0>4}", t))
            .unwrap_or_else(|| "0000".into());
        // A garbled time is a corrupt row: skip it. Slicing non ASCII text at byte 2
        // could split a character and panic, which would end the fires job for good.
        let Some((hh, mm)) = hhmm.is_ascii().then(|| hhmm.split_at(2)) else {
            continue;
        };
        let observed_at =
            chrono::NaiveDateTime::parse_from_str(&format!("{date} {hh}:{mm}"), "%Y-%m-%d %H:%M")
                .ok()
                .map(|t| t.and_utc().timestamp())
                .unwrap_or(now);
        if now - observed_at > WINDOW_SECS {
            continue;
        }
        let satellite = i_sat.and_then(|i| c.get(i)).copied().unwrap_or("VIIRS");
        let frp = i_frp
            .and_then(|i| c.get(i))
            .and_then(|s| s.parse::<f64>().ok())
            .map(|f| (f * 10.0).round() / 10.0);
        out.push(MapEvent {
            key: format!("{satellite}:{date} {hhmm}:{lat:.6}:{lon:.6}"),
            name: "Active fire".into(),
            lat,
            lon,
            observed_at,
            country: None,
            props: json!({
                "confidence": i_conf.and_then(|i| c.get(i)).and_then(|s| confidence_score(s)),
                "frp_mw": frp,
                "satellite": satellite,
                "acq_time": format!("{date}T{hh}:{mm}:00Z"),
                "source": "NASA FIRMS (VIIRS)",
            }),
        });
    }
    Ok(out)
}

/// Keys shipped recently, so a run sends only new detections.
#[derive(Default)]
pub struct Shipped {
    keys: HashSet<String>,
    since: i64,
}

impl Shipped {
    /// Keep the events not shipped in the last hour; remember them.
    pub fn filter_new(&mut self, events: Vec<MapEvent>, now: i64) -> Vec<MapEvent> {
        if now - self.since > 3_600 {
            self.keys.clear();
            self.since = now;
        }
        events
            .into_iter()
            .filter(|e| self.keys.insert(e.key.clone()))
            .collect()
    }
}

pub async fn fetch(
    client: reqwest::Client,
    shipped: Arc<Mutex<Shipped>>,
) -> Result<Vec<MapEvent>, LayerError> {
    let key = std::env::var("NASA_FIRMS_API_KEY")
        .ok()
        .filter(|k| !k.trim().is_empty())
        .ok_or_else(|| LayerError::Network("NASA_FIRMS_API_KEY not set".into()))?;
    let now = chrono::Utc::now().timestamp();
    let mut all = Vec::new();
    let mut ok = 0usize;
    for src in SOURCES {
        match get_text(&client, &format!("{BASE}/{key}/{src}/world/2")).await {
            Ok(text) => match parse_csv(&text, now) {
                Ok(events) => {
                    all.extend(events);
                    ok += 1;
                }
                Err(e) => tracing::debug!(source = src, error = %e, "fires: parse failed"),
            },
            Err(e) => tracing::debug!(source = src, error = %e, "fires: fetch failed"),
        }
    }
    if ok == 0 {
        return Err(LayerError::Network("every FIRMS source failed".into()));
    }
    let total = all.len();
    let fresh = shipped
        .lock()
        .map_err(|_| LayerError::Parse("shipped lock".into()))?
        .filter_new(all, now);
    tracing::info!(detections = total, new = fresh.len(), "fires: parsed");
    Ok(fresh)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight\n\
        40.443,-104.881,300.1,0.4,0.4,2026-09-22,130,N20,VIIRS,n,2.0NRT,285.2,3.44,N\n\
        -12.5,131.2,301.0,0.4,0.4,2026-09-20,2359,N,VIIRS,h,2.0NRT,286.0,4.1,N\n";

    #[test]
    fn parses_detections_inside_the_window_with_a_stable_key() {
        let now = 1_790_080_000; // 2026-09-22 ~12:26 UTC
        let out = parse_csv(SAMPLE, now).unwrap();
        assert_eq!(
            out.len(),
            1,
            "the two day old detection is outside the 24 h window"
        );
        let f = &out[0];
        assert_eq!(f.key, "N20:2026-09-22 0130:40.443000:-104.881000");
        assert_eq!(f.props["confidence"], 0.6);
        assert_eq!(f.props["frp_mw"], 3.4);
        assert_eq!(f.props["satellite"], "N20");
        assert_eq!(f.props["acq_time"], "2026-09-22T01:30:00Z");
        assert_eq!(f.observed_at, 1_790_040_600);
    }

    #[test]
    fn a_row_with_a_garbled_time_is_skipped_not_a_panic() {
        // Full width digits: three bytes each, so byte 2 sits inside the first one.
        let csv = "latitude,longitude,acq_date,acq_time,satellite\n\
            40.4,-104.8,2026-09-22,\u{ff11}\u{ff13}\u{ff10},N20\n\
            40.5,-104.9,2026-09-22,130,N20\n";
        let out = parse_csv(csv, 1_790_080_000).unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].props["acq_time"], "2026-09-22T01:30:00Z");
    }

    #[test]
    fn shipped_filter_sends_a_key_once_per_hour() {
        let ev = |k: &str| MapEvent {
            key: k.into(),
            name: String::new(),
            lat: 0.0,
            lon: 0.0,
            observed_at: 0,
            country: None,
            props: json!({}),
        };
        let mut s = Shipped::default();
        assert_eq!(s.filter_new(vec![ev("a"), ev("b")], 1_000).len(), 2);
        assert_eq!(s.filter_new(vec![ev("a"), ev("c")], 1_100).len(), 1);
        assert_eq!(
            s.filter_new(vec![ev("a")], 1_000 + 3_700).len(),
            1,
            "after an hour the key ships again"
        );
        assert!(matches!(
            parse_csv("Invalid MAP_KEY", 0),
            Err(LayerError::Parse(_))
        ));
        assert_eq!(confidence_score("high"), Some(0.9));
        assert_eq!(confidence_score("75"), Some(0.75));
    }
}
