//! The flight count of a `flights` market (spec 0017 "Flight median"): at resolution
//! adsb.lol, adsb.fi and OpenSky are asked at the same moment, keyless. Each counts the
//! airborne aircraft (not on the ground, position at most 60 seconds old) inside the
//! market's circle by haversine distance, and the reading is the median of the sources
//! that answered; with exactly two it is their mean, rounded down; with fewer than two
//! the spec 0007 ladder retries. The query is "lat,lon,radius" (nautical miles).
use async_trait::async_trait;
use serde_json::Value;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

/// A position older than this does not count.
pub const MAX_POSITION_AGE_SECS: f64 = 60.0;
const EARTH_RADIUS_NM: f64 = 3_440.065;

/// The market's circle.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Circle {
    pub lat: f64,
    pub lon: f64,
    pub radius_nm: f64,
}

/// "lat,lon,radius" with the radius in nautical miles.
pub fn parse_query(query: &str) -> Result<Circle, FeedError> {
    let bad = || FeedError::Parse(format!("invalid query, expected lat,lon,radius: {query}"));
    let parts: Vec<f64> = query
        .split(',')
        .map(|p| p.trim().parse::<f64>())
        .collect::<Result<_, _>>()
        .map_err(|_| bad())?;
    match parts[..] {
        [lat, lon, radius_nm]
            if (-90.0..=90.0).contains(&lat)
                && (-180.0..=180.0).contains(&lon)
                && radius_nm > 0.0
                && radius_nm <= 250.0 =>
        {
            Ok(Circle {
                lat,
                lon,
                radius_nm,
            })
        }
        _ => Err(bad()),
    }
}

/// Great circle distance in nautical miles.
pub fn distance_nm(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let (dp, dl) = ((lat2 - lat1).to_radians(), (lon2 - lon1).to_radians());
    let a = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    2.0 * EARTH_RADIUS_NM * a.sqrt().asin()
}

/// The box around the circle OpenSky is asked for (it answers boxes, not circles).
pub fn bbox(c: Circle) -> (f64, f64, f64, f64) {
    let dlat = c.radius_nm / 60.0;
    let dlon = dlat / c.lat.to_radians().cos().max(0.01);
    (c.lat - dlat, c.lon - dlon, c.lat + dlat, c.lon + dlon)
}

/// adsb.lol (`ac`) and adsb.fi (`aircraft`): airborne, fresh and inside the circle.
pub fn count_readsb(body: &str, list: &str, c: Circle) -> Result<i64, FeedError> {
    let v: Value = serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let aircraft = v
        .get(list)
        .and_then(Value::as_array)
        .ok_or(FeedError::NoData)?;
    Ok(aircraft
        .iter()
        .filter(|a| a.get("alt_baro").and_then(Value::as_str) != Some("ground"))
        .filter(|a| {
            a.get("seen_pos")
                .and_then(Value::as_f64)
                .is_some_and(|s| s <= MAX_POSITION_AGE_SECS)
        })
        .filter(|a| {
            match (
                a.get("lat").and_then(Value::as_f64),
                a.get("lon").and_then(Value::as_f64),
            ) {
                (Some(lat), Some(lon)) => distance_nm(c.lat, c.lon, lat, lon) <= c.radius_nm,
                _ => false,
            }
        })
        .count() as i64)
}

/// OpenSky state vectors: [.., 3 time_position, .., 5 lon, 6 lat, .., 8 on_ground, ..].
pub fn count_opensky(body: &str, c: Circle) -> Result<i64, FeedError> {
    let v: Value = serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let time = v
        .get("time")
        .and_then(Value::as_f64)
        .ok_or(FeedError::NoData)?;
    // No aircraft in the box: OpenSky answers `"states": null`.
    let Some(states) = v.get("states").and_then(Value::as_array) else {
        return Ok(0);
    };
    Ok(states
        .iter()
        .filter_map(Value::as_array)
        .filter(|s| s.get(8).and_then(Value::as_bool) == Some(false))
        .filter(|s| {
            s.get(3)
                .and_then(Value::as_f64)
                .is_some_and(|t| time - t <= MAX_POSITION_AGE_SECS)
        })
        .filter(|s| {
            match (
                s.get(6).and_then(Value::as_f64),
                s.get(5).and_then(Value::as_f64),
            ) {
                (Some(lat), Some(lon)) => distance_nm(c.lat, c.lon, lat, lon) <= c.radius_nm,
                _ => false,
            }
        })
        .count() as i64)
}

