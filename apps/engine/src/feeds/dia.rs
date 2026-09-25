//! DIA crypto price adapter (spec 0006 AC-1, AC-6), keyless. The query is a DIA
//! asset token: either "Blockchain/Address" as DIA's own API takes it, or a bare
//! chain name (e.g. "Bitcoin"), which is resolved against DIA's native asset
//! convention address (the zero address). The reading is the USD price in e6,
//! one of the three price sources (with CoinGecko and Binance) the median price
//! oracle reconciles at resolve time.
use async_trait::async_trait;
use serde_json::Value;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

const DEFAULT_BASE: &str = "https://api.diadata.org/v1/assetQuotation";
/// DIA's convention for a chain's native asset (no ERC-20-style contract address).
const NATIVE_ASSET_ADDRESS: &str = "0x0000000000000000000000000000000000000000";

pub struct DiaAdapter {
    base_url: String,
    client: reqwest::Client,
}

impl DiaAdapter {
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

impl Default for DiaAdapter {
    fn default() -> Self {
        Self::new()
    }
}

/// USD price in e6 from a DIA assetQuotation response's `Price` field.
pub fn parse_price_e6(body: &str) -> Result<i64, FeedError> {
    let v: Value = serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let price = v
        .get("Price")
        .and_then(|p| p.as_f64())
        .ok_or(FeedError::NoData)?;
    Ok((price * 1_000_000.0).round() as i64)
}

#[async_trait]
impl FeedAdapter for DiaAdapter {
    fn source_id(&self) -> &str {
        "dia"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let path = if query.contains('/') {
            query.to_string()
        } else {
            format!("{query}/{NATIVE_ASSET_ADDRESS}")
        };
        let url = format!("{}/{}", self.base_url, path);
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
            value: parse_price_e6(&body)?,
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_usd_price_to_e6() {
        let sample =
            r#"{"Symbol":"BTC","Name":"Bitcoin","Price":63521.32,"Time":"2026-01-01T00:00:00Z"}"#;
        assert_eq!(parse_price_e6(sample).unwrap(), 63_521_320_000);
        assert!(matches!(
            parse_price_e6(r#"{"Symbol":"BTC"}"#),
            Err(FeedError::NoData)
        ));
        assert!(parse_price_e6("nope").is_err());
    }
}
