//! Pure account -> row mapping for the chain mirror (spec 0016 data flow child).
//! The chance per outcome is the pool math of spec 0018 AC-5 (`chain::sync::chance_bps`);
//! amounts stay integer base units rendered as decimal strings (numeric columns).
use anchor_lang::prelude::Pubkey;

use crate::chain::accounts::MarketState;
use crate::chain::sync::chance_bps;

/// Market.status -> the `market_status` enum label (constants.rs order).
pub fn status_label(status: u8) -> &'static str {
    match status {
        0 => "open",
        1 => "suspended",
        2 => "closed",
        3 => "resolved",
        _ => "voided",
    }
}

/// Market.hold_kind -> the `market_hold_kind` enum label; none is NULL.
pub fn hold_label(hold_kind: u8) -> Option<&'static str> {
    match hold_kind {
        1 => Some("early_halt"),
        2 => Some("admin"),
        _ => None,
    }
}

/// A bps chance as the `numeric` probability text the rows store (0..1, 4 places).
pub fn price_text(bps: u16) -> String {
    format!("{:.4}", bps as f64 / 10_000.0)
}

const I32_UNSET: i32 = i32::MIN;

#[derive(Clone, Debug, PartialEq)]
pub struct OutcomeRow {
    pub index: i16,
    /// The chance q_i^2 / sum q^2.
    pub price: String,
    /// q_i, the seed's shares included.
    pub shares_out: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct MarketRow {
    pub pubkey: String,
    pub market_id: String,
    pub status: &'static str,
    pub hold_kind: Option<&'static str>,
    pub resolution_mode: &'static str,
    pub winning_outcome: Option<i16>,
    pub outcome_count: i16,
    pub pool_amount: String,
    pub bonus_amount: String,
    pub seed_shares: String,
    pub seed_cost: String,
    pub cost_basis_total: String,
    /// The settlement, fixed at finalization (None while the market is live).
    pub settlement: Option<SettlementRow>,
    pub creator: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub resolve_at: i64,
    pub trading_closes_at: i64,
    pub opened_ts: i64,
    pub finalized_ts: Option<i64>,
    pub outcomes: Vec<OutcomeRow>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SettlementRow {
    pub payout_mode: i16,
    pub win_pot: String,
    pub win_divisor: String,
    pub refund_pot: String,
    pub refund_divisor: String,
    pub seed_due: String,
}

/// The markets + market_outcomes rows for one Market account.
pub fn market_row(pubkey: &Pubkey, m: &MarketState) -> MarketRow {
    let n = m.outcome_count as usize;
    let chance = chance_bps(m);
    let outcomes = (0..n)
        .map(|i| OutcomeRow {
            index: i as i16,
            price: price_text(chance.get(i).copied().unwrap_or(0)),
            shares_out: m.q[i].to_string(),
        })
        .collect();
    let coord = |e6: i32| {
        if e6 == I32_UNSET {
            None
        } else {
            Some(e6 as f64 / 1_000_000.0)
        }
    };
    let finalized = m.status >= 3;
    MarketRow {
        pubkey: pubkey.to_string(),
        market_id: m.market_id.to_string(),
        status: status_label(m.status),
        hold_kind: hold_label(m.hold_kind),
        resolution_mode: if m.resolution_mode == 1 {
            "optimistic"
        } else {
            "direct"
        },
        winning_outcome: if m.winning_outcome == 255 {
            None
        } else {
            Some(m.winning_outcome as i16)
        },
        outcome_count: m.outcome_count as i16,
        pool_amount: m.pool_amount.to_string(),
        bonus_amount: m.bonus_amount.to_string(),
        seed_shares: m.seed_shares.to_string(),
        seed_cost: m.seed_cost.to_string(),
        cost_basis_total: m.cost_basis_total.to_string(),
        settlement: finalized.then(|| SettlementRow {
            payout_mode: m.payout_mode as i16,
            win_pot: m.win_pot.to_string(),
            win_divisor: m.win_divisor.to_string(),
            refund_pot: m.refund_pot.to_string(),
            refund_divisor: m.refund_divisor.to_string(),
            seed_due: m.seed_due.to_string(),
        }),
        creator: if m.creator == Pubkey::default() {
            None
        } else {
            Some(m.creator.to_string())
        },
        latitude: coord(m.latitude_e6),
        longitude: coord(m.longitude_e6),
        resolve_at: m.resolve_at,
        trading_closes_at: m.trading_closes_at,
        opened_ts: m.opened_ts,
        finalized_ts: (finalized && m.finalized_ts > 0).then_some(m.finalized_ts),
        outcomes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain::accounts::market_fixture;

    #[test]
    fn a_pool_becomes_a_row_with_the_chance_and_q() {
        let mut m = market_fixture(7, 1, 1_000);
        // The spec 0018 walk through: a first 10 tUSDC bet (no fee) on a 10/10 seed.
        m.q[0] = 10_000_000 + pool::buy_shares(&[10_000_000, 10_000_000], 0, 10_000_000).unwrap();
        m.pool_amount = 23_992_136;
        m.bonus_amount = 37_500;
        m.hold_kind = 1;
        m.latitude_e6 = 52_520_000;
        m.longitude_e6 = 13_405_000;
        let r = market_row(&Pubkey::new_unique(), &m);
        assert_eq!(
            (r.market_id.as_str(), r.status, r.hold_kind),
            ("7", "suspended", Some("early_halt"))
        );
        assert_eq!(r.resolution_mode, "direct");
        assert_eq!(r.outcomes.len(), 2);
        assert_eq!(r.outcomes[0].price, "0.8284");
        assert_eq!(r.outcomes[0].shares_out, m.q[0].to_string());
        assert_eq!(
            (r.pool_amount.as_str(), r.bonus_amount.as_str()),
            ("23992136", "37500")
        );
        assert_eq!((r.latitude, r.longitude), (Some(52.52), Some(13.405)));
        assert_eq!(r.settlement, None);
        assert_eq!(r.finalized_ts, None);
    }

    #[test]
    fn a_resolved_pool_carries_its_settlement_and_unset_coordinates_are_null() {
        let mut m = market_fixture(8, 3, 1_000);
        m.winning_outcome = 1;
        m.finalized_ts = 1_800_000_500;
        m.payout_mode = 1;
        m.win_pot = 30;
        m.win_divisor = 20;
        m.seed_due = 9;
        m.latitude_e6 = i32::MIN;
        m.creator = Pubkey::new_unique();
        m.resolution_mode = 1;
        let r = market_row(&Pubkey::new_unique(), &m);
        assert_eq!(
            (r.status, r.winning_outcome, r.resolution_mode),
            ("resolved", Some(1), "optimistic")
        );
        let st = r.settlement.unwrap();
        assert_eq!(
            (st.payout_mode, st.win_pot.as_str(), st.seed_due.as_str()),
            (1, "30", "9")
        );
        assert_eq!(r.latitude, None);
        assert_eq!(r.finalized_ts, Some(1_800_000_500));
        assert!(r.creator.is_some());
    }

    #[test]
    fn labels_follow_the_program_codes() {
        assert_eq!(price_text(5050), "0.5050");
        assert_eq!(status_label(2), "closed");
        assert_eq!(status_label(4), "voided");
        assert_eq!(hold_label(0), None);
        assert_eq!(hold_label(2), Some("admin"));
    }
}
