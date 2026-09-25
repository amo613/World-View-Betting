//! Optimistic resolution (spec 0017 AC-13 to AC-19): the keeper (or the admin)
//! proposes an outcome with the oracle's GEVPROP1 co signature and a bond from the
//! seed reserve; a position holder may dispute with an equal bond inside the
//! challenge window; without a dispute anyone finalizes; with one the admin decides,
//! and after the dispute timeout anyone expires it into a void. Every bond sits in
//! the market's escrow, whose authority is the Config PDA.
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};
use solana_sdk_ids::sysvar::instructions as instructions_sysvar_id;

use crate::constants::*;
use crate::errors::MarketError;
use crate::events::{
    DisputeDecided, DisputeExpired, MarketStatusChanged, ProposalCreated, ProposalDisputed,
    ProposalFinalized,
};
use crate::state::{Config, Market, Position, Proposal};
use crate::utils::attestation::{proposal_message, verify_attestation};
use crate::utils::math::add_u64;
use crate::utils::pool::{bond_for_pot, split_bonds};
use crate::utils::transfer::{usdc_from_program, usdc_from_user};

use super::settle::{assert_booked, reopened_status, resolve_pool, void_pool, Vaults};

// ---------------------------------------------------------------------------
// Propose
// ---------------------------------------------------------------------------

#[derive(Accounts)]
#[instruction(round: u32)]
pub struct ProposeOutcome<'info> {
    /// The keeper or the admin; pays the proposal rent (returned when it settles).
    #[account(mut)]
    pub proposer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        init, payer = proposer, space = Proposal::LEN,
        seeds = [PROPOSAL_SEED, market.key().as_ref(), &round.to_le_bytes()], bump,
    )]
    pub proposal: Box<Account<'info, Proposal>>,
    #[account(
        init_if_needed, payer = proposer,
        seeds = [BOND_ESCROW_SEED, market.key().as_ref()], bump,
        token::mint = usdc_mint, token::authority = config,
    )]
    pub bond_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.seed_reserve @ MarketError::InvalidParam)]
    pub seed_reserve: Box<Account<'info, TokenAccount>>,
    #[account(address = config.usdc_mint @ MarketError::InvalidParam)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    /// CHECK: the instructions sysvar, read to introspect the Ed25519 attestation.
    #[account(address = instructions_sysvar_id::ID @ MarketError::InvalidAttestation)]
    pub instructions_sysvar: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Spec 0017 AC-13, AC-15: propose `outcome` for round `round`. The Ed25519 program
