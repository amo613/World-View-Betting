//! The optimistic agent's decisions (spec 0017 AC-13 to AC-19 and the hold table of
//! the optimistic child), pure so every edge is tested without a chain: the per kind
//! hold before proposing, what one pass does with a market and its live proposal,
//! when an outcome can no longer flip (early proposals), escalation and the dispute
//! alarms.
use market::constants::{HOLD_ADMIN, MODE_OPTIMISTIC, PROPOSAL_DISPUTED, PROPOSAL_IN_CHALLENGE};
use shared::resolution::{decide, Comparator};
use shared::validation::{outcome_for_value, WinCondition};

use crate::chain::accounts::{MarketState, ProposalState};
use crate::oracle::{Binding, Rule};

/// How long after `resolve_at` a kind waits before it proposes (data completeness).
pub fn hold_secs(kind: &str) -> i64 {
    match kind {
        "truth_posts" => 20 * 60,         // the mirror's lag
        "executive_orders" => 24 * 3_600, // a No waits for late postings
        "econ_release" => 15 * 60,
        "attention" => 24 * 3_600, // a day's views are complete the next day
        "free_form" => 3_600,
        // Launch Library marks a lift off within minutes; give it half an hour.
        "launch" => 30 * 60,
        // A mention count waits for a stable transcript (its own gate); votes, polls,
        // sports results and hazards propose with their record.
        _ => 0,
    }
}

/// How often a kind that waits for its source is checked again (a mention market's
/// transcript every 15 minutes); None: the growing spec 0007 backoff.
pub fn check_every_secs(kind: &str) -> Option<i64> {
    (kind == "mention_count").then_some(15 * 60)
}

/// The longest hold of the table; the startup timeout check needs it (AC-19).
pub const LONGEST_HOLD_SECS: i64 = 24 * 3_600;

/// How long a record must stay absent after the deadline before "it did not happen"
/// is proposed: DAWUM, the NHC and abgeordnetenwatch publish with a lag.
pub const ABSENT_SLACK_SECS: i64 = 6 * 3_600;

/// Whether a source with no record after the deadline means the event did not happen,
/// so the `by_date` yes/no market resolves No (spec 0017 AC-2): no poll published in
/// the window, a storm gone without reaching the mark, a vote never held. Only where a
/// zero reading is that No; a Kp window or a day's views without data stay open.
pub fn absent_means_no(kind: &str, binding: &Binding) -> bool {
    let absent_kind = match kind {
        "poll_threshold" | "vote_result" => true,
        "hazard" => binding.query.starts_with("storm:"),
        _ => false,
    };
    absent_kind && binding.outcome_count() == 2 && binding.outcome_for(0) == Some(1)
}

/// What one pass does with an optimistic market.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Idle,
    /// The live proposal's challenge window passed without a dispute (AC-16).
    Finalize,
    /// The live proposal's dispute outlived the timeout (AC-18).
    Expire,
    /// The hold after `resolve_at` has passed and nothing is proposed yet.
    Propose,
    /// No proposal by the end of the grace: void as non resolvable (AC-19).
    Void,
}

/// The step for a market, from the chain's market and live proposal. The cranks run
/// whatever the hold; an admin hold pauses proposing and the grace (spec 0018 AC-6).
pub fn next_step(
    m: &MarketState,
    live: Option<&ProposalState>,
    dispute_timeout_secs: i64,
    hold: i64,
    grace: i64,
    now: i64,
) -> Step {
    if m.resolution_mode != MODE_OPTIMISTIC || m.is_final() {
        return Step::Idle;
    }
    if m.proposal_live {
        return match live {
            Some(p) if p.status == PROPOSAL_IN_CHALLENGE && now >= p.challenge_ends_at => {
                Step::Finalize
            }
            Some(p)
                if p.status == PROPOSAL_DISPUTED && now >= p.disputed_at + dispute_timeout_secs =>
            {
                Step::Expire
            }
            _ => Step::Idle,
        };
    }
    if m.hold_kind == HOLD_ADMIN {
        return Step::Idle;
    }
    let due = m.resolve_at + hold;
    if now < due {
        Step::Idle
    } else if now >= due + grace {
        Step::Void
    } else {
        Step::Propose
    }
}

