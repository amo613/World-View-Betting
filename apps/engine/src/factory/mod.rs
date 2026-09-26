//! LLM market factory (spec 0008), the deterministic core. A cheap model authors
//! only the question text and a proposed threshold; everything that touches money
//! or resolvability is decided here in code: the settlement timing, the partition
//! validation (via the shared spec 0007 validator), the undecidedness gate, the
//! near-duplicate hash, the open market cap, and a content deny list (the seed
//! reserve gate of spec 0018 sits in the publish path, which opens the pool). The
//! model output is untrusted data. The OpenRouter call and the on-chain publish
//! are the IO wired at deploy; this module is what makes the factory safe.
use sha2::{Digest, Sha256};

use shared::validation::{validate_partition, PartitionError, WinCondition};

pub mod breaking;
pub mod events;
pub mod external;
pub mod job;
pub mod openrouter;

/// The AI factories' shared pace (as the engineer set it on 2026-09-25: users create
/// most markets): the event and the price factory together write at most
/// FACTORY_AI_MAX_PER_DAY drafts in any 24 hours, spread over the day, and the price
/// factory at most PRICE_SHARE of them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Pace {
    /// The factories' drafts in the last 24 hours (rejected ones free their slot).
    pub made_24h: i64,
    /// Of those, the price factory's.
    pub price_24h: i64,
    /// Seconds since the newest of them; None when there is none.
    pub last_age_secs: Option<i64>,
}

/// The price factory's share of the daily drafts.
pub const PRICE_SHARE: i64 = 2;

/// The drafts one hourly run may write now: one, once the day's quota has room and
/// the last draft is a fair share of the day old (0.8 of 24h / per_day, so hourly runs
/// reach the quota), else none.
pub fn allowance(pace: &Pace, per_day: i64, price: bool) -> usize {
    if per_day <= 0 || pace.made_24h >= per_day || (price && pace.price_24h >= PRICE_SHARE) {
        return 0;
    }
    let gap = 86_400 * 4 / (5 * per_day);
    match pace.last_age_secs {
        Some(age) if age < gap => 0,
        _ => 1,
    }
}

/// Curve/util constant mirrored from the program.
const BPS: u128 = 10_000;

#[derive(Debug, Clone)]
pub struct FactoryConfig {
    pub min_horizon_secs: i64,
    pub max_horizon_secs: i64,
    pub min_trading_window_secs: i64,
    pub min_settle_buffer_secs: i64,
    pub max_outcomes: usize,
    /// The threshold must sit within this share of the current value (bps): close
    /// enough to be in doubt over the horizon, for prices and counts alike.
    pub uncertainty_band_bps: i64,
    pub dedup_threshold_bucket: i64,
    pub dedup_window_unit_secs: i64,
    pub max_open_markets: u32,
}

impl Default for FactoryConfig {
    fn default() -> Self {
        Self {
            min_horizon_secs: 3_600,
            max_horizon_secs: 30 * 24 * 3_600,
            min_trading_window_secs: 1_800,
            min_settle_buffer_secs: 300,
            max_outcomes: 8, // pools take 2..=8 outcomes (spec 0018 AC-9)
            uncertainty_band_bps: 500,
            dedup_threshold_bucket: 10,
            dedup_window_unit_secs: 3_600,
            max_open_markets: 200,
        }
    }
}

/// A data-anchored idea before the model call.
#[derive(Debug, Clone)]
pub struct Seed {
    pub source_id: String,
    pub params_key: String,
    pub threshold: i64,
    pub feed_cadence_secs: u32,
}

/// Code-derived settlement parameters (never authored by the model, AC-2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettlementParams {
    pub resolve_at: i64,
    pub trading_closes_at: i64,
    pub resolution_window_secs: i64,
    pub scale: u8,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DraftError {
    #[error("binding names an unknown feed")]
    UnknownFeed,
    #[error("outcomes do not partition the space: {0}")]
    Partition(String),
    #[error("too many outcomes: {0} (max {1})")]
    TooManyOutcomes(usize, usize),
    #[error("resolve horizon out of range")]
    HorizonOutOfRange,
    #[error("trading window invalid")]
    TradingWindow,
    #[error("market is already decided by the current value")]
    AlreadyDecided,
    #[error("blocked by the content deny list")]
    ContentBlocked,
}

