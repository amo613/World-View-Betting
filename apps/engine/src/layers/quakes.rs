//! Earthquakes: the USGS "all day" GeoJSON summary (keyless), M2.5 and up, every
//! 5 minutes. Event key = the USGS feature id; props are the card fields of the
//! click model child: mag, depth_km, place, time, url.
use serde_json::{json, Value};

use super::{get_text, LayerError, MapEvent};

const URL: &str = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson";
const MIN_MAG: f64 = 2.5;

pub fn parse(body: &str) -> Result<Vec<MapEvent>, LayerError> {
    let v: Value = serde_json::from_str(body).map_err(|e| LayerError::Parse(e.to_string()))?;
    let features = v
        .get("features")
        .and_then(|f| f.as_array())
        .ok_or_else(|| LayerError::Parse("no features".into()))?;
    let mut out = Vec::new();
    for f in features {
        let Some(id) = f.get("id").and_then(|i| i.as_str()) else {
            continue;
        };
        let coords = f
            .get("geometry")
            .and_then(|g| g.get("coordinates"))
            .and_then(|c| c.as_array());
        let (Some(lon), Some(lat)) = (
            coords.and_then(|c| c.first()).and_then(|x| x.as_f64()),
            coords.and_then(|c| c.get(1)).and_then(|y| y.as_f64()),
        ) else {
            continue;
        };
        let props = f.get("properties").cloned().unwrap_or(Value::Null);
        let Some(mag) = props.get("mag").and_then(|m| m.as_f64()) else {
            continue;
        };
        if mag < MIN_MAG {
            continue;
        }
        let place = props
            .get("place")
            .and_then(|p| p.as_str())
            .unwrap_or("Unknown location")
            .to_string();
        let time_ms = props.get("time").and_then(|t| t.as_i64()).unwrap_or(0);
        let observed_at = if time_ms > 0 {
            time_ms / 1000
        } else {
            chrono::Utc::now().timestamp()
        };
        let depth_km = coords
            .and_then(|c| c.get(2))
            .and_then(|d| d.as_f64())
            .map(|d| (d * 10.0).round() / 10.0);
        out.push(MapEvent {
            key: id.to_string(),
            name: format!("M{mag:.1} — {place}"),
            lat,
            lon,
            observed_at,
            country: None,
            props: json!({
                "mag": mag,
                "depth_km": depth_km,
                "place": place,
                "time": observed_at,
                "url": props.get("url").cloned().unwrap_or(Value::Null),
                "source": "USGS",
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

    const SAMPLE: &str = r#"{"type":"FeatureCollection","features":[
      {"id":"us7000abcd","properties":{"mag":5.1,"place":"120 km E of Hachinohe, Japan","time":1758470000000,"url":"https://earthquake.usgs.gov/e/us7000abcd"},"geometry":{"type":"Point","coordinates":[142.6,40.5,35.2]}},
      {"id":"nc123","properties":{"mag":1.9,"place":"The Geysers, CA","time":1758470100000},"geometry":{"type":"Point","coordinates":[-122.8,38.8,2.1]}},
      {"id":"broken","properties":{"mag":4.0},"geometry":{"type":"Point","coordinates":[]}}
    ]}"#;

    #[test]
    fn keeps_m2_5_and_up_with_the_card_fields() {
        let out = parse(SAMPLE).unwrap();
        assert_eq!(out.len(), 1);
        let q = &out[0];
        assert_eq!(q.key, "us7000abcd");
        assert_eq!(q.name, "M5.1 — 120 km E of Hachinohe, Japan");
        assert_eq!((q.lon, q.lat), (142.6, 40.5));
        assert_eq!(q.observed_at, 1_758_470_000);
        assert_eq!(q.props["mag"], 5.1);
        assert_eq!(q.props["depth_km"], 35.2);
        assert_eq!(q.props["url"], "https://earthquake.usgs.gov/e/us7000abcd");
        assert!(q.country.is_none(), "the runner tags the country");
    }

    #[test]
    fn bad_bodies_are_parse_errors() {
        assert!(parse("not json").is_err());
        assert!(parse(r#"{"type":"x"}"#).is_err());
    }
}