/// The median of the sources that answered: the middle of three, the mean of two
/// rounded down; None with fewer than two.
pub fn median(counts: &[i64]) -> Option<i64> {
    let mut v = counts.to_vec();
    v.sort_unstable();
    match v.len() {
        0 | 1 => None,
        2 => Some((v[0] + v[1]).div_euclid(2)),
        n if n % 2 == 1 => Some(v[n / 2]),
        n => Some((v[n / 2 - 1] + v[n / 2]).div_euclid(2)),
    }
}

pub struct FlightsMedian {
    client: reqwest::Client,
    /// OpenSky's `x-rate-limit-remaining` of the last answer (the probe prints it).
    pub opensky_remaining: std::sync::Mutex<Option<String>>,
}

impl FlightsMedian {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
            opensky_remaining: std::sync::Mutex::new(None),
        }
    }

    async fn body(&self, url: &str) -> Result<String, FeedError> {
        let resp = self
            .client
            .get(url)
            .timeout(std::time::Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| FeedError::Http(e.without_url().to_string()))?;
        if let Some(left) = resp
            .headers()
            .get("x-rate-limit-remaining")
            .and_then(|v| v.to_str().ok())
        {
            if let Ok(mut l) = self.opensky_remaining.lock() {
                *l = Some(left.to_string());
            }
        }
        if !resp.status().is_success() {
            return Err(FeedError::Http(format!("status {}", resp.status())));
        }
        resp.text()
            .await
            .map_err(|e| FeedError::Http(e.without_url().to_string()))
    }

    /// The three sources' counts for a circle, asked at the same moment.
    pub async fn counts(&self, query: &str) -> Result<[Result<i64, FeedError>; 3], FeedError> {
        let c = parse_query(query)?;
        let (lol, fi, sky) = tokio::join!(self.adsb_lol(c), self.adsb_fi(c), self.opensky(c));
        Ok([lol, fi, sky])
    }

    async fn adsb_lol(&self, c: Circle) -> Result<i64, FeedError> {
        // The map layer calls adsb.lol too: wait for this engine's turn (crate::adsb_gate).
        crate::adsb_gate::wait_turn().await;
        let r = self
            .body(&format!(
                "https://api.adsb.lol/v2/lat/{}/lon/{}/dist/{}",
                c.lat, c.lon, c.radius_nm
            ))
            .await;
        if matches!(&r, Err(FeedError::Http(s)) if s.contains("429") || s.contains("420") || s.contains("503"))
        {
            crate::adsb_gate::throttled();
        }
        count_readsb(&r?, "ac", c)
    }

    async fn adsb_fi(&self, c: Circle) -> Result<i64, FeedError> {
        count_readsb(
            &self
                .body(&format!(
                    "https://opendata.adsb.fi/api/v2/lat/{}/lon/{}/dist/{}",
                    c.lat, c.lon, c.radius_nm
                ))
                .await?,
            "aircraft",
            c,
        )
    }

    async fn opensky(&self, c: Circle) -> Result<i64, FeedError> {
        let (lamin, lomin, lamax, lomax) = bbox(c);
        let url = format!("https://opensky-network.org/api/states/all?lamin={lamin:.4}&lomin={lomin:.4}&lamax={lamax:.4}&lomax={lomax:.4}");
        count_opensky(&self.body(&url).await?, c)
    }
}

impl Default for FlightsMedian {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl FeedAdapter for FlightsMedian {
    fn source_id(&self) -> &str {
        "adsb"
    }

