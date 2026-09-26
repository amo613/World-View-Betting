//! The temperature of a `weather` market (spec 0019 AC-19): Open-Meteo, MET Norway
//! and, inside the United States, the nearest NWS station are asked at the same
//! moment, keyless, and the reading is the median of the sources that answered:
//! with exactly two it is their mean, rounded down; with fewer than two there is no
//! reading and the ladder retries. One manipulated or broken sensor cannot decide a
//! market. Values are centi degrees Celsius (18.6 °C is 1860). Parsers are pure.
use async_trait::async_trait;
use serde_json::Value;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

const OPEN_METEO: &str = "https://api.open-meteo.com/v1/forecast";
const MET_NO: &str = "https://api.met.no/weatherapi/locationforecast/2.0/compact";
const NWS: &str = "https://api.weather.gov";

fn centi(c: f64) -> i64 {
    (c * 100.0).round() as i64
}

/// MET Norway's current air temperature: the first timeseries entry.
pub fn parse_met(body: &str) -> Option<i64> {
    let v: Value = serde_json::from_str(body).ok()?;
    v.pointer("/properties/timeseries/0/data/instant/details/air_temperature")?
        .as_f64()
        .map(centi)
}

/// The nearest station of an NWS points answer's station list (its first entry).
pub fn parse_nws_station(body: &str) -> Option<String> {
    let v: Value = serde_json::from_str(body).ok()?;
    v.pointer("/features/0/properties/stationIdentifier")?
        .as_str()
        .map(str::to_string)
}

/// An NWS station's latest observed temperature (null when the sensor is out).
pub fn parse_nws_obs(body: &str) -> Option<i64> {
    let v: Value = serde_json::from_str(body).ok()?;
    v.pointer("/properties/temperature/value")?
        .as_f64()
        .map(centi)
}

/// The median of the readings: the middle of three, the mean (rounded down) of two,
/// none below two.
pub fn median(mut values: Vec<i64>) -> Option<i64> {
    values.sort_unstable();
    match values.len() {
        0 | 1 => None,
        2 => Some((values[0] + values[1]).div_euclid(2)),
        n => Some(values[n / 2]),
    }
}

/// Parse `temp:<lat>,<lon>`.
pub fn parse_query(q: &str) -> Option<(f64, f64)> {
    let (a, b) = q.trim().strip_prefix("temp:")?.split_once(',')?;
    let (lat, lon): (f64, f64) = (a.trim().parse().ok()?, b.trim().parse().ok()?);
    (lat.abs() <= 90.0 && lon.abs() <= 180.0).then_some((lat, lon))
}

pub struct WeatherMedian {
    client: reqwest::Client,
}

impl WeatherMedian {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
        }
    }

    async fn text(&self, url: &str) -> Option<String> {
        let r = self.client.get(url).send().await.ok()?;
        r.status().is_success().then_some(())?;
        r.text().await.ok()
    }

    async fn open_meteo(&self, lat: f64, lon: f64) -> Option<i64> {
        let body = self
            .text(&format!(
                "{OPEN_METEO}?latitude={lat:.4}&longitude={lon:.4}&current=temperature_2m"
            ))
            .await?;
        super::open_meteo::parse_temp_centi_c(&body).ok()
    }

    async fn met_no(&self, lat: f64, lon: f64) -> Option<i64> {
        parse_met(
            &self
                .text(&format!("{MET_NO}?lat={lat:.4}&lon={lon:.4}"))
                .await?,
        )
    }

    /// NWS answers only inside the US (a 404 elsewhere): points, the nearest
    /// station, its latest observation.
    async fn nws(&self, lat: f64, lon: f64) -> Option<i64> {
        let points: Value = serde_json::from_str(
            &self
                .text(&format!("{NWS}/points/{lat:.4},{lon:.4}"))
                .await?,
        )
        .ok()?;
        let stations = points
            .pointer("/properties/observationStations")?
            .as_str()?;
        let station = parse_nws_station(&self.text(&format!("{stations}?limit=1")).await?)?;
        parse_nws_obs(
            &self
                .text(&format!("{NWS}/stations/{station}/observations/latest"))
                .await?,
        )
    }
}

impl Default for WeatherMedian {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl FeedAdapter for WeatherMedian {
    fn source_id(&self) -> &str {
        "weather"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let (lat, lon) =
            parse_query(query).ok_or_else(|| FeedError::Parse(format!("bad query {query}")))?;
        let (a, b, c) = tokio::join!(
            self.open_meteo(lat, lon),
            self.met_no(lat, lon),
            self.nws(lat, lon)
        );
        let value = median([a, b, c].into_iter().flatten().collect()).ok_or(FeedError::NoData)?;
        Ok(FeedReading {
            value,
            observed_at: now_secs(),
        })
    }

    /// One reading already reduces three sources.
    fn readings(&self, _samples: usize) -> usize {
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_median_needs_two_sources() {
        assert_eq!(median(vec![1_860, 1_910, 1_330]), Some(1_860));
        assert_eq!(median(vec![1_860, 1_911]), Some(1_885));
        assert_eq!(median(vec![-150, -101]), Some(-126)); // rounded down, below zero too
        assert_eq!(median(vec![1_860]), None);
        assert_eq!(median(vec![]), None);
    }

    #[test]
    fn reads_met_norway_and_nws() {
        let met = r#"{"properties":{"timeseries":[{"time":"2026-09-26T11:00:00Z","data":{"instant":{"details":{"air_temperature":18.6}}}}]}}"#;
        assert_eq!(parse_met(met), Some(1_860));
        let stations = r#"{"features":[{"properties":{"stationIdentifier":"KEWR"}}]}"#;
        assert_eq!(parse_nws_station(stations).as_deref(), Some("KEWR"));
        let obs = r#"{"properties":{"timestamp":"2026-09-26T09:51:00+00:00","temperature":{"unitCode":"wmoUnit:degC","value":13.3}}}"#;
        assert_eq!(parse_nws_obs(obs), Some(1_330));
        let out = r#"{"properties":{"temperature":{"value":null}}}"#;
        assert_eq!(parse_nws_obs(out), None);
    }

    #[test]
    fn reads_the_query() {
        assert_eq!(parse_query("temp:52.52,13.40"), Some((52.52, 13.4)));
        assert_eq!(parse_query("temp:95,13"), None);
        assert_eq!(parse_query("52.52,13.40"), None);
    }
}
