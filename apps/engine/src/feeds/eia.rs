//! US EIA energy data adapter (spec 0006), keyed. The query is an EIA v2 API
//! route (e.g. "petroleum/pri/spt" for a spot price series); the reading is the
//! latest numeric data point in e6 fixed point. EIA v2 shape:
//! `https://api.eia.gov/v2/<route>/data/?api_key=...&data[0]=value&sort[0][column]=period&sort[0][direction]=desc&length=1`.
use async_trait::async_trait;
use serde_json::Value;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

const DEFAULT_BASE: &str = "https://api.eia.gov/v2";

pub struct EiaAdapter {
    base_url: String,
    client: reqwest::Client,
}

impl EiaAdapter {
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

impl Default for EiaAdapter {
    fn default() -> Self {
        Self::new()
    }
}

/// EIA sends a series' value as either a JSON number or a numeric string
/// depending on the route; accept either.
fn json_number(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

/// The latest data point's `value` (v2's `response.data[0].value`) in e6.
pub fn parse_latest_value_e6(body: &str) -> Result<i64, FeedError> {
    let v: Value = serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let first = v
        .get("response")
        .and_then(|r| r.get("data"))
        .and_then(|d| d.as_array())
        .and_then(|a| a.first())
        .ok_or(FeedError::NoData)?;
    let value = first
        .get("value")
        .and_then(json_number)
        .ok_or(FeedError::NoData)?;
    Ok((value * 1_000_000.0).round() as i64)
}

#[async_trait]
impl FeedAdapter for EiaAdapter {
    fn source_id(&self) -> &str {
        "eia"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let api_key = std::env::var("EIA_API_KEY")
            .map_err(|_| FeedError::Http("missing EIA_API_KEY".to_string()))?;
        let route = query.trim_matches('/');
        let url = format!("{}/{route}/data/", self.base_url);
        let resp = self
            .client
            .get(&url)
            .query(&[
                ("api_key", api_key.as_str()),
                ("data[0]", "value"),
                ("sort[0][column]", "period"),
                ("sort[0][direction]", "desc"),
                ("length", "1"),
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
            value: parse_latest_value_e6(&body)?,
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_latest_data_point_to_e6() {
        let sample = r#"{"response":{"total":"1","data":[{"period":"2026-01-01","value":75.23}]},"request":{}}"#;
        assert_eq!(parse_latest_value_e6(sample).unwrap(), 75_230_000);
    }

    #[test]
    fn a_string_value_and_an_empty_data_array() {
        let sample = r#"{"response":{"data":[{"period":"2026-01-01","value":"12.5"}]}}"#;
        assert_eq!(parse_latest_value_e6(sample).unwrap(), 12_500_000);
        assert!(matches!(
            parse_latest_value_e6(r#"{"response":{"data":[]}}"#),
            Err(FeedError::NoData)
        ));
    }

    #[test]
    fn malformed_body_is_an_error() {
        assert!(parse_latest_value_e6("nope").is_err());
    }
}
