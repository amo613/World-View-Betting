//! Pure data resolution logic (spec 0004, 0006): fetch a market's bound feed on
//! demand, guard the reading with a median over a few samples, then decide the
//! binary outcome from a comparator and threshold. The oracle only ever reports
//! a value it can defend; nothing here reaches the chain except through a signed
//! attestation.
use serde::{Deserialize, Serialize};

/// Outcome index 0: the bound condition holds. Maps to on chain OUTCOME_A.
pub const OUTCOME_A: u8 = 0;
/// Outcome index 1: the bound condition does not hold. Maps to on chain OUTCOME_B.
pub const OUTCOME_B: u8 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Comparator {
    Ge,
    Gt,
    Le,
    Lt,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ResolveError {
    #[error("no samples to resolve from")]
    NoSamples,
    #[error("sample spread {spread} exceeds tolerance {tolerance}")]
    SpreadTooWide { spread: i64, tolerance: i64 },
}

/// Median of the samples, rejecting a set whose spread (max - min) is wider than
/// `tolerance` (a feed glitch guard). Even counts take the floor of the two mid
/// values, matching the program's floor rounding elsewhere.
pub fn guarded_median(samples: &[i64], tolerance: i64) -> Result<i64, ResolveError> {
    if samples.is_empty() {
        return Err(ResolveError::NoSamples);
    }
    let mut v = samples.to_vec();
    v.sort_unstable();
    let spread = v[v.len() - 1] - v[0];
    if spread > tolerance {
        return Err(ResolveError::SpreadTooWide { spread, tolerance });
    }
    let mid = v.len() / 2;
    Ok(if v.len() % 2 == 1 {
        v[mid]
    } else {
        (v[mid - 1] + v[mid]) / 2
    })
}

/// True when the bound condition holds for `value`.
pub fn condition_holds(value: i64, cmp: Comparator, threshold: i64) -> bool {
    match cmp {
        Comparator::Ge => value >= threshold,
        Comparator::Gt => value > threshold,
        Comparator::Le => value <= threshold,
        Comparator::Lt => value < threshold,
    }
}

/// The winning outcome index for a resolved value.
pub fn decide(value: i64, cmp: Comparator, threshold: i64) -> u8 {
    if condition_holds(value, cmp, threshold) {
        OUTCOME_A
    } else {
        OUTCOME_B
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn median_odd_and_even() {
        assert_eq!(guarded_median(&[5, 1, 3], 100).unwrap(), 3);
        assert_eq!(guarded_median(&[1, 2, 3, 4], 100).unwrap(), 2); // floor of (2+3)/2
        assert_eq!(guarded_median(&[10], 0).unwrap(), 10);
    }

    #[test]
    fn median_rejects_wide_spread_and_empty() {
        assert_eq!(guarded_median(&[], 10), Err(ResolveError::NoSamples));
        assert_eq!(
            guarded_median(&[1, 100], 10),
            Err(ResolveError::SpreadTooWide {
                spread: 99,
                tolerance: 10
            })
        );
    }

    #[test]
    fn decide_maps_comparators_to_outcomes() {
        assert_eq!(decide(10, Comparator::Ge, 10), OUTCOME_A);
        assert_eq!(decide(9, Comparator::Ge, 10), OUTCOME_B);
        assert_eq!(decide(11, Comparator::Gt, 10), OUTCOME_A);
        assert_eq!(decide(10, Comparator::Gt, 10), OUTCOME_B);
        assert_eq!(decide(10, Comparator::Le, 10), OUTCOME_A);
        assert_eq!(decide(9, Comparator::Lt, 10), OUTCOME_A);
        assert_eq!(decide(10, Comparator::Lt, 10), OUTCOME_B);
    }
}
