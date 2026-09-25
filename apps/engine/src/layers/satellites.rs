//! Satellites (keyless): CelesTrak element sets (OMM JSON) for the crewed
//! stations and the brightest visible satellites, every 6 hours. The rows carry
//! the element set in `props.omm`; the browser propagates positions with SGP4
//! (spec 0016 ingest schedule), so the stored position is the epoch position
//! placeholder (0, 0) and the card fields alt_km and speed_km_s are computed
//! client side. Key = NORAD catalog number; window 12 hours; history 1 day.
use serde_json::{json, Value};

use super::{get_text, LayerError, MapEvent};

const BASE: &str = "https://celestrak.org/NORAD/elements/gp.php?FORMAT=json&GROUP=";
pub const GROUPS: &[&str] = &["stations", "visual"];

pub fn parse(body: &str, class: &str, now: i64) -> Result<Vec<MapEvent>, LayerError> {
    let v: Value = serde_json::from_str(body).map_err(|e| LayerError::Parse(e.to_string()))?;
    let list = v
        .as_array()
        .ok_or_else(|| LayerError::Parse("expected a JSON array".into()))?;
    let mut out = Vec::new();
    for omm in list {
        let Some(norad) = omm.get("NORAD_CAT_ID").and_then(|n| n.as_i64()) else {
            continue;
        };
        let name = omm
            .get("OBJECT_NAME")
            .and_then(|n| n.as_str())
            .unwrap_or("Satellite")
            .to_string();
        let period_min = omm
            .get("MEAN_MOTION")
            .and_then(|m| m.as_f64())
            .filter(|m| *m > 0.0)
            .map(|m| (1_440.0 / m * 10.0).round() / 10.0);
        out.push(MapEvent {
            key: norad.to_string(),
            name: name.clone(),
            lat: 0.0,
            lon: 0.0,
            observed_at: now,
            country: Some(String::new()), // no country: an orbit belongs to nobody
            props: json!({
                "name": name,
                "norad_id": norad,
                "class": class,
                "period_min": period_min,
                "omm": omm,
                "source": "CelesTrak",
            }),
        });
    }
    Ok(out)
}

pub async fn fetch(client: reqwest::Client) -> Result<Vec<MapEvent>, LayerError> {
    let now = chrono::Utc::now().timestamp();
    let mut all = Vec::new();
    let mut ok = 0usize;
    for g in GROUPS {
        match get_text(&client, &format!("{BASE}{g}")).await {
            Ok(body) => match parse(&body, g, now) {
                Ok(events) => {
                    all.extend(events);
                    ok += 1;
                }
                Err(e) => tracing::debug!(group = g, error = %e, "satellites: parse failed"),
            },
            Err(e) => tracing::debug!(group = g, error = %e, "satellites: fetch failed"),
        }
    }
    if ok == 0 {
        return Err(LayerError::Network("every CelesTrak group failed".into()));
    }
    // A satellite in both groups keeps its first (stations) class.
    let mut seen = std::collections::HashSet::new();
    all.retain(|e| seen.insert(e.key.clone()));
    for e in all.iter_mut() {
        e.country = None;
    }
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_the_element_set_and_the_orbital_period() {
        let body = r#"[{"OBJECT_NAME":"ISS (ZARYA)","NORAD_CAT_ID":25544,"MEAN_MOTION":15.49,"EPOCH":"2026-09-22T10:00:00","INCLINATION":51.6}]"#;
        let out = parse(body, "stations", 5).unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].key, "25544");
        assert_eq!(out[0].props["class"], "stations");
        assert_eq!(out[0].props["period_min"], 93.0);
        assert_eq!(out[0].props["omm"]["INCLINATION"], 51.6);
        assert!(parse("No GP data found", "x", 0).is_err());
    }
}