/// Derive settlement timing from the seed's feed cadence and config (AC-2).
pub fn derive_settlement(
    seed: &Seed,
    now: i64,
    scale: u8,
    cfg: &FactoryConfig,
) -> SettlementParams {
    let horizon =
        ((seed.feed_cadence_secs as i64) * 24).clamp(cfg.min_horizon_secs, cfg.max_horizon_secs);
    let resolve_at = now + horizon;
    let buffer = (horizon / 10).max(cfg.min_settle_buffer_secs);
    let trading_closes_at = resolve_at - buffer;
    SettlementParams {
        resolve_at,
        trading_closes_at,
        resolution_window_secs: buffer,
        scale,
    }
}

/// Deterministic validation (AC-3): real feed, a valid partition within the outcome
/// cap, and code-derived timing in range.
pub fn validate_draft(
    feed_exists: bool,
    win_conditions: &[WinCondition],
    params: &SettlementParams,
    now: i64,
    cfg: &FactoryConfig,
) -> Result<(), DraftError> {
    if !feed_exists {
        return Err(DraftError::UnknownFeed);
    }
    if win_conditions.len() > cfg.max_outcomes {
        return Err(DraftError::TooManyOutcomes(
            win_conditions.len(),
            cfg.max_outcomes,
        ));
    }
    validate_partition(win_conditions)
        .map_err(|e: PartitionError| DraftError::Partition(e.to_string()))?;
    let horizon = params.resolve_at - now;
    if horizon < cfg.min_horizon_secs || horizon > cfg.max_horizon_secs {
        return Err(DraftError::HorizonOutOfRange);
    }
    if params.trading_closes_at >= params.resolve_at
        || params.trading_closes_at - now < cfg.min_trading_window_secs
    {
        return Err(DraftError::TradingWindow);
    }
    Ok(())
}

/// Undecidedness gate for a numeric market (AC-5): the threshold sits within the
/// band around the current value (relative, so it fits a $0.25 coin and a $86,000
/// one), and not on it.
pub fn is_undecided(current_value: i64, threshold: i64, cfg: &FactoryConfig) -> bool {
    let gap = (current_value as i128 - threshold as i128).abs();
    gap > 0 && gap * BPS as i128 <= cfg.uncertainty_band_bps as i128 * (current_value as i128).abs()
}

/// Near-duplicate hash (AC-6): source + params key + threshold bucket + resolve
/// window bucket. Two near-identical drafts hash the same. sha256, so a stored hash
/// stays comparable across engine builds and Rust releases.
pub fn dedup_hash(
    source_id: &str,
    params_key: &str,
    threshold: i64,
    resolve_at: i64,
    cfg: &FactoryConfig,
) -> u64 {
    let key = format!(
        "{source_id}|{params_key}|{}|{}",
        threshold / cfg.dedup_threshold_bucket.max(1),
        resolve_at / cfg.dedup_window_unit_secs.max(1)
    );
    let digest = Sha256::digest(key.as_bytes());
    u64::from_be_bytes(digest[..8].try_into().expect("8 bytes"))
}

