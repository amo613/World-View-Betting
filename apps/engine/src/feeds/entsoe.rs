//! ENTSO-E European day-ahead electricity price adapter (spec 0006), keyed. The
//! query is a bidding-zone EIC code (e.g. "10Y1001A1001A82H" for Germany-
//! Luxembourg); an empty query defaults to that zone. The reading is EUR/MWh in
//! e6, taken from the latest `<Point>` in ENTSO-E's day-ahead price XML
//! document (documents list points in chronological order, so the last one
//! encountered is the latest, even across a multi-day response).
use async_trait::async_trait;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

const DEFAULT_BASE: &str = "https://web-api.tp.entsoe.eu/api";
/// Germany-Luxembourg bidding zone EIC, used when the bound query is empty.
const DEFAULT_ZONE: &str = "10Y1001A1001A82H";
/// Day-ahead prices document type / process type (ENTSO-E's own codes).
const DOCUMENT_TYPE: &str = "A44";
const PROCESS_TYPE: &str = "A01";

pub struct EntsoeAdapter {
    base_url: String,
    client: reqwest::Client,
}

impl EntsoeAdapter {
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

impl Default for EntsoeAdapter {
    fn default() -> Self {
        Self::new()
    }
}

/// The `<price.amount>` value from one `<Point>...</Point>` block, if present.
fn extract_price_amount(block: &str) -> Option<f64> {
    let open = "<price.amount>";
    let close = "</price.amount>";
    let start = block.find(open)? + open.len();
    let end = start + block[start..].find(close)?;
    block[start..end].trim().parse().ok()
}

/// EUR/MWh in e6 from the latest `<Point>` in an ENTSO-E day-ahead price
/// `Publication_MarketDocument`. A substring scan rather than full XML parsing
/// (the document shape is simple and stable, and this avoids a new dependency
/// for one tag); a body with no angle brackets at all (an auth error message,
/// a JSON error body) is a Parse error, one with no `<Point>` price is NoData.
pub fn parse_latest_price_e6(body: &str) -> Result<i64, FeedError> {
    if !body.contains('<') {
        return Err(FeedError::Parse("not an XML document".to_string()));
    }
    let mut latest_price: Option<f64> = None;
    for chunk in body.split("<Point>").skip(1) {
        let block = chunk.split("</Point>").next().unwrap_or(chunk);
        if let Some(p) = extract_price_amount(block) {
            latest_price = Some(p); // points are listed chronologically; the last one wins
        }
    }
    let price = latest_price.ok_or(FeedError::NoData)?;
    Ok((price * 1_000_000.0).round() as i64)
}

#[async_trait]
impl FeedAdapter for EntsoeAdapter {
    fn source_id(&self) -> &str {
        "entsoe"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let api_key = std::env::var("ENTSOE_API_KEY")
            .map_err(|_| FeedError::Http("missing ENTSOE_API_KEY".to_string()))?;
        let zone = if query.is_empty() {
            DEFAULT_ZONE
        } else {
            query
        };
        // A window spanning yesterday..tomorrow so the request returns data
        // regardless of the time of day or ENTSO-E's day-ahead publication lag.
        let now = chrono::Utc::now();
        let period_start = (now - chrono::Duration::days(1))
            .format("%Y%m%d0000")
            .to_string();
        let period_end = (now + chrono::Duration::days(1))
            .format("%Y%m%d0000")
            .to_string();
        let resp = self
            .client
            .get(&self.base_url)
            .query(&[
                ("securityToken", api_key.as_str()),
                ("documentType", DOCUMENT_TYPE),
                ("processType", PROCESS_TYPE),
                ("in_Domain", zone),
                ("out_Domain", zone),
                ("periodStart", period_start.as_str()),
                ("periodEnd", period_end.as_str()),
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
            value: parse_latest_price_e6(&body)?,
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<Publication_MarketDocument>
  <TimeSeries>
    <Period>
      <timeInterval><start>2026-01-01T00:00Z</start><end>2026-01-02T00:00Z</end></timeInterval>
      <resolution>PT60M</resolution>
      <Point><position>1</position><price.amount>45.67</price.amount></Point>
      <Point><position>2</position><price.amount>50.12</price.amount></Point>
      <Point><position>3</position><price.amount>38.90</price.amount></Point>
    </Period>
  </TimeSeries>
</Publication_MarketDocument>"#;

    #[test]
    fn parses_real_sample_to_eur_per_mwh_e6() {
        assert_eq!(parse_latest_price_e6(SAMPLE).unwrap(), 38_900_000);
    }

    #[test]
    fn a_document_with_no_points_is_no_data() {
        let empty =
            r#"<Publication_MarketDocument><TimeSeries></TimeSeries></Publication_MarketDocument>"#;
        assert!(matches!(
            parse_latest_price_e6(empty),
            Err(FeedError::NoData)
        ));
    }

    #[test]
    fn malformed_body_is_an_error() {
        assert!(parse_latest_price_e6("").is_err());
        assert!(parse_latest_price_e6("Unauthorized").is_err());
        assert!(parse_latest_price_e6(r#"{"error":"bad token"}"#).is_err());
    }
}