    /// One reading: the median of three sources is the guard.
    fn readings(&self, _samples: usize) -> usize {
        1
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let [lol, fi, sky] = self.counts(query).await?;
        let answered: Vec<i64> = [&lol, &fi, &sky]
            .into_iter()
            .filter_map(|r| r.as_ref().ok().copied())
            .collect();
        match median(&answered) {
            Some(value) => {
                tracing::info!(query, adsb_lol = ?lol.as_ref().ok(), adsb_fi = ?fi.as_ref().ok(), opensky = ?sky.as_ref().ok(), value, "flights: median of the sources");
                Ok(FeedReading {
                    value,
                    observed_at: now_secs(),
                })
            }
            None => Err(FeedError::Http(format!(
                "fewer than two flight sources answered (adsb.lol: {}, adsb.fi: {}, OpenSky: {})",
                show(&lol),
                show(&fi),
                show(&sky)
            ))),
        }
    }
}

fn show(r: &Result<i64, FeedError>) -> String {
    match r {
        Ok(n) => n.to_string(),
        Err(e) => e.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FRA: Circle = Circle {
        lat: 50.03,
        lon: 8.57,
        radius_nm: 25.0,
    };

    fn fixture(name: &str) -> String {
        std::fs::read_to_string(format!(
            "{}/../../tests/fixtures/flights/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    #[test]
    fn the_saved_answers_count_the_same_night_sky() {
        // Frankfurt, 25 nm, 2026-09-24 22:47 UTC: 6, 6 and 5 aircraft; the median is 6.
        let lol = count_readsb(&fixture("adsb_lol_fra25.json"), "ac", FRA).unwrap();
        let fi = count_readsb(&fixture("adsb_fi_fra25.json"), "aircraft", FRA).unwrap();
        let sky = count_opensky(&fixture("opensky_fra25.json"), FRA).unwrap();
        assert_eq!((lol, fi, sky), (6, 6, 5));
        assert_eq!(median(&[lol, fi, sky]), Some(6));
        // adsb.fi names its list `aircraft`, not `ac`.
        assert!(matches!(
            count_readsb(&fixture("adsb_fi_fra25.json"), "ac", FRA),
            Err(FeedError::NoData)
        ));
    }

    #[test]
    fn only_airborne_fresh_aircraft_inside_the_circle_count() {
        let body = r#"{"ac":[
            {"hex":"a","lat":50.05,"lon":8.60,"alt_baro":3000,"seen_pos":1.2},
            {"hex":"b","lat":50.04,"lon":8.58,"alt_baro":"ground","seen_pos":0.5},
            {"hex":"c","lat":50.06,"lon":8.61,"alt_baro":12000,"seen_pos":75.0},
            {"hex":"d","lat":51.00,"lon":8.57,"alt_baro":36000,"seen_pos":2.0},
            {"hex":"e","alt_baro":36000,"seen":1.0},
            {"hex":"f","lat":50.40,"lon":8.57,"alt_baro":5000,"seen_pos":60.0}
        ]}"#;
        // a counts; b is on the ground, c is stale, d is 58 nm away, e has no position;
        // f is 22.2 nm north with a position exactly 60 s old: it counts.
        assert_eq!(count_readsb(body, "ac", FRA).unwrap(), 2);
    }

    #[test]
    fn opensky_counts_by_the_same_rule_and_an_empty_box_is_zero() {
        let body = r#"{"time":1000,"states":[
            ["a","X",null,995,995,8.60,50.05,1000,false,0,0,0,null,0,null,false,0],
            ["b","X",null,995,995,8.58,50.04,0,true,0,0,0,null,0,null,false,0],
            ["c","X",null,900,995,8.61,50.06,1000,false,0,0,0,null,0,null,false,0],
            ["d","X",null,995,995,9.20,50.44,1000,false,0,0,0,null,0,null,false,0],
            ["e","X",null,null,995,null,null,null,false,0,0,0,null,0,null,false,0]
        ]}"#;
        // d sits in the box's corner but 34 nm from the centre.
        assert_eq!(count_opensky(body, FRA).unwrap(), 1);
        assert_eq!(
            count_opensky(r#"{"time":1000,"states":null}"#, FRA).unwrap(),
            0
        );
        assert!(count_opensky("oops", FRA).is_err());
    }

    #[test]
    fn the_median_of_three_two_or_fewer() {
        assert_eq!(median(&[240, 239, 224]), Some(239));
        assert_eq!(median(&[241, 224]), Some(232)); // the mean, rounded down
        assert_eq!(median(&[5, 6]), Some(5));
        assert_eq!(median(&[7]), None);
        assert_eq!(median(&[]), None);
    }

    #[test]
    fn the_query_is_a_circle_in_nautical_miles() {
        assert_eq!(parse_query("50.03, 8.57, 25").unwrap(), FRA);
        for bad in [
            "50.03,8.57",
            "a,b,c",
            "95,0,10",
            "0,0,0",
            "0,0,300",
            "1,2,3,4",
        ] {
            assert!(parse_query(bad).is_err(), "{bad}");
        }
        let (lamin, lomin, lamax, lomax) = bbox(FRA);
        assert!((lamax - lamin - 50.0 / 60.0).abs() < 1e-9);
        assert!(lomax - lomin > lamax - lamin); // longitude degrees are shorter at 50 N
                                                // One OpenSky credit covers up to 25 square degrees.
        assert!((lamax - lamin) * (lomax - lomin) < 25.0);
        assert!((distance_nm(50.0, 8.0, 51.0, 8.0) - 60.04).abs() < 0.1);
    }
}
