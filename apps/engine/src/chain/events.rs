//! The program's own event types (programs/market/src/events.rs) and the decoder
//! for Anchor's `Program data: <base64>` log lines: the 8 byte event discriminator
//! followed by the borsh payload. The indexer builds every mirror row from these
//! (spec 0016: events carry the rows), the same rows the web submit path writes
//! from the same events.
use anchor_lang::{AnchorDeserialize, Discriminator};
use base64::Engine as _;

pub use market::events::{
    Claimed, DisputeDecided, DisputeExpired, ExitOrderCancelled, ExitOrderExecuted,
    ExitOrderPlaced, MarketClosed, MarketOpened, MarketResolved, MarketStatusChanged, MarketVoided,
    ProposalCreated, ProposalDisputed, ProposalFinalized, ReserveFunded, SessionCreated,
    SessionRevoked, Traded,
};

const PROGRAM_DATA: &str = "Program data: ";

/// The live outcome count of a trade: its market's q vector has zero past it.
pub fn trade_outcome_count(t: &Traded) -> usize {
    t.q_after
        .iter()
        .rposition(|&q| q != 0)
        .map(|i| i + 1)
        .unwrap_or(0)
        .max(2)
}

macro_rules! program_events {
    ($($name:ident),* $(,)?) => {
        #[derive(Clone, Debug, PartialEq, Eq)]
        pub enum ProgramEvent {
            $($name($name),)*
        }

        impl ProgramEvent {
            pub fn name(&self) -> &'static str {
                match self {
                    $(ProgramEvent::$name(_) => stringify!($name),)*
                }
            }
        }

        fn decode_one(bytes: &[u8]) -> Option<ProgramEvent> {
            if bytes.len() < 8 {
                return None;
            }
            let (disc, body) = bytes.split_at(8);
            $(
                if disc == <$name as Discriminator>::DISCRIMINATOR {
                    return $name::try_from_slice(body).ok().map(ProgramEvent::$name);
                }
            )*
            None
        }
    };
}

program_events!(
    MarketOpened,
    Traded,
    MarketStatusChanged,
    MarketResolved,
    MarketVoided,
    Claimed,
    MarketClosed,
    ReserveFunded,
    SessionCreated,
    SessionRevoked,
    ProposalCreated,
    ProposalDisputed,
    ProposalFinalized,
    DisputeDecided,
    DisputeExpired,
    ExitOrderPlaced,
    ExitOrderCancelled,
    ExitOrderExecuted,
);

/// The market program's own events in a transaction's logs, in order. A `Program
/// data:` line counts only while the market program is the innermost running
/// program (tracked from the `invoke` / `success` / `failed` lines, as Anchor's
/// EventParser does), so another program in the same transaction cannot forge
/// market events. Unknown events and non event lines are skipped.
pub fn decode_events(logs: &[String]) -> Vec<ProgramEvent> {
    let ours = crate::chain::program::program_id().to_string();
    let mut stack: Vec<&str> = Vec::new();
    let mut out = Vec::new();
    for line in logs {
        if let Some(b64) = line.strip_prefix(PROGRAM_DATA) {
            if stack.last() == Some(&ours.as_str()) {
                if let Some(ev) = base64::engine::general_purpose::STANDARD
                    .decode(b64.trim())
                    .ok()
                    .and_then(|bytes| decode_one(&bytes))
                {
                    out.push(ev);
                }
            }
            continue;
        }
        let Some((id, tail)) = line
            .strip_prefix("Program ")
            .and_then(|r| r.split_once(' '))
        else {
            continue;
        };
        if tail.starts_with("invoke [") {
            stack.push(id);
        } else if tail == "success" || tail.starts_with("failed") {
            stack.pop();
        }
    }
    out
}

#[cfg(test)]
pub mod fixtures {
    use super::*;
    use anchor_lang::prelude::Pubkey;
    use anchor_lang::AnchorSerialize;

