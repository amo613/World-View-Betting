//! Win-condition partition validator (spec 0007 AC-2). A market cannot open unless
//! its outcomes partition the observable space in one canonical form: a numeric
//! market is contiguous half-open range buckets [lo, hi) (null lo = open low end,
//! null hi = open high end, adjacent buckets sharing the boundary); a categorical
//! market is a closed set of categories plus exactly one catch-all. This makes a
//! zero-or-multi match at resolve mean corruption, never normal operation.
use std::cmp::Ordering;
use std::collections::HashSet;

pub const MAX_OUTCOMES: usize = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WinCondition {
    /// Half-open bucket [lo, hi); None lo = open low end, None hi = open high end.
    Range {
        lo: Option<i64>,
        hi: Option<i64>,
    },
    Category {
        name: String,
    },
    CatchAll,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum PartitionError {
    #[error("a market needs at least two outcomes")]
    TooFew,
    #[error("too many outcomes: {0} (max {MAX_OUTCOMES})")]
    TooMany(usize),
    #[error("range and category outcomes cannot be mixed")]
    Mixed,
    #[error("numeric buckets have a gap or overlap at boundary {0}")]
    NotContiguous(i64),
    #[error("numeric buckets must cover the full line with an open low and open high end")]
    NotFullCover,
    #[error("a categorical market needs exactly one catch-all outcome")]
    CatchAll,
    #[error("duplicate category {0}")]
    DuplicateCategory(String),
}

pub fn validate_partition(conds: &[WinCondition]) -> Result<(), PartitionError> {
    if conds.len() < 2 {
        return Err(PartitionError::TooFew);
    }
    if conds.len() > MAX_OUTCOMES {
        return Err(PartitionError::TooMany(conds.len()));
    }
    let ranges: Vec<(Option<i64>, Option<i64>)> = conds
        .iter()
        .filter_map(|c| match c {
            WinCondition::Range { lo, hi } => Some((*lo, *hi)),
            _ => None,
        })
        .collect();
    let categorical = conds
        .iter()
        .any(|c| matches!(c, WinCondition::Category { .. } | WinCondition::CatchAll));

    if !ranges.is_empty() && categorical {
        return Err(PartitionError::Mixed);
    }
    if !ranges.is_empty() {
        return validate_ranges(&ranges);
    }
    validate_categorical(conds)
}

/// The outcome a value falls in (spec 0017 "the partition maps it to an outcome"):
/// the index of the half open range bucket [lo, hi) holding `value`. None for a
/// categorical partition, or when no bucket holds it (impossible for a validated one).
pub fn outcome_for_value(conds: &[WinCondition], value: i64) -> Option<usize> {
    conds.iter().position(|c| match c {
        WinCondition::Range { lo, hi } => {
            lo.is_none_or(|l| value >= l) && hi.is_none_or(|h| value < h)
        }
        _ => false,
    })
}

/// The outcome a category names, else the catch all.
pub fn outcome_for_category(conds: &[WinCondition], name: &str) -> Option<usize> {
    conds
        .iter()
        .position(
            |c| matches!(c, WinCondition::Category { name: n } if n.eq_ignore_ascii_case(name)),
        )
        .or_else(|| {
            conds
                .iter()
                .position(|c| matches!(c, WinCondition::CatchAll))
        })
}

fn validate_ranges(ranges: &[(Option<i64>, Option<i64>)]) -> Result<(), PartitionError> {
    let mut r = ranges.to_vec();
    // Sort by lo, the open-low (None) bucket first.
    r.sort_by(|a, b| match (a.0, b.0) {
        (None, None) => Ordering::Equal,
        (None, _) => Ordering::Less,
        (_, None) => Ordering::Greater,
        (Some(x), Some(y)) => x.cmp(&y),
    });
    // The full line: the first bucket opens low, the last opens high.
    if r[0].0.is_some() || r[r.len() - 1].1.is_some() {
        return Err(PartitionError::NotFullCover);
    }
    // Every adjacent pair shares its boundary: bucket i's hi equals bucket i+1's lo.
    for i in 0..r.len() - 1 {
        match (r[i].1, r[i + 1].0) {
            (Some(hi), Some(lo)) if hi == lo => continue,
            (Some(hi), _) => return Err(PartitionError::NotContiguous(hi)),
            (None, _) => return Err(PartitionError::NotFullCover), // an open-high bucket that is not last
        }
    }
    Ok(())
}

fn validate_categorical(conds: &[WinCondition]) -> Result<(), PartitionError> {
    let catch_alls = conds
        .iter()
        .filter(|c| matches!(c, WinCondition::CatchAll))
        .count();
    if catch_alls != 1 {
        return Err(PartitionError::CatchAll);
    }
    let mut seen = HashSet::new();
    for c in conds {
        if let WinCondition::Category { name } = c {
            if !seen.insert(name.clone()) {
                return Err(PartitionError::DuplicateCategory(name.clone()));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(lo: Option<i64>, hi: Option<i64>) -> WinCondition {
        WinCondition::Range { lo, hi }
    }
    fn cat(name: &str) -> WinCondition {
        WinCondition::Category { name: name.into() }
    }

    #[test]
    fn valid_binary_and_multi_range() {
        assert!(validate_partition(&[range(None, Some(50)), range(Some(50), None)]).is_ok());
        assert!(validate_partition(&[
            range(None, Some(10)),
            range(Some(10), Some(20)),
            range(Some(20), None)
        ])
        .is_ok());
    }

    #[test]
    fn detects_gaps_and_overlaps_and_open_ends() {
        assert_eq!(
            validate_partition(&[range(None, Some(10)), range(Some(20), None)]),
            Err(PartitionError::NotContiguous(10))
        ); // gap
        assert_eq!(
            validate_partition(&[range(None, Some(20)), range(Some(10), None)]),
            Err(PartitionError::NotContiguous(20))
        ); // overlap
        assert_eq!(
            validate_partition(&[range(Some(0), Some(10)), range(Some(10), None)]),
            Err(PartitionError::NotFullCover)
        ); // no open low
    }

    #[test]
    fn valid_categorical_and_its_failures() {
        assert!(validate_partition(&[cat("win"), cat("draw"), WinCondition::CatchAll]).is_ok());
        assert_eq!(
            validate_partition(&[cat("a"), cat("b")]),
            Err(PartitionError::CatchAll)
        ); // no catch-all
        assert_eq!(
            validate_partition(&[cat("a"), cat("a"), WinCondition::CatchAll]),
            Err(PartitionError::DuplicateCategory("a".into()))
        );
    }

    #[test]
    fn a_value_maps_to_the_bucket_that_holds_it() {
        let p = [
            range(None, Some(10)),
            range(Some(10), Some(20)),
            range(Some(20), None),
        ];
        assert_eq!(outcome_for_value(&p, -5), Some(0));
        assert_eq!(outcome_for_value(&p, 9), Some(0));
        assert_eq!(outcome_for_value(&p, 10), Some(1)); // half open: the boundary is the upper bucket's
        assert_eq!(outcome_for_value(&p, 19), Some(1));
        assert_eq!(outcome_for_value(&p, 20), Some(2));
        assert_eq!(outcome_for_value(&p, i64::MAX), Some(2));
        let c = [cat("win"), cat("draw"), WinCondition::CatchAll];
        assert_eq!(outcome_for_category(&c, "Draw"), Some(1));
        assert_eq!(outcome_for_category(&c, "loss"), Some(2));
        assert_eq!(outcome_for_value(&c, 5), None);
    }

    #[test]
    fn rejects_mixed_and_out_of_bounds() {
        assert_eq!(
            validate_partition(&[range(None, None), cat("a")]),
            Err(PartitionError::Mixed)
        );
        assert_eq!(
            validate_partition(&[range(None, None)]),
            Err(PartitionError::TooFew)
        );
        let many: Vec<WinCondition> = (0..9).map(|_| WinCondition::CatchAll).collect();
        assert_eq!(validate_partition(&many), Err(PartitionError::TooMany(9)));
    }
}
