//! Open-Meteo weather adapter (spec 0006 AC-1, AC-3), keyless. The query is
//! "lat,lon"; the reading is the current temperature in centi-degrees Celsius
//! (18.9C -> 1890), a fixed point chosen so a weather market's threshold (e.g.
//! "above 20C") is an exact integer compare with no float at settlement.
use async_trait::async_trait;
use serde_json::Value;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

const DEFAULT_BASE: &str = "https://api.open-meteo.com/v1/forecast";

pub struct OpenMeteoAdapter {
    base_url: String,
    client: reqwest::Client,
}

impl OpenMeteoAdapter {
    pub fn new() -> Self {
        Self {
            base_url: DEFAULT_BASE.into(),
            // The shared client: the real user agent and a 30 s limit (a resolution
            // awaits this reading; a bare client would wait forever on a hung answer).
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

impl Default for OpenMeteoAdapter {
    fn default() -> Self {
        Self::new()
    }
}

/// Current temperature in centi-degrees Celsius from either the `current`
/// block (the `current=temperature_2m` request this adapter sends) or the
/// legacy `current_weather.temperature` field, so a caller-supplied sample from
/// either API generation still parses.
pub fn parse_temp_centi_c(body: &str) -> Result<i64, FeedError> {
    let v: Value = serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))?;
    let temp = v
        .get("current")
        .and_then(|c| c.get("temperature_2m"))
        .and_then(|t| t.as_f64())
        .or_else(|| {
            v.get("current_weather")
                .and_then(|c| c.get("temperature"))
                .and_then(|t| t.as_f64())
        })
        .ok_or(FeedError::NoData)?;
    Ok((temp * 100.0).round() as i64)
}

#[async_trait]
impl FeedAdapter for OpenMeteoAdapter {
    fn source_id(&self) -> &str {
        "open_meteo"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let mut parts = query.split(',').map(str::trim);
        let (lat, lon) = match (parts.next(), parts.next()) {
            (Some(lat), Some(lon)) if !lat.is_empty() && !lon.is_empty() => (lat, lon),
            _ => {
                return Err(FeedError::Parse(format!(
                    "invalid query, expected lat,lon: {query}"
                )))
            }
        };
        let resp = self
            .client
            .get(&self.base_url)
            .query(&[
                ("latitude", lat),
                ("longitude", lon),
                ("current", "temperature_2m"),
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
            value: parse_temp_centi_c(&body)?,
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_current_temperature_to_centi_c() {
        assert_eq!(
            parse_temp_centi_c(r#"{"current":{"temperature_2m":18.9}}"#).unwrap(),
            1890
        );
        assert_eq!(
            parse_temp_centi_c(r#"{"current_weather":{"temperature":-3.25}}"#).unwrap(),
            -325
        );
        assert!(matches!(
            parse_temp_centi_c(r#"{"current":{}}"#),
            Err(FeedError::NoData)
        ));
        assert!(parse_temp_centi_c("nope").is_err());
    }
}
