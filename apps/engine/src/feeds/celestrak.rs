//! CelesTrak satellite adapter (spec 0006 AC-1, AC-3), keyless. The query is a
//! GROUP name (e.g. "starlink"); the reading is the count of satellites CelesTrak
//! currently lists in that group's GP (OMM) data set.
use async_trait::async_trait;
use serde_json::Value;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

const DEFAULT_BASE: &str = "https://celestrak.org/NORAD/elements/gp.php";

pub struct CelestrakAdapter {
    base_url: String,
    client: reqwest::Client,
}

impl CelestrakAdapter {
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

impl Default for CelestrakAdapter {
    fn default() -> Self {
        Self::new()
    }
}

/// Count of satellites in a CelesTrak GP JSON array response for one GROUP.
pub fn parse_satellite_count(body: &str) -> Result<i64, FeedError> {
    let v: Value = serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let list = v
        .as_array()
        .ok_or_else(|| FeedError::Parse("expected a JSON array".to_string()))?;
    Ok(list.len() as i64)
}

#[async_trait]
impl FeedAdapter for CelestrakAdapter {
    fn source_id(&self) -> &str {
        "celestrak"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let resp = self
            .client
            .get(&self.base_url)
            .query(&[("GROUP", query), ("FORMAT", "json")])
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
            value: parse_satellite_count(&body)?,
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_satellites_in_the_gp_array() {
        let sample = r#"[{"OBJECT_NAME":"STARLINK-1"},{"OBJECT_NAME":"STARLINK-2"}]"#;
        assert_eq!(parse_satellite_count(sample).unwrap(), 2);
        assert_eq!(parse_satellite_count("[]").unwrap(), 0);
        assert!(parse_satellite_count("No GP data found").is_err());
    }
}
