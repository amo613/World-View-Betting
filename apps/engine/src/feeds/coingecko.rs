//! CoinGecko keyless price adapter (spec 0006 AC-1). The query is a coin id
//! (e.g. "bitcoin"); the reading is the USD price in e6. One of the three price
//! sources the median oracle reconciles at resolve time.
use async_trait::async_trait;
use serde_json::Value;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

const DEFAULT_BASE: &str = "https://api.coingecko.com/api/v3/simple/price";

pub struct CoinGeckoAdapter {
    base_url: String,
    client: reqwest::Client,
}

impl CoinGeckoAdapter {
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

impl Default for CoinGeckoAdapter {
    fn default() -> Self {
        Self::new()
    }
}

/// USD price of a coin in e6 from the /simple/price response.
pub fn parse_simple_price(body: &str, coin_id: &str) -> Result<i64, FeedError> {
    let v: Value = serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let usd = v
        .get(coin_id)
        .and_then(|c| c.get("usd"))
        .and_then(|p| p.as_f64())
        .ok_or(FeedError::NoData)?;
    Ok((usd * 1_000_000.0).round() as i64)
}

#[async_trait]
impl FeedAdapter for CoinGeckoAdapter {
    fn source_id(&self) -> &str {
        "coingecko"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let resp = self
            .client
            .get(&self.base_url)
            .query(&[("ids", query), ("vs_currencies", "usd")])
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
            value: parse_simple_price(&body, query)?,
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_usd_price_to_e6() {
        assert_eq!(
            parse_simple_price(r#"{"bitcoin":{"usd":65000.5}}"#, "bitcoin").unwrap(),
            65_000_500_000
        );
        assert!(matches!(
            parse_simple_price(r#"{"bitcoin":{}}"#, "bitcoin"),
            Err(FeedError::NoData)
        ));
        assert!(parse_simple_price("nope", "bitcoin").is_err());
    }
}
