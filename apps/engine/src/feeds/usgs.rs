//! USGS earthquake adapter (spec 0006 AC-1), keyless FDSN GeoJSON. The query is
//! the FDSN filter (e.g. "minmagnitude=5&starttime=2026-01-01"); the reading is
//! the count of matching quakes, the value a "count of quakes >= M" market binds
//! to. A max magnitude parser is provided for magnitude-threshold markets.
use async_trait::async_trait;
use serde_json::Value;

use super::{observed_at, FeedAdapter, FeedError, FeedReading};

const DEFAULT_BASE: &str = "https://earthquake.usgs.gov/fdsnws/event/1/query";

pub struct UsgsAdapter {
    base_url: String,
    client: reqwest::Client,
}

impl UsgsAdapter {
    pub fn new() -> Self {
        Self {
            base_url: DEFAULT_BASE.into(),
            client: crate::layers::http(),
        }
    }
    pub fn with_base(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            client: crate::layers::http(),
        }
    }
}

impl Default for UsgsAdapter {
    fn default() -> Self {
        Self::new()
    }
}

pub fn parse_quake_count(body: &str) -> Result<i64, FeedError> {
    let v: Value = serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let features = v
        .get("features")
        .and_then(|f| f.as_array())
        .ok_or(FeedError::NoData)?;
    Ok(features.len() as i64)
}

/// Largest magnitude in the response, in e6 (so 6.7 -> 6_700_000); 0 if none.
pub fn parse_max_magnitude_e6(body: &str) -> Result<i64, FeedError> {
    let v: Value = serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let features = v
        .get("features")
        .and_then(|f| f.as_array())
        .ok_or(FeedError::NoData)?;
    let max = features
        .iter()
        .filter_map(|f| {
            f.get("properties")
                .and_then(|p| p.get("mag"))
                .and_then(|m| m.as_f64())
        })
        .fold(f64::MIN, f64::max);
    Ok(if max == f64::MIN {
        0
    } else {
        (max * 1_000_000.0).round() as i64
    })
}

#[async_trait]
impl FeedAdapter for UsgsAdapter {
    fn source_id(&self) -> &str {
        "usgs"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let url = format!("{}?format=geojson&{}", self.base_url, query);
        let resp = self
            .client
            .get(&url)
            .send()
            .await
            .map_err(|e| FeedError::Http(e.without_url().to_string()))?;
        if !resp.status().is_success() {
            return Err(FeedError::Http(format!("status {}", resp.status())));
        }
        let body = resp
            .text()
            .await
            .map_err(|e| FeedError::Http(e.without_url().to_string()))?;
        Ok(FeedReading {
            value: parse_quake_count(&body)?,
            observed_at: observed_at(self.as_of(query)),
        })
    }

    /// A count over [starttime, endtime] is fixed once endtime has passed.
    fn as_of(&self, query: &str) -> Option<i64> {
        query
            .split('&')
            .find_map(|kv| kv.strip_prefix("endtime="))
            .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
            .map(|t| t.timestamp())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_closed_window_is_anchored_at_its_end() {
        let a = UsgsAdapter::new();
        assert_eq!(
            a.as_of("minmagnitude=5.0&starttime=2026-09-23T08:00:00Z&endtime=2026-09-24T08:00:00Z"),
            Some(1_790_236_800)
        );
        assert_eq!(
            a.as_of("minmagnitude=5.0&starttime=2026-09-23T08:00:00Z"),
            None
        );
    }

    const SAMPLE: &str = r#"{"type":"FeatureCollection","features":[
        {"properties":{"mag":6.7}},
        {"properties":{"mag":5.1}},
        {"properties":{"mag":4.9}}
    ]}"#;

    #[test]
    fn counts_quakes_and_finds_max_magnitude() {
        assert_eq!(parse_quake_count(SAMPLE).unwrap(), 3);
        assert_eq!(parse_max_magnitude_e6(SAMPLE).unwrap(), 6_700_000);
        assert_eq!(parse_quake_count(r#"{"features":[]}"#).unwrap(), 0);
        assert_eq!(parse_max_magnitude_e6(r#"{"features":[]}"#).unwrap(), 0);
    }
}
