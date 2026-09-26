//! GDACS current disaster alerts (keyless, spec 0019 AC-4): earthquakes, tropical
//! cyclones, floods, volcanoes, droughts and wildfires with their green, orange or
//! red alert, every 15 minutes, as the `disasters` layer (GDACS used to arrive only
//! as news items). Key = event type plus GDACS event id; the list is the whole
//! current set, so an event GDACS closes is pruned. Pure parse, tested.
use serde_json::{json, Value};

use super::{get_text, LayerError, MapEvent};

const URL: &str = "https://www.gdacs.org/gdacsapi/api/events/geteventlist/EVENTS4APP";

/// GDACS's event type code in words.
pub fn event_name(code: &str) -> &'static str {
    match code {
        "EQ" => "Earthquake",
        "TC" => "Tropical cyclone",
        "FL" => "Flood",
        "VO" => "Volcano",
        "DR" => "Drought",
        "WF" => "Wildfire",
        "TS" => "Tsunami",
        _ => "Disaster",
    }
}

/// GDACS writes naive UTC times ("2026-09-26T09:10:31").
fn unix(s: &str) -> Option<i64> {
    chrono::NaiveDateTime::parse_from_str(s.trim_end_matches('Z'), "%Y-%m-%dT%H:%M:%S")
        .ok()
        .map(|t| t.and_utc().timestamp())
}

pub fn parse(body: &str) -> Result<Vec<MapEvent>, LayerError> {
    let v: Value = serde_json::from_str(body).map_err(|e| LayerError::Parse(e.to_string()))?;
    let features = v
        .get("features")
        .and_then(Value::as_array)
        .ok_or_else(|| LayerError::Parse("no features".into()))?;
    let now = chrono::Utc::now().timestamp();
    let mut out = Vec::new();
    for f in features {
        let p = f.get("properties").unwrap_or(&Value::Null);
        if p.get("iscurrent").and_then(Value::as_str) == Some("false") {
            continue;
        }
        let coords = f.pointer("/geometry/coordinates").and_then(Value::as_array);
        let (Some(code), Some(id), Some(lon), Some(lat)) = (
            p.get("eventtype").and_then(Value::as_str),
            p.get("eventid").and_then(Value::as_i64),
            coords.and_then(|c| c.first()).and_then(Value::as_f64),
            coords.and_then(|c| c.get(1)).and_then(Value::as_f64),
        ) else {
            continue;
        };
        let alert = p
            .get("alertlevel")
            .and_then(Value::as_str)
            .unwrap_or("Green")
            .to_lowercase();
        let str_of = |k: &str| p.get(k).and_then(Value::as_str).filter(|s| !s.is_empty());
        let name = str_of("name").unwrap_or(event_name(code));
        out.push(MapEvent {
            key: format!("{code}:{id}"),
            name: name.to_string(),
            lat,
            lon,
            observed_at: str_of("datemodified")
                .or(str_of("todate"))
                .and_then(unix)
                .unwrap_or(now),
            country: p
                .pointer("/affectedcountries/0/iso2")
                .and_then(Value::as_str)
                .filter(|c| c.len() == 2)
                .map(str::to_string),
            props: json!({
                "event": event_name(code),
                "alert": alert,
                "alert_score": p.get("alertscore").cloned().unwrap_or(Value::Null),
                "severity": p.pointer("/severitydata/severitytext").cloned().unwrap_or(Value::Null),
                "country": str_of("country"),
                "from": str_of("fromdate"),
                "to": str_of("todate"),
                "url": p.pointer("/url/report").cloned().unwrap_or(Value::Null),
                "source": "GDACS",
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
    fn reads_the_event_alert_and_country() {
        let body = r#"{"type":"FeatureCollection","features":[
          {"geometry":{"type":"Point","coordinates":[168.53,-21.18]},"properties":{"eventtype":"EQ","eventid":1568152,
           "name":"Earthquake in New Caledonia","alertlevel":"Orange","alertscore":2,"iscurrent":"true",
           "country":"New Caledonia","fromdate":"2026-09-26T09:10:31","todate":"2026-09-26T09:10:31",
           "datemodified":"2026-09-26T09:50:46","affectedcountries":[{"iso2":"NC","iso3":"NCL"}],
           "severitydata":{"severitytext":"Magnitude 4.8M, Depth:10km"},"url":{"report":"https://www.gdacs.org/report.aspx?eventid=1568152"}}},
          {"geometry":{"type":"Point","coordinates":[1,2]},"properties":{"eventtype":"FL","eventid":7,"iscurrent":"false"}},
          {"geometry":{"type":"Point","coordinates":[-23,17.6]},"properties":{"eventtype":"TC","eventid":1001328,"name":"",
           "alertlevel":"Green","affectedcountries":[]}}
        ]}"#;
        let out = parse(body).unwrap();
        assert_eq!(out.len(), 2);
        let eq = &out[0];
        assert_eq!(eq.key, "EQ:1568152");
        assert_eq!(eq.country.as_deref(), Some("NC"));
        assert_eq!(eq.observed_at, 1_790_416_246);
        assert_eq!(eq.props["alert"], "orange");
        assert_eq!(eq.props["event"], "Earthquake");
        assert_eq!(eq.props["severity"], "Magnitude 4.8M, Depth:10km");
        let tc = &out[1];
        assert_eq!(tc.name, "Tropical cyclone");
        assert_eq!(tc.country, None);
        assert_eq!(tc.props["alert"], "green");
    }
}
