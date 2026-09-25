//! The `quotes` oracle source (spec 0016 AC-16a): a price market binds to
//! `feed_source = quotes` with the instrument symbol as its query; at resolve time
//! the engine fetches the instrument's sources on demand, selects the observed
//! price and requires at least two agreeing sources. One source is "no quorum"
//! (`FeedError::NoData`), which the keeper's ladder holds and retries.
use std::sync::Arc;

use async_trait::async_trait;

use super::sources::{self, Yahoo, BINANCE, COINGECKO, FINNHUB, GOOGLE, YAHOO};
use super::{select, Instrument, Instruments, Sample};
use crate::feeds::{now_secs, FeedAdapter, FeedError, FeedReading};

pub const SOURCE_ID: &str = "quotes";
pub const QUORUM: i16 = 2;

pub struct QuotesAdapter {
    instruments: Instruments,
    yahoo: Arc<Yahoo>,
    client: reqwest::Client,
    browser: reqwest::Client,
}

impl QuotesAdapter {
    pub fn new(instruments: Instruments, yahoo: Arc<Yahoo>) -> Self {
        Self {
            instruments,
            yahoo,
            client: crate::layers::http(),
            browser: sources::browser_client(),
        }
    }

    fn find(&self, query: &str) -> Option<Instrument> {
        let q = query.trim();
        let by_id = q.strip_prefix("id:").and_then(|s| s.parse::<i64>().ok());
        self.instruments.read().ok().and_then(|list| {
            list.iter()
                .find(|i| {
                    by_id == Some(i.id)
                        || i.symbol.eq_ignore_ascii_case(q)
                        || i.yahoo_symbol.eq_ignore_ascii_case(q)
                })
                .cloned()
        })
    }

    /// Every source for the instrument, sequentially; failures are logged and skipped.
    async fn samples(&self, inst: &Instrument) -> Vec<Sample> {
        let mut out = Vec::new();
        let at = now_secs();
        if inst.is_stock() {
            if let Some(key) = std::env::var("FINNHUB_API_KEY")
                .ok()
                .filter(|k| !k.trim().is_empty())
            {
                match sources::finnhub_quote(&self.client, &key, &inst.symbol).await {
                    Ok((price, prev_close)) => out.push(Sample {
                        source: FINNHUB,
                        price,
                        prev_close,
                        at,
                    }),
                    Err(e) => {
                        tracing::debug!(symbol = %inst.symbol, error = %e, "quotes adapter: finnhub")
                    }
                }
            }
            match self.yahoo.chart(&inst.yahoo_symbol).await {
                Ok((price, prev_close)) => out.push(Sample {
                    source: YAHOO,
                    price,
                    prev_close,
                    at,
                }),
                Err(e) => {
                    tracing::debug!(symbol = %inst.symbol, error = %e, "quotes adapter: yahoo")
                }
            }
            match sources::google_price(&self.browser, &inst.google_symbol).await {
                Ok(price) => out.push(Sample {
                    source: GOOGLE,
                    price,
                    prev_close: None,
                    at,
                }),
                Err(e) => {
                    tracing::debug!(symbol = %inst.symbol, error = %e, "quotes adapter: google")
                }
            }
        } else {
            match sources::coingecko_bulk(&self.client, std::slice::from_ref(&inst.symbol)).await {
                Ok(m) => {
                    if let Some((price, prev_close)) = m.get(&inst.symbol) {
                        out.push(Sample {
                            source: COINGECKO,
                            price: *price,
                            prev_close: *prev_close,
                            at,
                        });
                    }
                }
                Err(e) => {
                    tracing::debug!(symbol = %inst.symbol, error = %e, "quotes adapter: coingecko")
                }
            }
            if let Some(b) = &inst.binance_symbol {
                match sources::binance_bulk(&self.client, std::slice::from_ref(b)).await {
                    Ok(m) => {
                        if let Some(price) = m.get(b) {
                            out.push(Sample {
                                source: BINANCE,
                                price: *price,
                                prev_close: None,
                                at,
                            });
                        }
                    }
                    Err(e) => {
                        tracing::debug!(symbol = %inst.symbol, error = %e, "quotes adapter: binance")
                    }
                }
            }
            match self.yahoo.chart(&inst.yahoo_symbol).await {
                Ok((price, prev_close)) => out.push(Sample {
                    source: YAHOO,
                    price,
                    prev_close,
                    at,
                }),
                Err(e) => {
                    tracing::debug!(symbol = %inst.symbol, error = %e, "quotes adapter: yahoo")
                }
            }
        }
        out
    }
}

/// The reading for a resolution: the selected price in e6 when at least `QUORUM`
/// sources agree, else no data (no quorum).
pub fn reading_from(samples: &[Sample], anchor: &'static str) -> Result<i64, FeedError> {
    let sel = select::select(samples, anchor).ok_or(FeedError::NoData)?;
    if sel.agreeing < QUORUM {
        return Err(FeedError::NoData);
    }
    Ok((sel.price * 1_000_000.0).round() as i64)
}

#[async_trait]
impl FeedAdapter for QuotesAdapter {
    fn source_id(&self) -> &str {
        SOURCE_ID
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let inst = self
            .find(query)
            .ok_or_else(|| FeedError::Parse(format!("unknown instrument {query}")))?;
        let samples = self.samples(&inst).await;
        if samples.is_empty() {
            return Err(FeedError::Http("every quote source failed".into()));
        }
        Ok(FeedReading {
            value: reading_from(&samples, inst.anchor())?,
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(source: &'static str, price: f64) -> Sample {
        Sample {
            source,
            price,
            prev_close: None,
            at: 0,
        }
    }

    #[test]
    fn a_resolution_needs_two_agreeing_sources() {
        assert_eq!(
            reading_from(&[s(FINNHUB, 227.40), s(YAHOO, 227.28)], FINNHUB).unwrap(),
            227_400_000
        );
        assert!(
            matches!(
                reading_from(&[s(FINNHUB, 227.40)], FINNHUB),
                Err(FeedError::NoData)
            ),
            "one source holds"
        );
        assert!(
            matches!(
                reading_from(&[s(FINNHUB, 227.40), s(GOOGLE, 240.0)], FINNHUB),
                Err(FeedError::NoData)
            ),
            "two that disagree hold"
        );
        assert_eq!(
            reading_from(
                &[
                    s(COINGECKO, 86_079.0),
                    s(BINANCE, 86_168.0),
                    s(YAHOO, 86_125.16)
                ],
                COINGECKO
            )
            .unwrap(),
            86_125_160_000
        );
        assert!(matches!(reading_from(&[], FINNHUB), Err(FeedError::NoData)));
    }
}
