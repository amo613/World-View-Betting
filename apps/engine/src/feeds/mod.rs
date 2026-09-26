//! Feed adapter framework (spec 0004 AC-6, AC-10; broadened in spec 0006). A market
//! binds to one source id plus a query; at resolve time the oracle fetches a few
//! readings through the adapter and guards them with a median. Adapters are the
//! only place that knows a source's wire format; everything above sees FeedReading.
use async_trait::async_trait;

pub mod binance;
pub mod celestrak;
pub mod coingecko;
pub mod conflict_days;
pub mod dia;
pub mod eia;
pub mod entsoe;
pub mod flights;
pub mod fred;
pub mod gdelt;
pub mod mock;
pub mod nasa_firms;
pub mod open_meteo;
pub mod registry;
pub mod usgs;
pub mod weather;

pub use binance::BinanceAdapter;
pub use celestrak::CelestrakAdapter;
pub use coingecko::CoinGeckoAdapter;
pub use dia::DiaAdapter;
pub use eia::EiaAdapter;
pub use entsoe::EntsoeAdapter;
pub use flights::FlightsMedian;
pub use fred::FredAdapter;
pub use gdelt::GdeltAdapter;
pub use mock::MockAdapter;
pub use nasa_firms::NasaFirmsAdapter;
pub use open_meteo::OpenMeteoAdapter;
pub use registry::FeedRegistry;
pub use usgs::UsgsAdapter;

/// One reading from a source: an integer value (counts, or price in e6) and the
/// unix second it was observed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeedReading {
    pub value: i64,
    pub observed_at: i64,
}

#[derive(Debug, thiserror::Error)]
pub enum FeedError {
    #[error("http error: {0}")]
    Http(String),
    #[error("parse error: {0}")]
    Parse(String),
    #[error("no data returned")]
    NoData,
    /// Two sources that must agree do not (spec 0019 AC-19): the admin decides.
    #[error("sources disagree: {0}")]
    Disagree(String),
}

/// A bound data source. `query` identifies what to fetch and is adapter specific
/// (a GDELT search expression, a price symbol, ...).
#[async_trait]
pub trait FeedAdapter: Send + Sync {
    fn source_id(&self) -> &str;
    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError>;
    /// The fixed time a reading of this query describes, when the query pins one (a
    /// count over a closed window): it reads the same whenever it is read after that
    /// time, so its observed_at is anchored there (spec 0007 AC-4). None: the reading
    /// is the value at the moment it is taken.
    fn as_of(&self, _query: &str) -> Option<i64> {
        None
    }
    /// Readings per resolution: the oracle's guarded median takes `samples`, but an
    /// adapter that already reduces several sources in one reading (the flight median)
    /// is read once, one call per source (spec 0017).
    fn readings(&self, samples: usize) -> usize {
        samples
    }
}

/// A reading's observed_at: the query's anchor once it has passed, else now.
pub fn observed_at(as_of: Option<i64>) -> i64 {
    let now = now_secs();
    as_of.filter(|t| *t <= now).unwrap_or(now)
}

/// Current unix time in seconds; the observed_at an adapter stamps by default.
pub fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default()
}