    /// One `Program data:` line for an event.
    pub fn log_line<T: AnchorSerialize + Discriminator>(ev: &T) -> String {
        let mut bytes = T::DISCRIMINATOR.to_vec();
        ev.serialize(&mut bytes).unwrap();
        format!(
            "{PROGRAM_DATA}{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        )
    }

    pub fn traded(market: Pubkey, owner: Pubkey) -> Traded {
        let mut q_after = [0u64; 8];
        q_after[0] = 21_970_562;
        q_after[1] = 10_000_000;
        let mut prices = [0u16; 8];
        prices[0] = 8_284;
        prices[1] = 1_715;
        Traded {
            market,
            owner,
            outcome: 0,
            kind: 0,
            shares: 11_970_562,
            amount: 10_000_000,
            price_bps: 8_228,
            fee: 150_000,
            pool_fee: 37_500,
            creator_fee: 0,
            reserve_fee: 0,
            treasury_fee: 112_500,
            cost_basis_removed: 0,
            prices_bps_after: prices,
            q_after,
            pool_amount_after: 23_992_136,
            bonus_amount_after: 37_500,
            shares_after: 11_970_562,
            cost_basis_after: 9_850_000,
            timestamp: 1_800_000_000,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::{log_line, traded};
    use super::*;
    use anchor_lang::prelude::Pubkey;

    fn ours() -> String {
        crate::chain::program::program_id().to_string()
    }

    #[test]
    fn decodes_a_traded_line_and_skips_other_log_lines() {
        let ev = traded(Pubkey::new_unique(), Pubkey::new_unique());
        let logs = vec![
            format!("Program {} invoke [1]", ours()),
            "Program log: Instruction: Buy".to_string(),
            log_line(&ev),
            format!("Program {} success", ours()),
        ];
        let out = decode_events(&logs);
        assert_eq!(out, vec![ProgramEvent::Traded(ev.clone())]);
        assert_eq!(trade_outcome_count(&ev), 2);
    }

    #[test]
    fn decodes_the_pool_and_proposal_events_in_order() {
        let m = Pubkey::new_unique();
        let w = Pubkey::new_unique();
        let p = Pubkey::new_unique();
        let logs = vec![
            format!("Program {} invoke [1]", ours()),
            log_line(&MarketOpened {
                market: m,
                market_id: 7,
                outcome_count: 3,
                resolution_mode: 1,
                seed_shares: 10_000_000,
                seed_cost: 17_320_509,
                resolve_at: 10,
                trading_closes_at: 5,
                creator: Pubkey::default(),
                timestamp: 1,
            }),
            log_line(&MarketStatusChanged {
                market: m,
                status: 1,
                hold_kind: 1,
                timestamp: 2,
            }),
            log_line(&ProposalCreated {
                market: m,
                proposal: p,
                round: 0,
                proposer: w,
                outcome: 1,
                observed_value: 42,
                evidence_hash: [9u8; 32],
                bond: 10_000_000,
                is_early: true,
                proposed_at: 3,
                challenge_ends_at: 7_203,
            }),
            log_line(&ProposalDisputed {
                market: m,
                proposal: p,
                round: 0,
                disputer: w,
                bond: 10_000_000,
                reason_hash: [1u8; 32],
                disputed_at: 4,
            }),
            log_line(&DisputeDecided {
                market: m,
                proposal: p,
                round: 0,
                decision: 2,
                outcome: 2,
                to_disputer: 15_000_000,
                to_reserve: 5_000_000,
                timestamp: 5,
            }),
            log_line(&MarketResolved {
                market: m,
                winning_outcome: 2,
                observed_value: 42,
                path: 2,
                pot: 30_000_000,
                payout_mode: 1,
                win_pot: 30_000_000,
                win_divisor: 20_000_000,
                refund_pot: 0,
                refund_divisor: 0,
                seed_due: 12_000_000,
                timestamp: 5,
            }),
            log_line(&Claimed {
                market: m,
                owner: w,
                payout: 5,
                outcome: 2,
                shares_redeemed: 3,
                cost_basis: 4,
                timestamp: 6,
            }),
            log_line(&MarketClosed {
                market: m,
                market_id: 7,
                dust: 1,
                timestamp: 7,
            }),
            format!("Program {} success", ours()),
        ];
        let names: Vec<&str> = decode_events(&logs).iter().map(|e| e.name()).collect();
        assert_eq!(
            names,
            vec![
                "MarketOpened",
                "MarketStatusChanged",
                "ProposalCreated",
                "ProposalDisputed",
                "DisputeDecided",
                "MarketResolved",
                "Claimed",
                "MarketClosed"
            ]
        );
    }

    #[test]
    fn a_truncated_or_unknown_payload_is_skipped() {
        let mut bytes = <Traded as Discriminator>::DISCRIMINATOR.to_vec();
        bytes.extend_from_slice(&[1, 2, 3]);
        let bad = format!(
            "{PROGRAM_DATA}{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        );
        let unknown = format!(
            "{PROGRAM_DATA}{}",
            base64::engine::general_purpose::STANDARD.encode([9u8; 40])
        );
        assert!(decode_events(&[
            format!("Program {} invoke [1]", ours()),
            bad,
            unknown,
            "Program data: not base64!!".into(),
            format!("Program {} success", ours()),
        ])
        .is_empty());
    }

    #[test]
    fn an_event_logged_by_another_program_is_not_ours() {
        let forged = log_line(&traded(Pubkey::new_unique(), Pubkey::new_unique()));
        let logs = vec![
            format!("Program {} invoke [1]", ours()),
            "Program Attacker1111111111111111111111111111111111 invoke [2]".to_string(),
            forged.clone(),
            "Program Attacker1111111111111111111111111111111111 success".to_string(),
            format!("Program {} success", ours()),
            "Program Attacker1111111111111111111111111111111111 invoke [1]".to_string(),
            forged,
            "Program Attacker1111111111111111111111111111111111 success".to_string(),
        ];
        assert!(decode_events(&logs).is_empty());
    }

    #[test]
    fn the_outcome_count_follows_the_q_vector() {
        let mut ev = traded(Pubkey::new_unique(), Pubkey::new_unique());
        ev.q_after = [1, 2, 3, 0, 0, 0, 0, 0];
        assert_eq!(trade_outcome_count(&ev), 3);
        ev.q_after = [0; 8];
        assert_eq!(trade_outcome_count(&ev), 2);
    }
}
