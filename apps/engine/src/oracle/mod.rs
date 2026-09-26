//! Resolution oracle (spec 0004 AC-6, broadened in 0006): fetch a market's bound
//! feed on demand, guard the reading with a median over a few samples, and decide
//! the outcome. The result is handed to the keeper, which signs the GEVATT1
//! attestation and submits `resolve`. The oracle is resolution only; pricing is
//! the on chain pool (spec 0018).
use shared::resolution::{decide, guarded_median, Comparator, ResolveError};
use shared::validation::{outcome_for_value, WinCondition};

use crate::feeds::{FeedError, FeedRegistry};

pub mod price;
pub mod readout;

/// How a reading becomes an outcome.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Rule {
    /// Yes/no: outcome 0 when `value <cmp> threshold` holds, else 1.
    Threshold {
        comparator: Comparator,
        threshold: i64,
    },
    /// 2..8 outcomes (spec 0018 AC-9): the index of the half open range bucket
    /// holding the value (a validated spec 0007 partition).
    Buckets(Vec<WinCondition>),
}

/// What a market is bound to (mirrors the off chain oracle_bindings row).
#[derive(Debug, Clone)]
pub struct Binding {
    pub source_id: String,
    pub query: String,
    pub rule: Rule,
    /// Max allowed spread across samples before the reading is rejected.
    pub tolerance: i64,
}

impl Binding {
    /// A yes/no binding (the common case and the tests' shorthand).
    pub fn threshold(
        source_id: &str,
        query: &str,
        comparator: Comparator,
        threshold: i64,
        tolerance: i64,
    ) -> Self {
        Binding {
            source_id: source_id.into(),
            query: query.into(),
            rule: Rule::Threshold {
                comparator,
                threshold,
            },
            tolerance,
        }
    }

    /// How many outcomes the binding decides between.
    pub fn outcome_count(&self) -> usize {
        match &self.rule {
            Rule::Threshold { .. } => 2,
            Rule::Buckets(p) => p.len(),
        }
    }

    /// The outcome a value decides; None when no bucket holds it (a corrupt partition).
    pub fn outcome_for(&self, value: i64) -> Option<u8> {
        match &self.rule {
            Rule::Threshold {
                comparator,
                threshold,
            } => Some(decide(value, *comparator, *threshold)),
            Rule::Buckets(p) => outcome_for_value(p, value).map(|i| i as u8),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum OracleError {
    #[error("unknown source {0}")]
    UnknownSource(String),
    #[error(transparent)]
    Feed(#[from] FeedError),
    #[error(transparent)]
    Resolve(#[from] ResolveError),
    #[error("value {0} falls in no outcome of the partition")]
    NoOutcome(i64),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Resolution {
    pub value: i64,
    pub observed_at: i64,
    pub outcome: u8,
}

/// Fetch, guard and decide. `samples` readings are taken and reduced to a guarded
/// median; the newest observed_at is carried so the attestation freshness holds.
pub async fn resolve(
    registry: &FeedRegistry,
    b: &Binding,
    samples: usize,
) -> Result<Resolution, OracleError> {
    let adapter = registry
        .get(&b.source_id)
        .ok_or_else(|| OracleError::UnknownSource(b.source_id.clone()))?;
    let samples = adapter.readings(samples).max(1);
    let mut values = Vec::with_capacity(samples);
    let mut observed_at = 0i64;
    for _ in 0..samples {
        let reading = adapter.fetch(&b.query).await?;
        values.push(reading.value);
        observed_at = observed_at.max(reading.observed_at);
    }
    let value = guarded_median(&values, b.tolerance)?;
    let outcome = b.outcome_for(value).ok_or(OracleError::NoOutcome(value))?;
    Ok(Resolution {
        value,
        observed_at,
        outcome,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;
    use crate::feeds::MockAdapter;

    fn registry_with(value: i64) -> FeedRegistry {
        let mut r = FeedRegistry::new();
        r.register(Arc::new(MockAdapter::fixed("mock", value)));
        r
    }

    #[tokio::test]
    async fn resolves_outcome_from_bound_feed() {
        let reg = registry_with(50);
        let b = Binding::threshold("mock", "x", Comparator::Ge, 10, 0);
        let res = resolve(&reg, &b, 3).await.unwrap();
        assert_eq!(res.value, 50);
        assert_eq!(res.outcome, 0); // 50 >= 10 holds -> outcome A
    }

    #[tokio::test]
    async fn a_bucket_binding_resolves_to_the_bucket_holding_the_value() {
        let reg = registry_with(50);
        let range = |lo: Option<i64>, hi: Option<i64>| WinCondition::Range { lo, hi };
        let mut b = Binding::threshold("mock", "x", Comparator::Ge, 0, 0);
        b.rule = Rule::Buckets(vec![
            range(None, Some(10)),
            range(Some(10), Some(50)),
            range(Some(50), Some(90)),
            range(Some(90), None),
        ]);
        assert_eq!(b.outcome_count(), 4);
        assert_eq!(resolve(&reg, &b, 3).await.unwrap().outcome, 2); // 50 opens the third bucket
                                                                    // A partition with a hole cannot place the value: no outcome, never a guess.
        b.rule = Rule::Buckets(vec![range(None, Some(10)), range(Some(60), None)]);
        assert!(matches!(
            resolve(&reg, &b, 1).await,
            Err(OracleError::NoOutcome(50))
        ));
    }

    #[tokio::test]
    async fn unknown_source_errors() {
        let reg = FeedRegistry::new();
        let b = Binding::threshold("nope", "x", Comparator::Ge, 0, 0);
        assert!(matches!(
            resolve(&reg, &b, 1).await,
            Err(OracleError::UnknownSource(_))
        ));
    }
}