/// instruction right before this must be the oracle's signature over the GEVPROP1
/// message. An early proposal (before `resolve_at`) halts trading in the same step.
pub fn propose_outcome(
    ctx: Context<ProposeOutcome>,
    round: u32,
    outcome: u8,
    observed_value: i64,
    evidence_hash: [u8; 32],
    is_early: bool,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let proposal_bump = ctx.bumps.proposal;
    let a = ctx.accounts;
    let signer = a.proposer.key();
    let is_admin = signer == a.config.admin;
    require!(
        is_admin || signer == a.config.keeper_authority,
        MarketError::NotAuthorized
    );
    let market_key = a.market.key();
    {
        let m = &a.market;
        require!(
            m.resolution_mode == MODE_OPTIMISTIC,
            MarketError::WrongResolutionMode
        );
        require!(!m.is_final(), MarketError::MarketFinalized);
        require!(!m.proposal_live, MarketError::ProposalLive);
        require!(round == m.proposal_round, MarketError::InvalidParam);
        require!(outcome < m.outcome_count, MarketError::InvalidOutcome);
        require!(
            is_admin || m.hold_kind != HOLD_ADMIN,
            MarketError::MarketHeld
        );
        if is_early {
            require!(now < m.resolve_at, MarketError::InvalidParam);
        } else {
            require!(now >= m.resolve_at, MarketError::ResolveNotDue);
        }
    }
    let msg = proposal_message(
        &crate::ID,
        &market_key,
        round,
        outcome,
        observed_value,
        &evidence_hash,
    );
    verify_attestation(&a.instructions_sysvar, &a.config.oracle_pubkey, &msg)?;

    let bond = bond_for_pot(
        a.config.proposal_bond,
        a.config.bond_pot_bps,
        a.market.pot()?,
    );
    require!(a.seed_reserve.amount >= bond, MarketError::ReserveLow);
    usdc_from_program(
        &a.seed_reserve.to_account_info(),
        &a.bond_escrow.to_account_info(),
        &a.config.to_account_info(),
        a.config.bump,
        &a.token_program.to_account_info(),
        bond,
    )?;

    let challenge_ends_at = now
        .checked_add(a.config.challenge_window_secs)
        .ok_or(MarketError::MathOverflow)?;
    let p = &mut a.proposal;
    p.market = market_key;
    p.round = round;
    p.proposer = signer;
    p.outcome = outcome;
    p.status = PROPOSAL_IN_CHALLENGE;
    p.is_early = is_early;
    p.bump = proposal_bump;
    p.observed_value = observed_value;
    p.evidence_hash = evidence_hash;
    p.bond = bond;
    p.proposed_at = now;
    p.challenge_ends_at = challenge_ends_at;

    let m = &mut a.market;
    m.proposal_live = true;
    m.proposal_round = round.checked_add(1).ok_or(MarketError::MathOverflow)?;
    if is_early && m.status == MARKET_OPEN {
        m.status = MARKET_SUSPENDED;
        m.hold_kind = HOLD_EARLY;
        emit!(MarketStatusChanged {
            market: market_key,
            status: m.status,
            hold_kind: m.hold_kind,
            timestamp: now
        });
    }

    a.bond_escrow.reload()?;
    require!(a.bond_escrow.amount >= bond, MarketError::Insolvent);
    emit!(ProposalCreated {
        market: market_key,
        proposal: a.proposal.key(),
        round,
        proposer: signer,
        outcome,
        observed_value,
        evidence_hash,
        bond,
        is_early,
        proposed_at: now,
        challenge_ends_at,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// Dispute
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct DisputeProposal<'info> {
    /// The position owner's main wallet: the position is derived from this key, so a
    /// session key (which holds no position) can never dispute (spec 0017 AC-14).
    pub disputer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut, has_one = market @ MarketError::InvalidParam,
        seeds = [PROPOSAL_SEED, market.key().as_ref(), &proposal.round.to_le_bytes()], bump = proposal.bump,
    )]
    pub proposal: Box<Account<'info, Proposal>>,
    #[account(
        seeds = [POSITION_SEED, market.key().as_ref(), disputer.key().as_ref()], bump = position.bump,
        constraint = position.owner == disputer.key() @ MarketError::NotAuthorized,
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(
        mut,
        constraint = disputer_usdc.mint == config.usdc_mint @ MarketError::InvalidParam,
        constraint = disputer_usdc.owner == disputer.key() @ MarketError::NotAuthorized,
    )]
    pub disputer_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [BOND_ESCROW_SEED, market.key().as_ref()], bump)]
    pub bond_escrow: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Spec 0017 AC-14: a holder with at least 1 tUSDC remaining cost basis disputes
/// once, inside the window, escrowing a bond equal to the proposal's.
pub fn dispute_proposal(ctx: Context<DisputeProposal>, reason_hash: [u8; 32]) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = ctx.accounts;
    require!(a.market.proposal_live, MarketError::ProposalState);
    require!(
        a.proposal.status == PROPOSAL_IN_CHALLENGE,
        MarketError::ProposalState
    );
    require!(
        now < a.proposal.challenge_ends_at,
        MarketError::ChallengeClosed
    );
    let n = a.market.outcome_count as usize;
    let mut stake = 0u64;
    for &c in &a.position.cost_basis[..n] {
        stake = add_u64(stake, c)?;
    }
    require!(stake >= DISPUTE_MIN_STAKE, MarketError::DisputeStakeTooLow);

    let bond = a.proposal.bond;
    usdc_from_user(
        &a.disputer_usdc.to_account_info(),
        &a.bond_escrow.to_account_info(),
        &a.disputer.to_account_info(),
        &a.token_program.to_account_info(),
        bond,
    )?;
    let p = &mut a.proposal;
    p.status = PROPOSAL_DISPUTED;
    p.disputer = a.disputer.key();
    p.dispute_bond = bond;
    p.reason_hash = reason_hash;
    p.disputed_at = now;

    a.bond_escrow.reload()?;
    require!(
        a.bond_escrow.amount >= add_u64(bond, bond)?,
        MarketError::Insolvent
    );
    emit!(ProposalDisputed {
        market: a.market.key(),
        proposal: p.key(),
        round: p.round,
        disputer: p.disputer,
        bond,
        reason_hash,
        disputed_at: now,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// Settle: finalize, decide, expire
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct SettleProposal<'info> {
    /// Anyone for finalize and expire; the admin for decide.
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut, close = proposer, has_one = market @ MarketError::InvalidParam,
        seeds = [PROPOSAL_SEED, market.key().as_ref(), &proposal.round.to_le_bytes()], bump = proposal.bump,
    )]
    pub proposal: Box<Account<'info, Proposal>>,
    /// CHECK: paid the proposal rent and gets it back as the proposal closes.
    #[account(mut, address = proposal.proposer @ MarketError::NotAuthorized)]
    pub proposer: UncheckedAccount<'info>,
    #[account(mut, seeds = [BOND_ESCROW_SEED, market.key().as_ref()], bump)]
    pub bond_escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.collateral_vault @ MarketError::InvalidParam)]
    pub collateral_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.seed_reserve @ MarketError::InvalidParam)]
    pub seed_reserve: Box<Account<'info, TokenAccount>>,
    /// The disputer's token account; required whenever a disputer is owed a bond.
    #[account(mut)]
    pub disputer_usdc: Option<Box<Account<'info, TokenAccount>>>,
    pub token_program: Program<'info, Token>,
}

