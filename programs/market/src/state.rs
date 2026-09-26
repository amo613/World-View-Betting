//! On chain accounts of the pool program (spec 0018, with the spec 0017 fields).
//! Manual LEN with padding for later fields (extend without a realloc). Amounts
//! and shares are integer tUSDC base units (1 share = 1,000,000).
use anchor_lang::prelude::*;

/// PDA [b"config"]: authorities, the vaults, the fee split, the seed and the
/// optimistic resolution settings. It is also the token authority of the
/// collateral vault, the seed reserve and every bond escrow.
#[account]
#[derive(Debug)]
pub struct Config {
    pub admin: Pubkey,                // 32
    pub keeper_authority: Pubkey, // 32 the engine hot key: open, early halt, resolve, void, propose
    pub oracle_pubkey: Pubkey,    // 32 the Ed25519 key that signs attestations and proposals
    pub usdc_mint: Pubkey,        // 32
    pub treasury_usdc: Pubkey,    // 32 the platform's fee sink above the reserve target
    pub collateral_vault: Pubkey, // 32 PDA [b"vault_collateral"]: every pool's money
    pub seed_reserve: Pubkey,     // 32 PDA [b"seed_reserve"]: seeds and proposer bonds
    pub total_booked: u64,        // 8  sum over live markets of pool + bonus - paid out
    pub reserve_target: u64,      // 8  the fee share refills the reserve up to here
    pub seed_shares_per_outcome: u64, // 8 the default start share s
    pub seed_min: u64,            // 8  engine override bounds for s
    pub seed_max: u64,            // 8
    pub proposal_bond: u64,       // 8  the bond floor (spec 0017 AC-13)
    pub max_staleness_secs: i64,  // 8  attestation freshness window
    pub force_void_timeout_secs: i64, // 8 permissionless void deadline after resolve_at
    pub challenge_window_secs: i64, // 8
    pub dispute_timeout_secs: i64, // 8
    pub trading_fee_bps: u16,     // 2  150
    pub fee_platform_bps: u16,    // 2  5000 (the remainder of the split)
    pub fee_pool_bps: u16,        // 2  2500
    pub fee_creator_bps: u16,     // 2  2500
    pub bond_pot_bps: u16,        // 2  100 (1 % of the pot)
    pub paused: bool,             // 1
    pub bump: u8,                 // 1
    pub _padding: [u8; 64],       // 64
}

impl Config {
    pub const LEN: usize = 8 + 32 * 7 + 8 * 10 + 2 * 5 + 1 + 1 + 64;
}

/// PDA [b"market", market_id LE]. One parimutuel pool over 2..8 outcomes:
/// `q[0..outcome_count]` holds each outcome's shares, the seed's `seed_shares`
/// included. The settlement fields are fixed at finalization.
#[account]
#[derive(Debug)]
pub struct Market {
    pub market_id: u64,         // 8  (status stays at byte offset 16 for the engine)
    pub status: u8,             // 1  0 Open, 1 Suspended, 2 Closed, 3 Resolved, 4 Void
    pub hold_kind: u8,          // 1  0 none, 1 early halt, 2 admin
    pub outcome_count: u8,      // 1  2..8
    pub winning_outcome: u8,    // 1  0..n-1 when resolved, else 255
    pub resolution_mode: u8,    // 1  0 direct, 1 optimistic
    pub proposal_live: bool,    // 1
    pub void_reason: u8,        // 1
    pub payout_mode: u8,        // 1  0 unsettled, 1 winners, 2 refunds
    pub bump: u8,               // 1
    pub proposal_round: u32,    // 4  the next proposal's round
    pub open_positions: u32,    // 4  positions not yet claimed
    pub q: [u64; 8],            // 64
    pub seed_shares: u64,       // 8  s, on every outcome
    pub seed_cost: u64,         // 8  C0 drawn from the reserve at open
    pub pool_amount: u64,       // 8  net stakes plus C0 minus sells
    pub bonus_amount: u64,      // 8  the pool's fee part
    pub cost_basis_total: u64,  // 8 users' remaining cost basis (T)
    pub paid_out: u64,          // 8  seed due plus claims, after finalization
    pub win_pot: u64,           // 8
    pub win_divisor: u64,       // 8
    pub refund_pot: u64,        // 8
    pub refund_divisor: u64,    // 8
    pub seed_due: u64,          // 8
    pub resolve_at: i64,        // 8
    pub trading_closes_at: i64, // 8
    pub opened_ts: i64,         // 8
    pub finalized_ts: i64,      // 8
    pub observed_value: i64,    // 8
    pub observed_at: i64,       // 8
    pub binding_hash: [u8; 32], // 32 matches the off chain oracle binding
    pub latitude_e6: i32,       // 4  map location (microdegrees), i32 min = unset
    pub longitude_e6: i32,      // 4
    pub creator: Pubkey,        // 32 default = no creator (their fee part folds to the platform)
    pub _padding: [u8; 64],     // 64
}

impl Market {
    pub const LEN: usize = 8 + 8 + 9 + 4 + 4 + 64 + 8 * 11 + 8 * 6 + 32 + 4 + 4 + 32 + 64;

    pub fn is_final(&self) -> bool {
        self.status == crate::constants::MARKET_RESOLVED
            || self.status == crate::constants::MARKET_VOID
    }

