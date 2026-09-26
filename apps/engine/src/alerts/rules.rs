//! What fires an alert (spec 0019 AC-23 to AC-25), pure: a watched market's chance
//! crossing a line, a place inside a watch area, the text of each alert, and the
//! inbox channel token. The engine's loop (alerts::run) reads the rows and delivers.
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;

/// The lines a chance crossed between two readings (bps): "above" when it rose to
/// or past `above`, "below" when it fell to or under `below`.
pub fn crossings(
    last: Option<i32>,
    now: i32,
    above: Option<i32>,
    below: Option<i32>,
) -> Vec<(&'static str, i32)> {
    let Some(last) = last else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(a) = above {
        if last < a && now >= a {
            out.push(("above", a));
        }
    }
    if let Some(b) = below {
        if last > b && now <= b {
            out.push(("below", b));
        }
    }
    out
}

/// A watch area: a rectangle (west, south, east, north) or a circle (center, km).
#[derive(Debug, Clone, PartialEq)]
pub enum Area {
    Rect([f64; 4]),
    Circle { lon: f64, lat: f64, km: f64 },
}

impl Area {
    /// From the stored shape: `{"kind":"rect","bbox":[w,s,e,n]}` or
    /// `{"kind":"circle","center":[lon,lat],"radius_km":r}`.
    pub fn from_json(v: &Value) -> Option<Self> {
        let nums = |k: &str| -> Option<Vec<f64>> {
            v.get(k)?.as_array()?.iter().map(Value::as_f64).collect()
        };
        match v.get("kind")?.as_str()? {
            "rect" => {
                let b = nums("bbox")?;
                (b.len() == 4).then(|| Area::Rect([b[0], b[1], b[2], b[3]]))
            }
            "circle" => {
                let c = nums("center")?;
                let km = v.get("radius_km")?.as_f64()?;
                (c.len() == 2 && km > 0.0 && km <= 2_000.0).then(|| Area::Circle {
                    lon: c[0],
                    lat: c[1],
                    km,
                })
            }
            _ => None,
        }
    }

    pub fn contains(&self, lat: f64, lon: f64) -> bool {
        match *self {
            Area::Rect([w, s, e, n]) => {
                lat >= s
                    && lat <= n
                    && if w <= e {
                        lon >= w && lon <= e
                    } else {
                        lon >= w || lon <= e
                    }
            }
            Area::Circle {
                lon: clon,
                lat: clat,
                km,
            } => km_between(clat, clon, lat, lon) <= km,
        }
    }
}

fn km_between(a_lat: f64, a_lon: f64, b_lat: f64, b_lon: f64) -> f64 {
    let r = std::f64::consts::PI / 180.0;
    let h = ((b_lat - a_lat) * r / 2.0).sin().powi(2)
        + (a_lat * r).cos() * (b_lat * r).cos() * ((b_lon - a_lon) * r / 2.0).sin().powi(2);
    12_742.0 * h.sqrt().min(1.0).asin()
}

/// The layers a watch area may follow: events worth an alert (not moving traffic).
pub const AREA_LAYERS: [&str; 12] = [
    "quakes",
    "conflict",
    "fires",
    "disasters",
    "cyclones",
    "volcanoes",
    "storms",
    "outbreaks",
    "ground_stops",
    "gps_jam",
    "launches",
    "sanctions",
];