/// At half the grace without a proposal the market enters the admin's escalation
/// queue (AC-19); the admin may propose.
pub fn half_grace_passed(m: &MarketState, hold: i64, grace: i64, now: i64) -> bool {
    m.resolution_mode == MODE_OPTIMISTIC
        && !m.is_final()
        && !m.proposal_live
        && now >= m.resolve_at + hold + grace / 2
}

/// The outcome a count that only grows can no longer leave (AC-15): its value lies
/// in the outcome open to the top. None while the outcome could still flip.
pub fn settled_early(binding: &Binding, value: i64) -> Option<u8> {
    match &binding.rule {
        Rule::Threshold {
            comparator,
            threshold,
        } => {
            let outcome = decide(value, *comparator, *threshold);
            match comparator {
                // "at least / more than N": a reached Yes stays Yes.
                Comparator::Ge | Comparator::Gt => (outcome == 0).then_some(0),
                // "at most / fewer than N": a passed limit makes No final.
                Comparator::Le | Comparator::Lt => (outcome == 1).then_some(1),
            }
        }
        Rule::Buckets(p) => {
            let i = outcome_for_value(p, value)?;
            matches!(p[i], WinCondition::Range { hi: None, .. }).then_some(i as u8)
        }
    }
}

/// How close a count is to deciding: the posts still needed for the next outcome
/// boundary above it (AC-8 polls every 60 seconds within 2 of a threshold).
pub fn distance_to_boundary(binding: &Binding, value: i64) -> Option<i64> {
    let bounds: Vec<i64> = match &binding.rule {
        Rule::Threshold {
            comparator,
            threshold,
        } => vec![match comparator {
            Comparator::Ge | Comparator::Lt => *threshold,
            Comparator::Gt | Comparator::Le => threshold + 1,
        }],
        Rule::Buckets(p) => p
            .iter()
            .filter_map(|c| match c {
                WinCondition::Range { lo: Some(lo), .. } => Some(*lo),
                _ => None,
            })
            .collect(),
    };
    bounds
        .into_iter()
        .filter(|b| *b > value)
        .map(|b| b - value)
        .min()
}

