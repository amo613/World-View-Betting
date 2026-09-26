//! Launch Library 2 (keyless, The Space Devs; spec 0019 AC-18 `launch`): the next
//! orbital launches at their pads as the `launches` layer, and the source for "does
//! this launch lift off by the deadline". A launch has lifted off once its status is
//! success, failure, partial failure or in flight. The free tier allows 15 calls an
//! hour: the layer reads every 30 minutes, a market once per check. Pure parsers.
use async_trait::async_trait;
use chrono::DateTime;
use serde_json::{json, Value};

use crate::feeds::{FeedAdapter, FeedError, FeedReading};
use crate::layers::{get_text, LayerError, MapEvent};

const BASE: &str = "https://ll.thespacedevs.com/2.3.0/launches/";

/// Status ids once the rocket has left the pad: 3 success, 4 failure, 6 in flight,
/// 7 partial failure.
pub fn lifted_off(status_id: i64) -> bool {
    matches!(status_id, 3 | 4 | 6 | 7)
}

fn ts(v: Option<&Value>) -> Option<i64> {
    DateTime::parse_from_rfc3339(v?.as_str()?)
        .ok()
        .map(|t| t.timestamp())
}

/// The `launches` layer from an upcoming list (mode=normal).
pub fn parse_upcoming(body: &str) -> Result<Vec<MapEvent>, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    let list = v
        .get("results")
        .and_then(Value::as_array)
        .ok_or("no results")?;
    Ok(list
        .iter()
        .filter_map(|l| {
            let pad = l.get("pad")?;
            let lat = pad.get("latitude").and_then(|x| {
                x.as_f64()
                    .or_else(|| x.as_str()?.parse().ok())
            })?;
            let lon = pad.get("longitude").and_then(|x| {
                x.as_f64()
                    .or_else(|| x.as_str()?.parse().ok())
            })?;
            let net = ts(l.get("net"))?;
            let status = l.get("status");
            Some(MapEvent {
                key: l.get("id")?.as_str()?.to_string(),
                name: l.get("name")?.as_str()?.to_string(),
                lat,
                lon,
                observed_at: net,
                country: pad
                    .pointer("/country/alpha_2_code")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                props: json!({
                    "launch_id": l.get("id"),
                    "provider": l.pointer("/launch_service_provider/name"),
                    "rocket": l.pointer("/rocket/configuration/full_name").or(l.pointer("/rocket/configuration/name")),
                    "mission": l.pointer("/mission/name"),
                    "orbit": l.pointer("/mission/orbit/name"),
                    "pad": pad.get("name"),
                    "net": l.get("net"),
                    "status": status.and_then(|s| s.get("name")),
                    "status_id": status.and_then(|s| s.get("id")),
                    "weather_go_pct": l.get("probability"),
                    "source": "Launch Library 2 (The Space Devs)",
                }),
            })
        })
        .collect())
}

/// Whether a launch lifted off by `deadline`: 1 when it left the pad at or before
/// it, else 0 (a scrub, a slip past the deadline, or still waiting).
pub fn lifted_by(body: &str, deadline: i64) -> Result<i64, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    let status = v
        .pointer("/status/id")
        .and_then(Value::as_i64)
        .ok_or("no status")?;
    let net = ts(v.get("net")).ok_or("no net")?;
    Ok(i64::from(lifted_off(status) && net <= deadline))
}

/// Parse `launch:<id>:<deadline unix>`.
pub fn parse_query(q: &str) -> Option<(String, i64)> {
    let (id, deadline) = q.trim().strip_prefix("launch:")?.rsplit_once(':')?;
    let ok = !id.is_empty() && id.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
    Some((id.to_string(), deadline.parse().ok()?)).filter(|_| ok)
}

pub async fn fetch_layer(client: reqwest::Client) -> Result<Vec<MapEvent>, LayerError> {
    let body = get_text(&client, &format!("{BASE}upcoming/?limit=30&mode=normal")).await?;
    parse_upcoming(&body).map_err(LayerError::Parse)
}

/// `launch`, query `launch:<id>:<deadline>`: 1 once it lifted off by the deadline.
pub struct Launches {
    client: reqwest::Client,
}

impl Launches {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
        }
    }
}

impl Default for Launches {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl FeedAdapter for Launches {
    fn source_id(&self) -> &str {
        "launch"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let (id, deadline) =
            parse_query(query).ok_or_else(|| FeedError::Parse(format!("bad query {query}")))?;
        let body = get_text(&self.client, &format!("{BASE}{id}/?mode=list"))
            .await
            .map_err(|e| FeedError::Http(e.to_string()))?;
        Ok(FeedReading {
            value: lifted_by(&body, deadline).map_err(FeedError::Parse)?,
            observed_at: crate::feeds::now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ONE: &str = r#"{"results":[{"id":"9e24bef7-c44b-4fdc-ba52-68545ce9457e","name":"Electron | StriX Launch 13",
      "net":"2026-09-26T00:39:00Z","status":{"id":1,"name":"Go for Launch"},"probability":80,
      "launch_service_provider":{"name":"Rocket Lab"},"rocket":{"configuration":{"full_name":"Electron"}},
      "mission":{"name":"StriX Launch 13","orbit":{"name":"Low Earth Orbit"}},
      "pad":{"name":"LC-1B","latitude":-39.262833,"longitude":"177.864469","country":{"alpha_2_code":"NZ"}}},
      {"id":"x","name":"No pad","net":"2026-09-27T00:00:00Z","status":{"id":2}}]}"#;

    #[test]
    fn places_upcoming_launches_at_their_pads() {
        let out = parse_upcoming(ONE).unwrap();
        assert_eq!(out.len(), 1);
        let e = &out[0];
        assert_eq!(
            (e.lat, e.lon, e.country.as_deref()),
            (-39.262833, 177.864469, Some("NZ"))
        );
        assert_eq!(e.observed_at, 1_790_383_140);
        assert_eq!(e.props["provider"], "Rocket Lab");
        assert_eq!(e.props["weather_go_pct"], 80);
    }

    #[test]
    fn a_launch_counts_once_it_left_the_pad_by_the_deadline() {
        let at =
            |status: i64, net: &str| format!(r#"{{"status":{{"id":{status}}},"net":"{net}"}}"#);
        let deadline = 1_790_400_000;
        assert_eq!(lifted_by(&at(3, "2026-09-26T00:39:00Z"), deadline), Ok(1));
        assert_eq!(lifted_by(&at(6, "2026-09-26T00:39:00Z"), deadline), Ok(1));
        // Go for launch, or a success after the deadline: No.
        assert_eq!(lifted_by(&at(1, "2026-09-26T00:39:00Z"), deadline), Ok(0));
        assert_eq!(lifted_by(&at(3, "2026-09-30T00:00:00Z"), deadline), Ok(0));
        assert!(lifted_by("{}", deadline).is_err());
    }

    #[test]
    fn reads_the_query() {
        assert_eq!(
            parse_query("launch:9e24bef7-c44b-4fdc-ba52-68545ce9457e:1790400000"),
            Some(("9e24bef7-c44b-4fdc-ba52-68545ce9457e".into(), 1_790_400_000))
        );
        assert_eq!(parse_query("launch:../x:1"), None);
        assert_eq!(parse_query("launch:abc"), None);
    }
}
