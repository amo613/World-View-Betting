//! The program's own account types (programs/market/src/state.rs), decoded with
//! Anchor's discriminator check. The engine depends on the program crate, so a
//! layout change can never drift into a stale copy here.
#[cfg(test)]
use anchor_lang::prelude::Pubkey;
use anchor_lang::{AccountDeserialize, Discriminator};

pub use market::state::{
    Config as ConfigState, ExitOrder as ExitOrderState, Market as MarketState,
    Position as PositionState, Proposal as ProposalState, Session as SessionState,
};

/// Anchor account discriminator of one of the program's account types.
pub fn discriminator_of<T: Discriminator>() -> [u8; 8] {
    T::DISCRIMINATOR
        .try_into()
        .expect("an Anchor discriminator is 8 bytes")
}

/// Anchor account discriminator by name: sha256("account:<Name>")[..8].
pub fn account_discriminator(name: &str) -> [u8; 8] {
    use sha2::{Digest, Sha256};
    let hash = Sha256::digest(format!("account:{name}").as_bytes());
    let mut out = [0u8; 8];
    out.copy_from_slice(&hash[..8]);
    out
}

#[derive(Debug, thiserror::Error)]
pub enum DecodeError {
    #[error("account decode failed: {0}")]
    Anchor(String),
}

fn decode<T: AccountDeserialize>(data: &[u8]) -> Result<T, DecodeError> {
    T::try_deserialize(&mut &data[..]).map_err(|e| DecodeError::Anchor(e.to_string()))
}

pub fn decode_config(data: &[u8]) -> Result<ConfigState, DecodeError> {
    decode(data)
}
pub fn decode_market(data: &[u8]) -> Result<MarketState, DecodeError> {
    decode(data)
}
pub fn decode_position(data: &[u8]) -> Result<PositionState, DecodeError> {
    decode(data)
}
pub fn decode_session(data: &[u8]) -> Result<SessionState, DecodeError> {
    decode(data)
}
pub fn decode_proposal(data: &[u8]) -> Result<ProposalState, DecodeError> {
    decode(data)
}
pub fn decode_exit_order(data: &[u8]) -> Result<ExitOrderState, DecodeError> {
    decode(data)
}

/// The live outcomes of a pool: `q[0..outcome_count]`.
pub fn live_q(m: &MarketState) -> &[u64] {
    &m.q[..m.outcome_count as usize]
}

/// Test fixtures shared across the crate's test modules (cfg(test) is crate wide).
#[cfg(test)]
pub fn config_fixture(keeper: Pubkey, oracle: Pubkey) -> ConfigState {
    ConfigState {
        admin: Pubkey::new_unique(),
        keeper_authority: keeper,
        oracle_pubkey: oracle,
        usdc_mint: Pubkey::new_unique(),
        treasury_usdc: Pubkey::new_unique(),
        collateral_vault: Pubkey::new_unique(),
        seed_reserve: Pubkey::new_unique(),
        total_booked: 0,
        reserve_target: 500_000_000,
        seed_shares_per_outcome: 10_000_000,
        seed_min: 1_000_000,
        seed_max: 100_000_000,
        proposal_bond: 10_000_000,
        max_staleness_secs: 3_600,
        force_void_timeout_secs: 7 * 24 * 3_600,
        challenge_window_secs: 7_200,
        dispute_timeout_secs: 72 * 3_600,
        trading_fee_bps: 150,
        fee_platform_bps: 5_000,
        fee_pool_bps: 2_500,
        fee_creator_bps: 2_500,
        bond_pot_bps: 100,
        paused: false,
        bump: 255,
        _padding: [0u8; 64],
    }
}

/// A fresh yes/no pool seeded with 10 shares per outcome.
#[cfg(test)]
pub fn market_fixture(market_id: u64, status: u8, resolve_at: i64) -> MarketState {
    let mut q = [0u64; 8];
    q[0] = 10_000_000;
    q[1] = 10_000_000;
    MarketState {
        market_id,
        status,
        hold_kind: 0,
        outcome_count: 2,
        winning_outcome: 255,
        resolution_mode: 0,
        proposal_live: false,
        void_reason: 0,
        payout_mode: 0,
        bump: 254,
        proposal_round: 0,
        open_positions: 0,
        q,
        seed_shares: 10_000_000,
        seed_cost: 14_142_136,
        pool_amount: 14_142_136,
        bonus_amount: 0,
        cost_basis_total: 0,
        paid_out: 0,
        win_pot: 0,
        win_divisor: 0,
        refund_pot: 0,
        refund_divisor: 0,
        seed_due: 0,
        resolve_at,
        trading_closes_at: resolve_at - 60,
        opened_ts: 0,
        finalized_ts: 0,
        observed_value: 0,
        observed_at: 0,
        binding_hash: [0u8; 32],
        latitude_e6: 0,
        longitude_e6: 0,
        creator: Pubkey::default(),
        _padding: [0u8; 64],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anchor_lang::AccountSerialize;

    #[test]
    fn a_market_round_trips_through_the_programs_own_serializer() {
        let mut m = market_fixture(7, 3, 100);
        m.outcome_count = 3;
        m.q[2] = 5;
        m.winning_outcome = 2;
        m.observed_value = 42;
        let mut buf = Vec::new();
        m.try_serialize(&mut buf).unwrap();
        assert_eq!(buf.len(), market::state::Market::LEN); // discriminator + borsh == LEN
        let d = decode_market(&buf).unwrap();
        assert_eq!(
            (
                d.market_id,
                d.outcome_count,
                d.winning_outcome,
                d.observed_value
            ),
            (7, 3, 2, 42)
        );
        assert_eq!(live_q(&d), &[10_000_000, 10_000_000, 5]);
        // Market.status sits at byte 16 (the gateway's open market filter).
        assert_eq!(buf[16], 3);
    }

    #[test]
    fn a_wrong_discriminator_or_short_data_is_an_error() {
        assert!(decode_market(&[0u8; 4]).is_err());
        let mut buf = Vec::new();
        config_fixture(Pubkey::new_unique(), Pubkey::new_unique())
            .try_serialize(&mut buf)
            .unwrap();
        assert!(decode_market(&buf).is_err(), "a Config is not a Market");
        assert!(decode_config(&buf).is_ok());
    }

    #[test]
    fn named_discriminators_match_the_programs() {
        assert_eq!(
            account_discriminator("Market"),
            discriminator_of::<MarketState>()
        );
        assert_eq!(
            account_discriminator("Position"),
            discriminator_of::<PositionState>()
        );
        assert_eq!(
            account_discriminator("Proposal"),
            discriminator_of::<ProposalState>()
        );
        assert_eq!(
            crate::chain::gateway::MARKET_ACCOUNT_DISC,
            discriminator_of::<MarketState>()
        );
    }
}