impl<'info> SettleProposal<'info> {
    fn vaults(&self) -> Vaults<'info> {
        Vaults {
            config: self.config.to_account_info(),
            config_bump: self.config.bump,
            collateral_vault: self.collateral_vault.to_account_info(),
            seed_reserve: self.seed_reserve.to_account_info(),
            token_program: self.token_program.to_account_info(),
        }
    }

    /// Pay the bonds out of the escrow: `to_disputer` to the disputer's account,
    /// `to_reserve` to the seed reserve.
    fn pay_bonds(&self, v: &Vaults<'info>, to_disputer: u64, to_reserve: u64) -> Result<()> {
        let escrow = self.bond_escrow.to_account_info();
        if to_disputer > 0 {
            let du = self
                .disputer_usdc
                .as_ref()
                .ok_or(MarketError::NotAuthorized)?;
            require!(
                du.owner == self.proposal.disputer && du.mint == self.config.usdc_mint,
                MarketError::NotAuthorized
            );
            v.pay(&escrow, &du.to_account_info(), to_disputer)?;
        }
        v.pay(&escrow, &v.seed_reserve, to_reserve)
    }
}

/// Spec 0017 AC-16: after the window with no dispute, anyone resolves the market to
/// the proposed outcome; the proposer's bond returns to the reserve.
pub fn finalize_proposal(ctx: Context<SettleProposal>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = ctx.accounts;
    require!(a.market.proposal_live, MarketError::ProposalState);
    require!(
        a.proposal.status == PROPOSAL_IN_CHALLENGE,
        MarketError::ProposalState
    );
    require!(
        now >= a.proposal.challenge_ends_at,
        MarketError::ChallengeOpen
    );
    let v = a.vaults();
    let bond = a.proposal.bond;
    a.pay_bonds(&v, 0, bond)?;
    let (market_key, outcome, observed_value, proposed_at) = (
        a.market.key(),
        a.proposal.outcome,
        a.proposal.observed_value,
        a.proposal.proposed_at,
    );
    a.market.proposal_live = false;
    resolve_pool(
        &mut a.config,
        &mut a.market,
        market_key,
        outcome,
        observed_value,
        proposed_at,
        PATH_OPTIMISTIC,
        &v,
        now,
    )?;
    assert_booked(&mut a.collateral_vault, a.config.total_booked)?;
    emit!(ProposalFinalized {
        market: market_key,
        proposal: a.proposal.key(),
        round: a.proposal.round,
        outcome,
        bond_returned: bond,
        timestamp: now,
    });
    Ok(())
}