/// "3 quakes and 1 conflict event" from counts per layer.
pub fn area_summary(counts: &[(String, i64)]) -> String {
    let word = |layer: &str, n: i64| -> String {
        let (one, many) = match layer {
            "quakes" => ("quake", "quakes"),
            "conflict" => ("conflict event", "conflict events"),
            "fires" => ("fire", "fires"),
            "disasters" => ("disaster alert", "disaster alerts"),
            "cyclones" => ("tropical cyclone", "tropical cyclones"),
            "volcanoes" => ("volcano", "volcanoes"),
            "storms" => ("severe storm", "severe storms"),
            "outbreaks" => ("outbreak report", "outbreak reports"),
            "ground_stops" => ("airport alert", "airport alerts"),
            "gps_jam" => ("GPS interference cell", "GPS interference cells"),
            "launches" => ("launch", "launches"),
            "sanctions" => ("sanctions action", "sanctions actions"),
            _ => ("event", "events"),
        };
        format!("{n} {}", if n == 1 { one } else { many })
    };
    let parts: Vec<String> = counts
        .iter()
        .filter(|(_, n)| *n > 0)
        .map(|(l, n)| word(l, *n))
        .collect();
    match parts.len() {
        0 => String::new(),
        1 => parts[0].clone(),
        _ => format!(
            "{} and {}",
            parts[..parts.len() - 1].join(", "),
            parts[parts.len() - 1]
        ),
    }
}

/// The inbox channel of a user: an HMAC of the user id under the shared engine
/// secret, so only the signed in web session (which computes the same) knows it.
pub fn inbox_token(secret: &str, user_id: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("any key length");
    mac.update(b"inbox:");
    mac.update(user_id.as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .take(16)
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// "62 %" of a chance in bps.
pub fn pct(bps: i32) -> String {
    format!("{} %", (bps as f64 / 100.0).round())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_chance_crosses_its_lines_once() {
        assert_eq!(
            crossings(Some(4_800), 5_200, Some(5_000), None),
            vec![("above", 5_000)]
        );
        assert!(crossings(Some(5_100), 5_300, Some(5_000), None).is_empty()); // already above
        assert_eq!(
            crossings(Some(3_100), 2_900, Some(8_000), Some(3_000)),
            vec![("below", 3_000)]
        );
        assert!(crossings(None, 9_000, Some(5_000), None).is_empty()); // the first reading only arms it
    }

    #[test]
    fn areas_hold_points_as_drawn() {
        let rect = Area::from_json(&json!({ "kind": "rect", "bbox": [20, 44, 40, 53] })).unwrap();
        assert!(rect.contains(50.45, 30.52)); // Kyiv
        assert!(!rect.contains(52.52, 13.40)); // Berlin
        let wrap = Area::Rect([170.0, -50.0, -170.0, -30.0]);
        assert!(wrap.contains(-40.0, 175.0) && wrap.contains(-40.0, -175.0));
        let circle = Area::from_json(
            &json!({ "kind": "circle", "center": [13.40, 52.52], "radius_km": 300 }),
        )
        .unwrap();
        assert!(circle.contains(53.55, 9.99)); // Hamburg, 255 km
        assert!(!circle.contains(48.14, 11.58)); // Munich, 504 km
        assert!(
            Area::from_json(&json!({ "kind": "circle", "center": [0, 0], "radius_km": 5000 }))
                .is_none()
        );
        assert!(Area::from_json(&json!({ "kind": "polygon" })).is_none());
    }

    #[test]
    fn summarises_new_events_in_words() {
        let c = |l: &str, n| (l.to_string(), n);
        assert_eq!(
            area_summary(&[c("quakes", 3), c("conflict", 1)]),
            "3 quakes and 1 conflict event"
        );
        assert_eq!(
            area_summary(&[c("fires", 2), c("disasters", 1), c("launches", 1)]),
            "2 fires, 1 disaster alert and 1 launch"
        );
        assert_eq!(area_summary(&[c("quakes", 0)]), "");
    }

    #[test]
    fn the_inbox_token_is_stable_and_secret_bound() {
        let a = inbox_token("s3cret", "did:privy:abc");
        assert_eq!(a.len(), 32);
        // The same vector as apps/web/features/alerts/token.test.ts.
        assert_eq!(a, "208dcac99430a770a92ac5a43afda981");
        assert_eq!(a, inbox_token("s3cret", "did:privy:abc"));
        assert_ne!(a, inbox_token("other", "did:privy:abc"));
        assert_ne!(a, inbox_token("s3cret", "did:privy:abd"));
    }
}
