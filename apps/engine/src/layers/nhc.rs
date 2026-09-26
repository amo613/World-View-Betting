//! NOAA NHC current tropical cyclones (keyless, spec 0019 AC-4): every active
//! storm of the Atlantic and the eastern and central Pacific with its class, wind,
//! pressure, motion and Saffir Simpson category, every 10 minutes, as the
//! `cyclones` layer. Key = the NHC storm id; the list is the whole current set, so
//! a storm NHC stops listing is pruned. Pure parse, tested.
use serde_json::{json, Value};

use super::{get_text, LayerError, MapEvent};

const URL: &str = "https://www.nhc.noaa.gov/CurrentStorms.json";

/// The Saffir Simpson category of a hurricane's sustained wind in knots.
pub fn category(wind_kt: i64) -> Option<u8> {
    match wind_kt {
        w if w >= 137 => Some(5),
        113..=136 => Some(4),
        96..=112 => Some(3),
        83..=95 => Some(2),
        64..=82 => Some(1),
        _ => None,
    }
}

/// NHC's classification code in words.
pub fn class_name(code: &str) -> &'static str {
    match code {
        "HU" => "Hurricane",
        "TS" => "Tropical storm",
        "TD" => "Tropical depression",
        "STS" => "Subtropical storm",
        "STD" => "Subtropical depression",
        "PTC" => "Potential tropical cyclone",
        "PC" => "Post tropical cyclone",
        _ => "Tropical cyclone",
    }
}

fn basin(id: &str) -> &'static str {
    match id.get(..2) {
        Some("al") => "Atlantic",
        Some("ep") => "East Pacific",
        Some("cp") => "Central Pacific",
        _ => "",
    }
}

/// A compass point for a heading in degrees.
fn compass(deg: i64) -> &'static str {
    const POINTS: [&str; 8] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    POINTS[(((deg.rem_euclid(360) as f64) / 45.0).round() as usize) % 8]
}

/// NHC writes numbers as strings ("30") in some fields and as numbers in others.
fn int(v: Option<&Value>) -> Option<i64> {
    v.and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()))
}

pub fn parse(body: &str) -> Result<Vec<MapEvent>, LayerError> {
    let v: Value = serde_json::from_str(body).map_err(|e| LayerError::Parse(e.to_string()))?;
    let storms = v
        .get("activeStorms")
        .and_then(Value::as_array)
        .ok_or_else(|| LayerError::Parse("no activeStorms".into()))?;
    let now = chrono::Utc::now().timestamp();
    let mut out = Vec::new();
    for s in storms {
        let (Some(id), Some(lat), Some(lon)) = (
            s.get("id").and_then(Value::as_str),
            s.get("latitudeNumeric").and_then(Value::as_f64),
            s.get("longitudeNumeric").and_then(Value::as_f64),
        ) else {
            continue;
        };
        let name = s.get("name").and_then(Value::as_str).unwrap_or(id);
        let code = s
            .get("classification")
            .and_then(Value::as_str)
            .unwrap_or("");
        let class = class_name(code);
        let wind = int(s.get("intensity"));
        let cat = if code == "HU" {
            wind.and_then(category)
        } else {
            None
        };
        let title = match cat {
            Some(c) => format!("{class} {name} · Cat {c}"),
            None => format!("{class} {name}"),
        };
        let movement = match (int(s.get("movementDir")), int(s.get("movementSpeed"))) {
            (Some(d), Some(0)) | (Some(d), None) => Some(compass(d).to_string()),
            (Some(d), Some(kt)) => Some(format!("{} at {kt} kt", compass(d))),
            _ => None,
        };
        let updated = s.get("lastUpdate").and_then(Value::as_str);
        out.push(MapEvent {
            key: id.to_string(),
            name: title,
            lat,
            lon,
            observed_at: updated
                .and_then(|u| chrono::DateTime::parse_from_rfc3339(u).ok())
                .map(|t| t.timestamp())
                .unwrap_or(now),
            country: None,
            props: json!({
                "storm": name,
                "class": class,
                "category": cat,
                "wind_kt": wind,
                "pressure_mb": int(s.get("pressure")),
                "movement": movement,
                "basin": basin(id),
                "updated": updated,
                "url": s.pointer("/publicAdvisory/url").cloned().unwrap_or(Value::Null),
                "source": "NOAA NHC",
            }),
        });
    }
    Ok(out)
}

pub async fn fetch(client: reqwest::Client) -> Result<Vec<MapEvent>, LayerError> {
    parse(&get_text(&client, URL).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_saffir_simpson_category_follows_the_wind() {
        assert_eq!(category(63), None);
        assert_eq!(category(64), Some(1));
        assert_eq!(category(100), Some(3));
        assert_eq!(category(145), Some(5));
    }

    #[test]
    fn reads_class_wind_pressure_and_motion() {
        let body = r#"{"activeStorms":[
          {"id":"ep152026","name":"Polo","classification":"HU","intensity":"120","pressure":"948",
           "latitudeNumeric":16.2,"longitudeNumeric":-110.4,"movementDir":280,"movementSpeed":9,
           "lastUpdate":"2026-09-26T09:00:00.000Z","publicAdvisory":{"url":"https://www.nhc.noaa.gov/text/MIATCPEP5.shtml"}},
          {"id":"al062026","name":"Fay","classification":"TD","intensity":"30","pressure":"1009",
           "latitudeNumeric":29.7,"longitudeNumeric":-43.7,"movementDir":250,"movementSpeed":0},
          {"id":"al072026","name":"No position"}
        ]}"#;
        let out = parse(body).unwrap();
        assert_eq!(out.len(), 2);
        let polo = &out[0];
        assert_eq!(polo.key, "ep152026");
        assert_eq!(polo.name, "Hurricane Polo · Cat 4");
        assert_eq!(polo.observed_at, 1_790_413_200);
        assert_eq!(polo.props["wind_kt"], 120);
        assert_eq!(polo.props["pressure_mb"], 948);
        assert_eq!(polo.props["movement"], "W at 9 kt");
        assert_eq!(polo.props["basin"], "East Pacific");
        let fay = &out[1];
        assert_eq!(fay.name, "Tropical depression Fay");
        assert_eq!(fay.props["category"], Value::Null);
        assert_eq!(fay.props["movement"], "W");
    }
}
