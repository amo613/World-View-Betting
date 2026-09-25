//! NASA EONET (keyless): open natural events with real coordinates, every 10
//! minutes, as two layers: volcanoes and severe storms. The latest Point geometry
//! of an event is its current position. Key = EONET event id; the fetched set is
//! the whole current set, so rows missing from a run are pruned (an event closed).
//! Props are the card fields: title, category, magnitude, magnitude_unit, url.
use serde_json::{json, Value};

use super::{get_text, LayerError, MapEvent};

const BASE: &str = "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&category=";

pub fn parse(body: &str, label: &str) -> Result<Vec<MapEvent>, LayerError> {
    let v: Value = serde_json::from_str(body).map_err(|e| LayerError::Parse(e.to_string()))?;
    let events = v
        .get("events")
        .and_then(|e| e.as_array())
        .ok_or_else(|| LayerError::Parse("no events".into()))?;
    let now = chrono::Utc::now().timestamp();
    let mut out = Vec::new();
    for e in events {
        let Some(id) = e.get("id").and_then(|i| i.as_str()) else {
            continue;
        };
        let geoms = e
            .get("geometry")
            .and_then(|g| g.as_array())
            .cloned()
            .unwrap_or_default();
        let Some(g) = geoms
            .iter()
            .rev()
            .find(|g| g.get("type").and_then(|t| t.as_str()) == Some("Point"))
        else {
            continue;
        };
        let coords = g.get("coordinates").and_then(|c| c.as_array());
        let (Some(lon), Some(lat)) = (
            coords.and_then(|c| c.first()).and_then(|x| x.as_f64()),
            coords.and_then(|c| c.get(1)).and_then(|y| y.as_f64()),
        ) else {
            continue;
        };
        let observed_at = g
            .get("date")
            .and_then(|d| d.as_str())
            .and_then(|d| chrono::DateTime::parse_from_rfc3339(d).ok())
            .map(|d| d.timestamp())
            .unwrap_or(now);
        let title = e
            .get("title")
            .and_then(|t| t.as_str())
            .unwrap_or(label)
            .to_string();
        let category = e
            .get("categories")
            .and_then(|c| c.as_array())
            .and_then(|c| c.first())
            .and_then(|c| c.get("title"))
            .and_then(|t| t.as_str())
            .unwrap_or(label);
        let url = e
            .get("sources")
            .and_then(|s| s.as_array())
            .and_then(|s| s.first())
            .and_then(|s| s.get("url"))
            .cloned()
            .unwrap_or(Value::Null);
        out.push(MapEvent {
            key: id.to_string(),
            name: title.clone(),
            lat,
            lon,
            observed_at,
            country: None,
            props: json!({
                "title": title,
                "category": category,
                "magnitude": g.get("magnitudeValue").cloned().unwrap_or(Value::Null),
                "magnitude_unit": g.get("magnitudeUnit").cloned().unwrap_or(Value::Null),
                "url": url,
                "source": "NASA EONET",
            }),
        });
    }
    Ok(out)
}

pub async fn fetch(
    client: reqwest::Client,
    category: &'static str,
    label: &'static str,
) -> Result<Vec<MapEvent>, LayerError> {
    parse(
        &get_text(&client, &format!("{BASE}{category}")).await?,
        label,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_latest_point_geometry_and_carries_magnitude() {
        let body = r#"{"events":[
          {"id":"EONET_1","title":"Hurricane Test","categories":[{"title":"Severe Storms"}],"sources":[{"url":"https://x"}],
           "geometry":[{"date":"2026-09-20T00:00:00Z","type":"Point","coordinates":[-60,15],"magnitudeValue":65,"magnitudeUnit":"kts"},
                       {"date":"2026-09-21T00:00:00Z","type":"Point","coordinates":[-62,17],"magnitudeValue":80,"magnitudeUnit":"kts"}]},
          {"id":"EONET_2","title":"No points","geometry":[{"type":"Polygon","coordinates":[]}]}
        ]}"#;
        let out = parse(body, "Severe storm").unwrap();
        assert_eq!(out.len(), 1);
        let e = &out[0];
        assert_eq!(e.key, "EONET_1");
        assert_eq!((e.lon, e.lat), (-62.0, 17.0));
        assert_eq!(e.observed_at, 1_789_948_800);
        assert_eq!(e.props["magnitude"], 80);
        assert_eq!(e.props["magnitude_unit"], "kts");
        assert_eq!(e.props["category"], "Severe Storms");
        assert_eq!(e.props["url"], "https://x");
        assert!(parse(r#"{"x":1}"#, "v").is_err());
    }
}
