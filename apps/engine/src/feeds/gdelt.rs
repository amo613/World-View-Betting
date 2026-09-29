//! GDELT DOC 2.0 adapter (free, no key). It reads the raw article volume timeline
//! for a query over a timespan and reports the latest bucket's count. This is the
//! conflict feed the tracer bullet market binds to (spec 0004 AC-6). Parsing is a
//! pure function so it is tested without touching the network.
use async_trait::async_trait;
use serde::Deserialize;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

const DEFAULT_BASE: &str = "https://api.gdeltproject.org/api/v2/doc/doc";

pub struct GdeltAdapter {
    base_url: String,
    timespan: String,
    client: reqwest::Client,
}

impl GdeltAdapter {
    pub fn new() -> Self {
        Self::with_base(DEFAULT_BASE)
    }

    pub fn with_base(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            timespan: "1d".to_string(),
            client: reqwest::Client::builder()
                .user_agent("gods-eye-view/0.1 (+https://github.com)")
                // A resolution awaits this reading: never without a limit.
                .timeout(std::time::Duration::from_secs(30))
                .build()
                .expect("build reqwest client"),
        }
    }
}

impl Default for GdeltAdapter {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Deserialize)]
struct Timeline {
    timeline: Vec<Series>,
}
#[derive(Deserialize)]
struct Series {
    data: Vec<Point>,
}
#[derive(Deserialize)]
struct Point {
    value: f64,
}

/// The latest raw article volume in the timeline, rounded to an integer count.
pub fn parse_latest_volume(body: &str) -> Result<i64, FeedError> {
    let parsed: Timeline =
        serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let last = parsed
        .timeline
        .first()
        .and_then(|s| s.data.last())
        .ok_or(FeedError::NoData)?;
    Ok(last.value.round() as i64)
}

#[async_trait]
impl FeedAdapter for GdeltAdapter {
    fn source_id(&self) -> &str {
        "gdelt"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let resp = self
            .client
            .get(&self.base_url)
            .query(&[
                ("query", query),
                ("mode", "TimelineVolRaw"),
                ("timespan", &self.timespan),
                ("format", "json"),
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
            value: parse_latest_volume(&body)?,
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_latest_bucket() {
        let body = r#"{"timeline":[{"series":"Volume Intensity","data":[
            {"date":"20260101T000000Z","value":10.0},
            {"date":"20260101T060000Z","value":42.7}
        ]}]}"#;
        assert_eq!(parse_latest_volume(body).unwrap(), 43);
    }

    #[test]
    fn empty_timeline_is_no_data() {
        assert!(matches!(
            parse_latest_volume(r#"{"timeline":[]}"#),
            Err(FeedError::NoData)
        ));
        assert!(parse_latest_volume("not json").is_err());
    }
}