    /// The pot a settlement splits: `pool_amount + bonus_amount`.
    pub fn pot(&self) -> Result<u64> {
        self.pool_amount
            .checked_add(self.bonus_amount)
            .ok_or_else(|| error!(crate::errors::MarketError::MathOverflow))
    }
}

/// PDA [b"position", market, owner]. Per outcome shares and cost basis; lives until claim.
#[account]
#[derive(Debug)]
pub struct Position {
    pub owner: Pubkey,        // 32
    pub market: Pubkey,       // 32
    pub shares: [u64; 8],     // 64
    pub cost_basis: [u64; 8], // 64
    pub rent_payer: Pubkey,   // 32 the owner: claim closes the account to them
    pub bump: u8,             // 1
    pub _padding: [u8; 32],   // 32
}

impl Position {
    pub const LEN: usize = 8 + 32 + 32 + 64 + 64 + 32 + 1 + 32;
}

/// PDA [b"session", owner, session_key]: a browser key that signs buy and sell without a popup.
#[account]
#[derive(Debug)]
pub struct Session {
    pub owner: Pubkey,       // 32
    pub session_key: Pubkey, // 32
    pub expires_ts: i64,     // 8
    pub max_spend_usd: u64,  // 8
    pub spent_usd: u64,      // 8
    pub bump: u8,            // 1
    pub _padding: [u8; 32],  // 32
}

impl Session {
    pub const LEN: usize = 8 + 32 * 2 + 8 * 3 + 1 + 32;
}

/// PDA [b"proposal", market, round LE] (spec 0017 AC-13). Lives while the proposal
/// is live; it closes to the proposer when it settles (finalize, decision, expiry).
#[account]
#[derive(Debug)]
pub struct Proposal {
    pub market: Pubkey,          // 32
    pub round: u32,              // 4
    pub proposer: Pubkey,        // 32
    pub outcome: u8,             // 1
    pub status: u8,              // 1  1 in challenge, 2 disputed
    pub is_early: bool,          // 1
    pub bump: u8,                // 1
    pub observed_value: i64,     // 8
    pub evidence_hash: [u8; 32], // 32
    pub bond: u64,               // 8
    pub proposed_at: i64,        // 8
    pub challenge_ends_at: i64,  // 8
    pub disputer: Pubkey,        // 32
    pub dispute_bond: u64,       // 8
    pub reason_hash: [u8; 32],   // 32
    pub disputed_at: i64,        // 8
    pub _padding: [u8; 32],      // 32
}

impl Proposal {
    pub const LEN: usize = 8 + 32 + 4 + 32 + 4 + 8 + 32 + 8 * 3 + 32 + 8 + 32 + 8 + 32;
}

/// PDA [b"exit_order", market, owner, [outcome, direction]] (spec 0019 AC-32): sell
/// up to `shares` of `outcome` once the pool's chance of it reaches `trigger_bps`
/// (at or above for direction 0, at or below for 1), for at least `min_payout`.
/// Anyone may execute it when due; it closes to the owner when executed or cancelled.
#[account]
#[derive(Debug)]
pub struct ExitOrder {
    pub owner: Pubkey,      // 32
    pub market: Pubkey,     // 32
    pub outcome: u8,        // 1
    pub direction: u8,      // 1
    pub trigger_bps: u16,   // 2
    pub shares: u64,        // 8
    pub min_payout: u64,    // 8  after the fee
    pub created_ts: i64,    // 8
    pub bump: u8,           // 1
    pub _padding: [u8; 32], // 32
}

impl ExitOrder {
    pub const LEN: usize = 8 + 32 * 2 + 1 + 1 + 2 + 8 * 3 + 1 + 32;
}

/// The settable Config values (init and update share them).
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ConfigParams {
    pub keeper_authority: Pubkey,
    pub oracle_pubkey: Pubkey,
    pub trading_fee_bps: u16,
    pub fee_platform_bps: u16,
    pub fee_pool_bps: u16,
    pub fee_creator_bps: u16,
    pub seed_shares_per_outcome: u64,
    pub seed_min: u64,
    pub seed_max: u64,
    pub reserve_target: u64,
    pub proposal_bond: u64,
    pub bond_pot_bps: u16,
    pub max_staleness_secs: i64,
    pub force_void_timeout_secs: i64,
    pub challenge_window_secs: i64,
    pub dispute_timeout_secs: i64,
    pub paused: bool,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct OpenMarketParams {
    pub market_id: u64,
    /// Number of outcomes, 2..=8 (spec 0018 AC-9).
    pub outcome_count: u8,
    /// Start share per outcome; 0 takes `Config.seed_shares_per_outcome`, else it
    /// must lie within `[Config.seed_min, Config.seed_max]`.
    pub seed_shares: u64,
    pub resolve_at: i64,
    pub trading_closes_at: i64,
    pub binding_hash: [u8; 32],
    pub latitude_e6: i32,
    pub longitude_e6: i32,
    /// The market creator; Pubkey::default() means AI / no creator (spec 0011).
    pub creator: Pubkey,
    /// 0 direct (attested resolve), 1 optimistic (proposal and dispute).
    pub resolution_mode: u8,
}
