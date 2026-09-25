//! Community market templates (spec 0009): a user picks a resolvable template and
//! fills typed inputs; the engine maps the comparator and threshold to the canonical
//! win-condition partition (spec 0007) so a user market is as data-resolvable as an
//! AI one. Comparator mapping, typed validation and the anti-spam limiter are pure
//! and tested; the DB-backed draft/grant flow and the pool's seed (spec 0018) are
//! the publish path's.
use shared::validation::{validate_partition, PartitionError, WinCondition};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Comparator {
    Gt,
    Gte,
    Lt,
    Lte,
}

/// Normalize a single-threshold comparator to two canonical half-open buckets
/// (spec 0007 AC-2). Strict comparators shift the integer boundary by one, so the
/// partition is always [None, b) and [b, None). The winning side is decided at
/// resolve time by decide() (spec 0004/0006), not here.
pub fn comparator_to_partition(cmp: Comparator, threshold: i64) -> Vec<WinCondition> {
    let boundary = match cmp {
        Comparator::Gte | Comparator::Lt => threshold,
        Comparator::Gt | Comparator::Lte => threshold + 1,
    };
    vec![
        WinCondition::Range {
            lo: None,
            hi: Some(boundary),
        },
        WinCondition::Range {
            lo: Some(boundary),
            hi: None,
        },
    ]
}

#[derive(Debug, Clone)]
pub struct TemplateInput {
    pub comparator: Comparator,
    pub threshold: i64,
    pub resolve_horizon_secs: i64,
    pub region: Option<String>,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum TemplateError {
    #[error("resolve horizon out of range")]
    HorizonOutOfRange,
    #[error("unknown region")]
    BadRegion,
    #[error("outcomes do not partition the space: {0}")]
    Partition(String),
}

/// Validate a user's template inputs and confirm the produced outcomes partition.
pub fn validate_template_input(
    input: &TemplateInput,
    min_horizon_secs: i64,
    max_horizon_secs: i64,
    known_regions: &[&str],
) -> Result<Vec<WinCondition>, TemplateError> {
    if input.resolve_horizon_secs < min_horizon_secs
        || input.resolve_horizon_secs > max_horizon_secs
    {
        return Err(TemplateError::HorizonOutOfRange);
    }
    if let Some(region) = &input.region {
        if !known_regions.contains(&region.as_str()) {
            return Err(TemplateError::BadRegion);
        }
    }
    let conditions = comparator_to_partition(input.comparator, input.threshold);
    validate_partition(&conditions)
        .map_err(|e: PartitionError| TemplateError::Partition(e.to_string()))?;
    Ok(conditions)
}

/// Anti-spam limiter (spec 0009): allow a creation only if fewer than
/// `max_in_window` creations happened in the trailing window.
pub fn within_rate_limit(
    recent_creation_ts: &[i64],
    now: i64,
    window_secs: i64,
    max_in_window: usize,
) -> bool {
    recent_creation_ts
        .iter()
        .filter(|t| now - **t <= window_secs)
        .count()
        < max_in_window
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comparators_normalize_to_a_valid_partition() {
        for cmp in [
            Comparator::Gt,
            Comparator::Gte,
            Comparator::Lt,
            Comparator::Lte,
        ] {
            let p = comparator_to_partition(cmp, 100);
            assert!(validate_partition(&p).is_ok());
        }
        // strict shifts the boundary
        assert_eq!(
            comparator_to_partition(Comparator::Gt, 100),
            vec![
                WinCondition::Range {
                    lo: None,
                    hi: Some(101)
                },
                WinCondition::Range {
                    lo: Some(101),
                    hi: None
                }
            ]
        );
        assert_eq!(
            comparator_to_partition(Comparator::Gte, 100),
            vec![
                WinCondition::Range {
                    lo: None,
                    hi: Some(100)
                },
                WinCondition::Range {
                    lo: Some(100),
                    hi: None
                }
            ]
        );
    }

    #[test]
    fn validates_horizon_and_region() {
        let base = TemplateInput {
            comparator: Comparator::Gte,
            threshold: 50,
            resolve_horizon_secs: 3_600,
            region: None,
        };
        assert!(validate_template_input(&base, 3_600, 86_400, &[]).is_ok());
        let short = TemplateInput {
            resolve_horizon_secs: 60,
            ..base.clone()
        };
        assert_eq!(
            validate_template_input(&short, 3_600, 86_400, &[]),
            Err(TemplateError::HorizonOutOfRange)
        );
        let bad_region = TemplateInput {
            region: Some("Atlantis".into()),
            ..base.clone()
        };
        assert_eq!(
            validate_template_input(&bad_region, 3_600, 86_400, &["EG", "UP"]),
            Err(TemplateError::BadRegion)
        );
        let ok_region = TemplateInput {
            region: Some("EG".into()),
            ..base
        };
        assert!(validate_template_input(&ok_region, 3_600, 86_400, &["EG", "UP"]).is_ok());
    }

    #[test]
    fn rate_limit_counts_only_the_window() {
        let recent = [100, 200, 900];
        assert!(within_rate_limit(&recent, 1_000, 500, 3)); // only 900 in the 500s window -> 1 < 3
        assert!(!within_rate_limit(&recent, 1_000, 2_000, 3)); // all 3 in window -> not < 3
    }
}