/// Spec 0017 AC-17: the admin decides a disputed proposal. `void` also works on an
/// undisputed proposal: it is the admin takedown while a proposal is live (AC-19),
/// returning every live bond.
pub fn decide_dispute(ctx: Context<SettleProposal>, decision: u8, outcome: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = ctx.accounts;
    require!(
        a.authority.key() == a.config.admin,
        MarketError::NotAuthorized
    );
    require!(a.market.proposal_live, MarketError::ProposalState);
    let status = a.proposal.status;
    let disputed = status == PROPOSAL_DISPUTED;
    match decision {
        DECISION_UPHELD | DECISION_OVERTURNED | DECISION_REJECTED => {
            require!(disputed, MarketError::ProposalState)
        }
        DECISION_VOID => require!(
            disputed || status == PROPOSAL_IN_CHALLENGE,
            MarketError::ProposalState
        ),
        _ => return err!(MarketError::InvalidDecision),
    }
    let (bond, dispute_bond) = (a.proposal.bond, a.proposal.dispute_bond);
    let proposed = a.proposal.outcome;
    if decision == DECISION_OVERTURNED {
        require!(
            outcome < a.market.outcome_count && outcome != proposed,
            MarketError::InvalidOutcome
        );
    }
    // The right side gets its bond plus half of the other's; the reserve the rest
    // (both parts land in the reserve when the proposal stands). A void returns both.
    let (to_disputer, to_reserve) = match decision {
        DECISION_UPHELD => {
            let (right, rest) = split_bonds(bond, dispute_bond);
            (0, add_u64(right, rest)?)
        }
        DECISION_OVERTURNED | DECISION_REJECTED => split_bonds(dispute_bond, bond),
        _ => (dispute_bond, bond),
    };
    let v = a.vaults();
    a.pay_bonds(&v, to_disputer, to_reserve)?;

    let (market_key, observed_value) = (a.market.key(), a.proposal.observed_value);
    a.market.proposal_live = false;
    let final_outcome = match decision {
        DECISION_UPHELD | DECISION_OVERTURNED => {
            let w = if decision == DECISION_UPHELD {
                proposed
            } else {
                outcome
            };
            resolve_pool(
                &mut a.config,
                &mut a.market,
                market_key,
                w,
                observed_value,
                now,
                PATH_ADMIN,
                &v,
                now,
            )?;
            w
        }
        DECISION_REJECTED => {
            // Premature: no outcome yet. Trading resumes before its close, else the
            // market waits closed for a new round (spec 0017 AC-15, AC-17).
            let m = &mut a.market;
            m.status = reopened_status(m, now);
            m.hold_kind = HOLD_NONE;
            emit!(MarketStatusChanged {
                market: market_key,
                status: m.status,
                hold_kind: HOLD_NONE,
                timestamp: now
            });
            WINNER_NONE
        }
        _ => {
            void_pool(
                &mut a.config,
                &mut a.market,
                market_key,
                VOID_ADMIN,
                &v,
                now,
            )?;
            WINNER_NONE
        }
    };
    assert_booked(&mut a.collateral_vault, a.config.total_booked)?;
    emit!(DisputeDecided {
        market: market_key,
        proposal: a.proposal.key(),
        round: a.proposal.round,
        decision,
        outcome: final_outcome,
        to_disputer,
        to_reserve,
        timestamp: now,
    });
    Ok(())
}

/// Spec 0017 AC-18: a dispute left undecided past the timeout voids the market
/// (reason 7) and returns both bonds.
pub fn expire_dispute(ctx: Context<SettleProposal>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = ctx.accounts;
    require!(a.market.proposal_live, MarketError::ProposalState);
    require!(
        a.proposal.status == PROPOSAL_DISPUTED,
        MarketError::ProposalState
    );
    let deadline = a
        .proposal
        .disputed_at
        .saturating_add(a.config.dispute_timeout_secs);
    require!(now >= deadline, MarketError::DisputeNotExpired);
    let (to_disputer, to_reserve) = (a.proposal.dispute_bond, a.proposal.bond);
    let v = a.vaults();
    a.pay_bonds(&v, to_disputer, to_reserve)?;
    let market_key = a.market.key();
    a.market.proposal_live = false;
    void_pool(
        &mut a.config,
        &mut a.market,
        market_key,
        VOID_DISPUTE_TIMEOUT,
        &v,
        now,
    )?;
    assert_booked(&mut a.collateral_vault, a.config.total_booked)?;
    emit!(DisputeExpired {
        market: market_key,
        proposal: a.proposal.key(),
        round: a.proposal.round,
        to_disputer,
        to_reserve,
        timestamp: now,
    });
    Ok(())
}