/// The alarm an open dispute has reached (AC-23): 24 after a day, 48 after two.
pub fn alarm_level(disputed_at: i64, now: i64) -> i16 {
    let age = now - disputed_at;
    if age >= 48 * 3_600 {
        48
    } else if age >= 24 * 3_600 {
        24
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain::accounts::market_fixture;
    use market::constants::{
        HOLD_EARLY, MARKET_CLOSED, MARKET_OPEN, MARKET_RESOLVED, MARKET_SUSPENDED,
    };

    const GRACE: i64 = 24 * 3_600;
    const DISPUTE: i64 = 72 * 3_600;

    fn optimistic(status: u8, resolve_at: i64) -> MarketState {
        let mut m = market_fixture(1, status, resolve_at);
        m.resolution_mode = MODE_OPTIMISTIC;
        m
    }

    fn proposal(status: u8, challenge_ends_at: i64, disputed_at: i64) -> ProposalState {
        ProposalState {
            market: Default::default(),
            round: 0,
            proposer: Default::default(),
            outcome: 0,
            status,
            is_early: false,
            bump: 0,
            observed_value: 0,
            evidence_hash: [0; 32],
            bond: 0,
            proposed_at: 0,
            challenge_ends_at,
            disputer: Default::default(),
            dispute_bond: 0,
            reason_hash: [0; 32],
            disputed_at,
            _padding: [0; 32],
        }
    }

    #[test]
    fn the_hold_table_follows_the_spec_and_the_longest_hold_bounds_it() {
        assert_eq!(hold_secs("truth_posts"), 1_200);
        assert_eq!(hold_secs("executive_orders"), 86_400);
        assert_eq!(hold_secs("econ_release"), 900);
        assert_eq!(hold_secs("free_form"), 3_600);
        assert_eq!(hold_secs("vote_result"), 0);
        for k in [
            "truth_posts",
            "mention_count",
            "executive_orders",
            "vote_result",
            "poll_threshold",
            "sports_result",
            "econ_release",
            "hazard",
            "attention",
            "free_form",
        ] {
            assert!(hold_secs(k) <= LONGEST_HOLD_SECS, "{k}");
        }
    }

    #[test]
    fn direct_and_final_markets_are_never_touched() {
        let direct = market_fixture(1, MARKET_CLOSED, 100);
        assert_eq!(
            next_step(&direct, None, DISPUTE, 0, GRACE, 10_000),
            Step::Idle
        );
        let done = optimistic(MARKET_RESOLVED, 100);
        assert_eq!(
            next_step(&done, None, DISPUTE, 0, GRACE, 10_000),
            Step::Idle
        );
    }

    #[test]
    fn proposes_only_after_the_hold_and_voids_after_the_grace_counted_from_the_hold() {
        let m = optimistic(MARKET_CLOSED, 1_000);
        let hold = 1_200;
        assert_eq!(next_step(&m, None, DISPUTE, hold, GRACE, 999), Step::Idle);
        assert_eq!(next_step(&m, None, DISPUTE, hold, GRACE, 2_199), Step::Idle);
        assert_eq!(
            next_step(&m, None, DISPUTE, hold, GRACE, 2_200),
            Step::Propose
        );
        assert_eq!(
            next_step(&m, None, DISPUTE, hold, GRACE, 2_200 + GRACE - 1),
            Step::Propose
        );
        assert_eq!(
            next_step(&m, None, DISPUTE, hold, GRACE, 2_200 + GRACE),
            Step::Void
        );
    }

    #[test]
    fn an_admin_hold_pauses_proposing_and_the_grace_but_an_early_halt_does_not() {
        let mut m = optimistic(MARKET_SUSPENDED, 1_000);
        m.hold_kind = HOLD_ADMIN;
        assert_eq!(
            next_step(&m, None, DISPUTE, 0, GRACE, 1_000 + GRACE * 3),
            Step::Idle
        );
        m.hold_kind = HOLD_EARLY;
        assert_eq!(next_step(&m, None, DISPUTE, 0, GRACE, 1_000), Step::Propose);
    }

    #[test]
    fn a_live_proposal_finalizes_after_its_window_and_expires_after_the_dispute_timeout() {
        let mut m = optimistic(MARKET_SUSPENDED, 1_000);
        m.proposal_live = true;
        let open = proposal(PROPOSAL_IN_CHALLENGE, 5_000, 0);
        assert_eq!(
            next_step(&m, Some(&open), DISPUTE, 0, GRACE, 4_999),
            Step::Idle
        );
        assert_eq!(
            next_step(&m, Some(&open), DISPUTE, 0, GRACE, 5_000),
            Step::Finalize
        );
        let disputed = proposal(PROPOSAL_DISPUTED, 5_000, 4_000);
        assert_eq!(
            next_step(&m, Some(&disputed), DISPUTE, 0, GRACE, 4_000 + DISPUTE - 1),
            Step::Idle
        );
        assert_eq!(
            next_step(&m, Some(&disputed), DISPUTE, 0, GRACE, 4_000 + DISPUTE),
            Step::Expire
        );
        // A live proposal is never voided by the grace, and an unreadable one waits.
        assert_eq!(
            next_step(&m, None, DISPUTE, 0, GRACE, 1_000 + GRACE * 9),
            Step::Idle
        );
        // An admin hold does not stop the permissionless cranks.
        m.hold_kind = HOLD_ADMIN;
        assert_eq!(
            next_step(&m, Some(&open), DISPUTE, 0, GRACE, 5_000),
            Step::Finalize
        );
    }

    #[test]
    fn half_grace_escalates_only_without_a_proposal() {
        let mut m = optimistic(MARKET_OPEN, 1_000);
        assert!(!half_grace_passed(&m, 1_200, GRACE, 2_200 + GRACE / 2 - 1));
        assert!(half_grace_passed(&m, 1_200, GRACE, 2_200 + GRACE / 2));
        m.proposal_live = true;
        assert!(!half_grace_passed(&m, 1_200, GRACE, 2_200 + GRACE));
    }

    #[test]
    fn early_settlement_needs_an_outcome_open_to_the_top() {
        let at_least_15 = Binding::threshold("truthsocial_mirror", "q", Comparator::Ge, 15, 0);
        assert_eq!(settled_early(&at_least_15, 14), None);
        assert_eq!(settled_early(&at_least_15, 15), Some(0));
        let more_than_15 = Binding::threshold("x", "q", Comparator::Gt, 15, 0);
        assert_eq!(settled_early(&more_than_15, 15), None);
        assert_eq!(settled_early(&more_than_15, 16), Some(0));
        let fewer_than_5 = Binding::threshold("x", "q", Comparator::Lt, 5, 0);
        assert_eq!(settled_early(&fewer_than_5, 4), None);
        assert_eq!(settled_early(&fewer_than_5, 5), Some(1));
        let ranges = Binding {
            source_id: "x".into(),
            query: "q".into(),
            rule: Rule::Buckets(vec![
                WinCondition::Range {
                    lo: None,
                    hi: Some(10),
                },
                WinCondition::Range {
                    lo: Some(10),
                    hi: Some(20),
                },
                WinCondition::Range {
                    lo: Some(20),
                    hi: None,
                },
            ]),
            tolerance: 0,
        };
        assert_eq!(settled_early(&ranges, 15), None);
        assert_eq!(settled_early(&ranges, 20), Some(2));
    }

    #[test]
    fn the_distance_counts_up_to_the_next_boundary() {
        let at_least_15 = Binding::threshold("x", "q", Comparator::Ge, 15, 0);
        assert_eq!(distance_to_boundary(&at_least_15, 13), Some(2));
        assert_eq!(distance_to_boundary(&at_least_15, 15), None);
        let more_than_15 = Binding::threshold("x", "q", Comparator::Gt, 15, 0);
        assert_eq!(distance_to_boundary(&more_than_15, 15), Some(1));
    }

    #[test]
    fn an_absent_record_means_no_only_where_nothing_happened_is_a_no() {
        let afd_30 = Binding::threshold(
            "dawum",
            "parliament=0;institute=5;party=7;after=2026-09-22",
            Comparator::Ge,
            300,
            0,
        );
        assert!(absent_means_no("poll_threshold", &afd_30));
        assert!(absent_means_no(
            "vote_result",
            &Binding::threshold("abgeordnetenwatch", "poll=6123", Comparator::Ge, 1, 0)
        ));
        let cat5 = Binding::threshold("hazards", "storm:polo", Comparator::Ge, 5, 0);
        assert!(absent_means_no("hazard", &cat5));
        // A Kp window without readings, a day's views or a count stay open (escalated, never guessed).
        assert!(!absent_means_no(
            "hazard",
            &Binding::threshold("hazards", "kp:1..2", Comparator::Ge, 700, 0)
        ));
        assert!(!absent_means_no(
            "attention",
            &Binding::threshold(
                "attention",
                "wiki:en.wikipedia/X:20260925",
                Comparator::Ge,
                1,
                0
            )
        ));
        assert!(!absent_means_no(
            "sports_result",
            &Binding::threshold("sports", "nhl:1:2", Comparator::Gt, 0, 0)
        ));
        // "at most N": a zero reading would be Yes, so absence proves nothing.
        assert!(!absent_means_no(
            "poll_threshold",
            &Binding::threshold("dawum", "q", Comparator::Le, 300, 0)
        ));
        let ranges = Binding {
            source_id: "dawum".into(),
            query: "q".into(),
            rule: Rule::Buckets(vec![
                WinCondition::Range {
                    lo: None,
                    hi: Some(300),
                },
                WinCondition::Range {
                    lo: Some(300),
                    hi: None,
                },
            ]),
            tolerance: 0,
        };
        assert!(!absent_means_no("poll_threshold", &ranges));
    }

    #[test]
    fn alarms_rise_at_24_and_48_hours() {
        assert_eq!(alarm_level(0, 24 * 3_600 - 1), 0);
        assert_eq!(alarm_level(0, 24 * 3_600), 24);
        assert_eq!(alarm_level(0, 48 * 3_600), 48);
    }
}
