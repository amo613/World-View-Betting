//! NOAA SWPC space weather (keyless, spec 0019 AC-4): the auroral oval from the
//! OVATION forecast grid plus the planetary Kp index, every 15 minutes, as the
//! `aurora` layer. The 1 degree grid is thinned to a 3 degree grid and to cells
//! with at least a 10 % aurora chance, so the oval stays a few hundred points; each
//! point carries the latest Kp and its NOAA G scale. Key = the cell; the grid is
//! the whole current set, so cells that fall under the floor are pruned.
use serde_json::{json, Value};

use super::{get_text, LayerError, MapEvent};

const OVATION: &str = "https://services.swpc.noaa.gov/json/ovation_aurora_latest.json";
const KP: &str = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json";
/// The lowest aurora chance (percent) a cell needs to be drawn.
const MIN_CHANCE: i64 = 10;
/// The grid step in degrees the 1 degree forecast is thinned to.
const STEP: i64 = 3;

/// The NOAA G scale of a planetary Kp (G1 at Kp 5 up to G5 at Kp 9).
pub fn g_scale(kp: f64) -> &'static str {
    match kp.floor() as i64 {
        k if k >= 9 => "G5 extreme storm",
        8 => "G4 severe storm",
        7 => "G3 strong storm",
        6 => "G2 moderate storm",
        5 => "G1 minor storm",
        4 => "active",
        _ => "quiet",
    }
}

fn unix(s: &str) -> Option<i64> {
    let s = s.trim_end_matches('Z');
    chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S")
        .ok()
        .map(|t| t.and_utc().timestamp())
}

/// The newest Kp and its time. SWPC serves rows as objects (`time_tag`, `Kp`);
/// the older shape was a header row followed by string arrays, read too.
pub fn latest_kp(body: &str) -> Result<(f64, i64), LayerError> {
    let v: Value = serde_json::from_str(body).map_err(|e| LayerError::Parse(e.to_string()))?;
    let rows = v
        .as_array()
        .ok_or_else(|| LayerError::Parse("kp: not a list".into()))?;
    rows.iter()
        .rev()
        .find_map(|r| {
            let (time, kp) = match r {
                Value::Object(o) => (o.get("time_tag")?.as_str()?, o.get("Kp")?.as_f64()?),
                Value::Array(a) => (a.first()?.as_str()?, a.get(1)?.as_str()?.parse().ok()?),
                _ => return None,
            };
            Some((kp, unix(&time.replace(' ', "T").replace(".000", ""))?))
        })
        .ok_or_else(|| LayerError::Parse("kp: no reading".into()))
}

/// The thinned auroral oval as points, each carrying the latest Kp.
pub fn parse(body: &str, kp: f64, kp_at: i64) -> Result<Vec<MapEvent>, LayerError> {
    let v: Value = serde_json::from_str(body).map_err(|e| LayerError::Parse(e.to_string()))?;
    let cells = v
        .get("coordinates")
        .and_then(Value::as_array)
        .ok_or_else(|| LayerError::Parse("ovation: no coordinates".into()))?;
    let observed_at = v
        .get("Observation Time")
        .and_then(Value::as_str)
        .and_then(unix)
        .unwrap_or(kp_at);
    let forecast_for = v.get("Forecast Time").cloned().unwrap_or(Value::Null);
    let scale = g_scale(kp);
    let mut out = Vec::new();
    for c in cells {
        let (Some(lon), Some(lat), Some(chance)) = (
            c.get(0).and_then(Value::as_i64),
            c.get(1).and_then(Value::as_i64),
            c.get(2).and_then(Value::as_i64),
        ) else {
            continue;
        };
        if chance < MIN_CHANCE || lon % STEP != 0 || lat % STEP != 0 {
            continue;
        }
        let lon = if lon > 180 { lon - 360 } else { lon };
        out.push(MapEvent {
            key: format!("aurora:{lon}:{lat}"),
            name: format!("Aurora chance {chance}%"),
            lat: lat as f64,
            lon: lon as f64,
            observed_at,
            // The oval lies over oceans and ice sheets; the runner tags land cells.
            country: None,
            props: json!({
                "aurora_pct": chance,
                "kp": kp,
                "g_scale": scale,
                "kp_at": kp_at,
                "forecast_for": forecast_for,
                "hemisphere": if lat >= 0 { "north" } else { "south" },
                "source": "NOAA SWPC",
            }),
        });
    }
    Ok(out)
}

pub async fn fetch(client: reqwest::Client) -> Result<Vec<MapEvent>, LayerError> {
    let (kp, kp_at) = latest_kp(&get_text(&client, KP).await?)?;
    parse(&get_text(&client, OVATION).await?, kp, kp_at)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_g_scale_follows_the_kp() {
        assert_eq!(g_scale(2.33), "quiet");
        assert_eq!(g_scale(4.67), "active");
        assert_eq!(g_scale(5.0), "G1 minor storm");
        assert_eq!(g_scale(7.33), "G3 strong storm");
        assert_eq!(g_scale(9.0), "G5 extreme storm");
    }

    #[test]
    fn reads_the_newest_kp_in_both_shapes() {
        let objects = r#"[{"time_tag":"2026-09-26T03:00:00","Kp":2.33},{"time_tag":"2026-09-26T06:00:00","Kp":5.67}]"#;
        assert_eq!(latest_kp(objects).unwrap(), (5.67, 1_790_402_400));
        let arrays = r#"[["time_tag","Kp","a_running","station_count"],["2026-09-26 06:00:00.000","5.67","9","8"]]"#;
        assert_eq!(latest_kp(arrays).unwrap(), (5.67, 1_790_402_400));
        assert!(latest_kp("[]").is_err());
    }

    #[test]
    fn thins_the_oval_to_a_three_degree_grid_above_the_floor() {
        let body = r#"{"Observation Time":"2026-09-26T09:54:00Z","Forecast Time":"2026-09-26T10:53:00Z",
          "coordinates":[[0,66,25],[1,66,40],[0,67,40],[3,63,9],[357,-66,12],[180,69,10]]}"#;
        let out = parse(body, 5.33, 1).unwrap();
        let keys: Vec<&str> = out.iter().map(|e| e.key.as_str()).collect();
        assert_eq!(keys, ["aurora:0:66", "aurora:-3:-66", "aurora:180:69"]);
        let e = &out[0];
        assert_eq!(e.observed_at, 1_790_416_440);
        assert_eq!(e.props["aurora_pct"], 25);
        assert_eq!(e.props["g_scale"], "G1 minor storm");
        assert_eq!(out[1].props["hemisphere"], "south");
    }
}
