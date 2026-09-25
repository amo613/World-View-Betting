//! Binance spot price adapter (spec 0006 AC-1, AC-6) over REST, keyless. This is
//! the on-demand median source; the live WebSocket ingestion feed is separate
//! (spec 0006 AC-2) and is not built here. The query is a symbol (e.g.
//! "BTCUSDT"); the reading is the USD price in e6, one of the three price
//! sources (with CoinGecko and DIA) the median price oracle reconciles at
//! resolve time.
use async_trait::async_trait;
use serde_json::Value;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

const DEFAULT_BASE: &str = "https://api.binance.com/api/v3/ticker/price";

pub struct BinanceAdapter {
    base_url: String,
    client: reqwest::Client,
}

impl BinanceAdapter {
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

impl Default for BinanceAdapter {
    fn default() -> Self {
        Self::new()
    }
}

/// USD price in e6 from a Binance ticker/price response's `price` field, which
/// Binance sends as a decimal string, not a number.
pub fn parse_price_e6(body: &str) -> Result<i64, FeedError> {
    let v: Value = serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let raw = v
        .get("price")
        .and_then(|p| p.as_str())
        .ok_or(FeedError::NoData)?;
    let price: f64 = raw
        .parse()
        .map_err(|e: std::num::ParseFloatError| FeedError::Parse(e.to_string()))?;
    Ok((price * 1_000_000.0).round() as i64)
}

#[async_trait]
impl FeedAdapter for BinanceAdapter {
    fn source_id(&self) -> &str {
        "binance"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let resp = self
            .client
            .get(&self.base_url)
            .query(&[("symbol", query)])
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
            value: parse_price_e6(&body)?,
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_string_price_to_e6() {
        assert_eq!(
            parse_price_e6(r#"{"symbol":"BTCUSDT","price":"63521.32000000"}"#).unwrap(),
            63_521_320_000
        );
        assert!(matches!(
            parse_price_e6(r#"{"symbol":"BTCUSDT"}"#),
            Err(FeedError::NoData)
        ));
        assert!(parse_price_e6("nope").is_err());
    }
}
