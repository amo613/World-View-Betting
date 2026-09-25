//! Deterministic feed for tests and the tracer bullet: the query is parsed as the
//! value ("42" -> 42), or a fixed value is returned. Lets the whole open -> trade
//! -> resolve -> claim loop run with no network.
use async_trait::async_trait;

use super::{now_secs, FeedAdapter, FeedError, FeedReading};

pub struct MockAdapter {
    id: String,
    /// When set, always returns this value; otherwise the query is parsed as i64.
    fixed: Option<i64>,
}

impl MockAdapter {
    pub fn new(id: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            fixed: None,
        }
    }

    pub fn fixed(id: impl Into<String>, value: i64) -> Self {
        Self {
            id: id.into(),
            fixed: Some(value),
        }
    }
}

#[async_trait]
impl FeedAdapter for MockAdapter {
    fn source_id(&self) -> &str {
        &self.id
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let value = match self.fixed {
            Some(v) => v,
            // A source that answers but has no record yet (the acceptance run's
            // "no proposal within the grace" market, spec 0017 Part 3 step 12).
            None if query.trim() == "nodata" => return Err(FeedError::NoData),
            None => query
                .trim()
                .parse::<i64>()
                .map_err(|e| FeedError::Parse(e.to_string()))?,
        };
        Ok(FeedReading {
            value,
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn parses_query_or_returns_fixed() {
        let a = MockAdapter::new("mock");
        assert_eq!(a.fetch("42").await.unwrap().value, 42);
        assert!(a.fetch("nan").await.is_err());
        assert!(matches!(a.fetch("nodata").await, Err(FeedError::NoData)));
        let b = MockAdapter::fixed("mock", 7);
        assert_eq!(b.fetch("ignored").await.unwrap().value, 7);
    }
}
