//! FRED (Federal Reserve Economic Data) series adapter (spec 0006), keyed. The
//! query is a FRED series id (e.g. "DGS10"); the reading is the latest
//! observation's value in e6. FRED marks a missing observation with the
//! literal string "." which is treated as no data, never as zero.
use async_trait::async_trait;
use serde_json::Value;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

const DEFAULT_BASE: &str = "https://api.stlouisfed.org/fred/series/observations";

pub struct FredAdapter {
    base_url: String,
    client: reqwest::Client,
}

impl FredAdapter {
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

impl Default for FredAdapter {
    fn default() -> Self {
        Self::new()
    }
}

/// The latest observation's value in e6 from a FRED `observations` response.
/// FRED's "." missing-data sentinel is treated as NoData, not zero.
pub fn parse_latest_observation_e6(body: &str) -> Result<i64, FeedError> {
    let v: Value = serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let raw = v
        .get("observations")
        .and_then(|o| o.as_array())
        .and_then(|a| a.first())
        .and_then(|o| o.get("value"))
        .and_then(|p| p.as_str())
        .ok_or(FeedError::NoData)?;
    let value: f64 = raw.parse().map_err(|_| FeedError::NoData)?;
    Ok((value * 1_000_000.0).round() as i64)
}

#[async_trait]
impl FeedAdapter for FredAdapter {
    fn source_id(&self) -> &str {
        "fred"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let api_key = std::env::var("FRED_API_KEY")
            .map_err(|_| FeedError::Http("missing FRED_API_KEY".to_string()))?;
        let resp = self
            .client
            .get(&self.base_url)
            .query(&[
                ("series_id", query),
                ("api_key", api_key.as_str()),
                ("file_type", "json"),
                ("sort_order", "desc"),
                ("limit", "1"),
            ])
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
            value: parse_latest_observation_e6(&body)?,
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_latest_observation_to_e6() {
        let sample = r#"{"observations":[{"date":"2026-01-01","value":"3.5"}]}"#;
        assert_eq!(parse_latest_observation_e6(sample).unwrap(), 3_500_000);
    }

    #[test]
    fn a_missing_data_sentinel_and_an_empty_list_are_no_data() {
        let sentinel = r#"{"observations":[{"date":"2026-01-01","value":"."}]}"#;
        assert!(matches!(
            parse_latest_observation_e6(sentinel),
            Err(FeedError::NoData)
        ));
        assert!(matches!(
            parse_latest_observation_e6(r#"{"observations":[]}"#),
            Err(FeedError::NoData)
        ));
    }

    #[test]
    fn malformed_body_is_an_error() {
        assert!(parse_latest_observation_e6("nope").is_err());
    }
}