/// Lightweight content check (AC-12): reject text containing a denied term.
pub fn content_ok(text: &str, deny: &[&str]) -> bool {
    let lower = text.to_lowercase();
    !deny.iter().any(|w| lower.contains(&w.to_lowercase()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_factories_share_ten_a_day_spaced_and_the_price_factory_two() {
        let fresh = Pace::default();
        assert_eq!(allowance(&fresh, 10, false), 1);
        assert_eq!(allowance(&fresh, 10, true), 1);
        // 10 a day: one every 1.92 h, so hourly runs write every second hour.
        let recent = Pace {
            made_24h: 3,
            price_24h: 0,
            last_age_secs: Some(3_600),
        };
        assert_eq!(allowance(&recent, 10, false), 0);
        let due = Pace {
            last_age_secs: Some(2 * 3_600),
            ..recent
        };
        assert_eq!(allowance(&due, 10, false), 1);
        // The quota is full, or the price factory used its share.
        assert_eq!(
            allowance(
                &Pace {
                    made_24h: 10,
                    ..due
                },
                10,
                false
            ),
            0
        );
        let priced = Pace {
            price_24h: 2,
            ..due
        };
        assert_eq!(allowance(&priced, 10, true), 0);
        assert_eq!(allowance(&priced, 10, false), 1);
        assert_eq!(allowance(&due, 0, false), 0);
    }

    fn seed() -> Seed {
        Seed {
            source_id: "gdelt".into(),
            params_key: "conflict:EG".into(),
            threshold: 50,
            feed_cadence_secs: 3_600,
        }
    }
    fn binary() -> Vec<WinCondition> {
        vec![
            WinCondition::Range {
                lo: None,
                hi: Some(50),
            },
            WinCondition::Range {
                lo: Some(50),
                hi: None,
            },
        ]
    }

    #[test]
    fn derives_timing_in_range_and_validates() {
        let cfg = FactoryConfig::default();
        let p = derive_settlement(&seed(), 1_000, 0, &cfg);
        assert!(p.resolve_at > p.trading_closes_at);
        assert!(p.trading_closes_at > 1_000);
        assert!(validate_draft(true, &binary(), &p, 1_000, &cfg).is_ok());
    }

    #[test]
    fn rejects_unknown_feed_bad_partition_and_too_many_outcomes() {
        let cfg = FactoryConfig::default();
        let p = derive_settlement(&seed(), 1_000, 0, &cfg);
        assert_eq!(
            validate_draft(false, &binary(), &p, 1_000, &cfg),
            Err(DraftError::UnknownFeed)
        );
        let gapped = vec![
            WinCondition::Range {
                lo: None,
                hi: Some(10),
            },
            WinCondition::Range {
                lo: Some(20),
                hi: None,
            },
        ];
        assert!(matches!(
            validate_draft(true, &gapped, &p, 1_000, &cfg),
            Err(DraftError::Partition(_))
        ));
        // max_outcomes is 8 now (spec 0010): a 9-way partition trips the cap.
        let mut nine = vec![WinCondition::Range {
            lo: None,
            hi: Some(10),
        }];
        for k in 1..8 {
            nine.push(WinCondition::Range {
                lo: Some(k * 10),
                hi: Some((k + 1) * 10),
            });
        }
        nine.push(WinCondition::Range {
            lo: Some(80),
            hi: None,
        });
        assert_eq!(nine.len(), 9);
        assert_eq!(
            validate_draft(true, &nine, &p, 1_000, &cfg),
            Err(DraftError::TooManyOutcomes(9, 8))
        );
    }

    #[test]
    fn undecidedness_gate() {
        let cfg = FactoryConfig::default();
        assert!(is_undecided(52, 50, &cfg)); // 4 % away, inside the 5 % band
        assert!(!is_undecided(80, 50, &cfg)); // already clearly above
        assert!(!is_undecided(50, 50, &cfg)); // on the value itself
                                              // Prices in e6: $88,000 against $86,664.31 is 1.5 % away; $95,000 is 9.6 %.
        assert!(is_undecided(86_664_310_000, 88_000_000_000, &cfg));
        assert!(!is_undecided(86_664_310_000, 95_000_000_000, &cfg));
    }

    #[test]
    fn dedup_hash_buckets_near_duplicates_together() {
        let cfg = FactoryConfig::default();
        let a = dedup_hash("gdelt", "conflict:EG", 51, 100_000, &cfg);
        let b = dedup_hash("gdelt", "conflict:EG", 54, 100_500, &cfg); // same buckets
        let c = dedup_hash("gdelt", "conflict:EG", 90, 100_000, &cfg); // different threshold bucket
        assert_eq!(a, b);
        assert_ne!(a, c);
    }

    #[test]
    fn the_content_gate() {
        assert!(content_ok(
            "Will conflict events exceed 50?",
            &["slur", "banned"]
        ));
        assert!(!content_ok("This has a BANNED word", &["banned"]));
    }
}
