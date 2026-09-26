//! God's Eye View Prediction Market program (specs 0018 and 0017).
//!
//! Every market is one parimutuel pool (Pennock's dynamic parimutuel market,
//! `C(q) = sqrt(sum q_i^2)`) over 2..8 outcomes, seeded with a small start share
//! from a program owned reserve that refills itself from the platform's fee share.
//! No vault and no house: winners split the pot. Direct markets resolve by a signed
//! Ed25519 oracle attestation (GEVATT1); optimistic markets resolve by a proposal
//! (keeper plus the GEVPROP1 oracle attestation, bonded from the reserve), a
//! challenge window, disputes by position holders, and admin decisions. Owners may
//! leave exit orders that anyone executes once the chance meets their trigger
//! (spec 0019). The pool money math lives in `crates/pool`, shared with the engine.
use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;
pub mod utils;

use instructions::*;
use state::{ConfigParams, OpenMarketParams};

declare_id!("2ZEq8L6JRFbgKbiLHM9cBPPjCuBEC5yBbeTt1F4ti8t9");

#[program]
pub mod market {
    use super::*;

    // --- Admin: config, reserve, holds ---

    pub fn init_config(ctx: Context<InitConfig>, params: ConfigParams) -> Result<()> {
        instructions::init_config(ctx, params)
    }

    pub fn update_config(ctx: Context<UpdateConfig>, params: ConfigParams) -> Result<()> {
        instructions::update_config(ctx, params)
    }

    /// Anyone can top up the seed reserve (the deploy script funds it once).
    pub fn fund_reserve(ctx: Context<FundReserve>, amount: u64) -> Result<()> {
        instructions::fund_reserve(ctx, amount)
    }

    /// Halt trading: `hold_kind` 1 early halt (keeper or admin), 2 admin hold (admin).
    pub fn suspend_market(ctx: Context<SuspendMarket>, hold_kind: u8) -> Result<()> {
        instructions::suspend_market(ctx, hold_kind)
    }

    /// Reopen a halted market (admin only).
    pub fn unsuspend_market(ctx: Context<UnsuspendMarket>) -> Result<()> {
        instructions::unsuspend_market(ctx)
    }

    // --- Keeper: open, resolve, void; anyone: force void, close ---

    pub fn open_market(ctx: Context<OpenMarket>, params: OpenMarketParams) -> Result<()> {
        instructions::open_market(ctx, params)
    }

    pub fn resolve(
        ctx: Context<Resolve>,
        winning_outcome: u8,
        observed_value: i64,
        observed_at: i64,
    ) -> Result<()> {
        instructions::resolve(ctx, winning_outcome, observed_value, observed_at)
    }

    pub fn void_market(ctx: Context<VoidMarket>, reason: u8) -> Result<()> {
        instructions::void_market(ctx, reason)
    }

    pub fn force_void(ctx: Context<ForceVoid>) -> Result<()> {
        instructions::force_void(ctx)
    }

    pub fn close_market(ctx: Context<CloseMarket>) -> Result<()> {
        instructions::close_market(ctx)
    }

    // --- User: trade, claim, sessions ---

    pub fn buy(ctx: Context<Buy>, outcome: u8, amount: u64, min_shares_out: u64) -> Result<()> {
        instructions::buy(ctx, outcome, amount, min_shares_out)
    }

    pub fn sell(ctx: Context<Sell>, outcome: u8, shares: u64, min_proceeds: u64) -> Result<()> {
        instructions::sell(ctx, outcome, shares, min_proceeds)
    }

    pub fn claim(ctx: Context<Claim>) -> Result<()> {
        instructions::claim(ctx)
    }

    pub fn create_session(
        ctx: Context<CreateSession>,
        expires_ts: i64,
        max_spend_usd: u64,
    ) -> Result<()> {
        instructions::create_session(ctx, expires_ts, max_spend_usd)
    }

    pub fn revoke_session(ctx: Context<RevokeSession>) -> Result<()> {
        instructions::revoke_session(ctx)
    }

    // --- Optimistic resolution (spec 0017) ---

    pub fn propose_outcome(
        ctx: Context<ProposeOutcome>,
        round: u32,
        outcome: u8,
        observed_value: i64,
        evidence_hash: [u8; 32],
        is_early: bool,
    ) -> Result<()> {
        instructions::propose_outcome(ctx, round, outcome, observed_value, evidence_hash, is_early)
    }

    pub fn dispute_proposal(ctx: Context<DisputeProposal>, reason_hash: [u8; 32]) -> Result<()> {
        instructions::dispute_proposal(ctx, reason_hash)
    }

    pub fn finalize_proposal(ctx: Context<SettleProposal>) -> Result<()> {
        instructions::finalize_proposal(ctx)
    }

    /// Admin: 1 upheld, 2 overturned (to `outcome`), 3 rejected, 4 void.
    pub fn decide_dispute(ctx: Context<SettleProposal>, decision: u8, outcome: u8) -> Result<()> {
        instructions::decide_dispute(ctx, decision, outcome)
    }

    pub fn expire_dispute(ctx: Context<SettleProposal>) -> Result<()> {
        instructions::expire_dispute(ctx)
    }

    // --- Conditional exits (spec 0019 AC-32) ---

    /// Sell up to `shares` of `outcome` once its chance is at or above (direction 0)
    /// or at or below (1) `trigger_bps`, for at least `min_payout`; replaces the
    /// owner's order of the same outcome and direction.
    pub fn place_exit_order(
        ctx: Context<PlaceExitOrder>,
        outcome: u8,
        direction: u8,
        trigger_bps: u16,
        shares: u64,
        min_payout: u64,
    ) -> Result<()> {
        instructions::place_exit_order(ctx, outcome, direction, trigger_bps, shares, min_payout)
    }

    pub fn cancel_exit_order(ctx: Context<CancelExitOrder>) -> Result<()> {
        instructions::cancel_exit_order(ctx)
    }

    /// Permissionless: sells a due order, paid to its owner.
    pub fn execute_exit_order(ctx: Context<ExecuteExitOrder>) -> Result<()> {
        instructions::execute_exit_order(ctx)
    }
}
