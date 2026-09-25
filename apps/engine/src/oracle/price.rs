//! Price market resolution (spec 0006 AC-6): the settling value is the median of
//! whichever of CoinGecko, Binance and DIA are reachable and fresh at resolve time.
//! It needs at least one; it voids only if none is fresh. A large relative spread
//! is recorded and flags the resolution for review, but does not void, because
//! availability is preferred. Pure so the money rule is unit tested.

/// One source's price reading, in e6 (six decimals), with when it was observed.
#[derive(Debug, Clone)]
pub struct PriceQuote {
    pub source: String,
    pub price_e6: i64,
    pub observed_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PriceResolution {
    pub median_e6: i64,
    /// How many fresh sources went into the median.
    pub sources_used: usize,
    /// Relative spread (max - min) / median in bps.
    pub spread_bps: u32,
    /// True when the spread exceeded the configured threshold (review, not void).
    pub flagged: bool,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum PriceError {
    #[error("no fresh price source at resolve time")]
    NoFreshSource,
}

fn median_i64(sorted: &[i64]) -> i64 {
    let n = sorted.len();
    let mid = n / 2;
    if n % 2 == 1 {
        sorted[mid]
    } else {
        ((sorted[mid - 1] as i128 + sorted[mid] as i128) / 2) as i64
    }
}

/// Median of the fresh sources, with a spread flag. Voids only when none is fresh.
pub fn resolve_price(
    quotes: &[PriceQuote],
    now: i64,
    staleness_secs: i64,
    max_spread_bps: u32,
) -> Result<PriceResolution, PriceError> {
    let mut fresh: Vec<i64> = quotes
        .iter()
        .filter(|q| now - q.observed_at <= staleness_secs && q.price_e6 > 0)
        .map(|q| q.price_e6)
        .collect();
    if fresh.is_empty() {
        return Err(PriceError::NoFreshSource);
    }
    fresh.sort_unstable();
    let median = median_i64(&fresh);
    let spread_bps = if median > 0 {
        (((fresh[fresh.len() - 1] - fresh[0]) as i128 * 10_000) / median as i128) as u32
    } else {
        0
    };
    Ok(PriceResolution {
        median_e6: median,
        sources_used: fresh.len(),
        spread_bps,
        flagged: spread_bps > max_spread_bps,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(source: &str, price_e6: i64, observed_at: i64) -> PriceQuote {
        PriceQuote {
            source: source.into(),
            price_e6,
            observed_at,
        }
    }

    #[test]
    fn medians_three_fresh_sources() {
        let quotes = [
            q("coingecko", 100_000_000, 95),
            q("binance", 101_000_000, 98),
            q("dia", 99_000_000, 99),
        ];
        let r = resolve_price(&quotes, 100, 30, 200).unwrap();
        assert_eq!(r.median_e6, 100_000_000);
        assert_eq!(r.sources_used, 3);
        assert!(!r.flagged); // ~200 bps spread, at the threshold
    }

    #[test]
    fn resolves_on_a_single_fresh_source() {
        let quotes = [q("coingecko", 50_000_000, 99), q("binance", 999, 0)]; // binance stale
        let r = resolve_price(&quotes, 100, 30, 200).unwrap();
        assert_eq!(r.median_e6, 50_000_000);
        assert_eq!(r.sources_used, 1);
    }

    #[test]
    fn voids_only_when_none_is_fresh() {
        let quotes = [q("coingecko", 100, 10), q("binance", 100, 20)];
        assert_eq!(
            resolve_price(&quotes, 1_000, 30, 200),
            Err(PriceError::NoFreshSource)
        );
    }

    #[test]
    fn flags_a_large_spread_without_voiding() {
        let quotes = [
            q("coingecko", 100_000_000, 99),
            q("binance", 130_000_000, 99),
        ];
        let r = resolve_price(&quotes, 100, 30, 200).unwrap();
        assert!(r.flagged); // ~2609 bps spread >> 200
        assert_eq!(r.sources_used, 2);
    }
}
