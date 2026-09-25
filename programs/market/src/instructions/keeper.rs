//! Keeper instructions: open a pool with its seed, resolve a direct market against
//! a signed oracle attestation, void; plus the permissionless force void and close.
use anchor_lang::prelude::*;
use anchor_spl::token::{Token, TokenAccount};
use solana_sdk_ids::sysvar::instructions as instructions_sysvar_id;

use crate::constants::*;
use crate::errors::MarketError;
use crate::events::{MarketClosed, MarketOpened};
use crate::state::{Config, Market, OpenMarketParams};
use crate::utils::attestation::{attestation_message, verify_attestation};
use crate::utils::math::{add_u64, sub_u64};
use crate::utils::pool::ceil_c;
use crate::utils::transfer::{close_program_token_account, usdc_from_program};

use super::settle::{assert_booked, resolve_pool, void_pool, Vaults};

#[derive(Accounts)]
#[instruction(params: OpenMarketParams)]
pub struct OpenMarket<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(
        mut, seeds = [CONFIG_SEED], bump = config.bump,
        constraint = !config.paused @ MarketError::Paused,
        constraint = config.keeper_authority == keeper.key() @ MarketError::NotAuthorized,
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(init, payer = keeper, space = Market::LEN, seeds = [MARKET_SEED, &params.market_id.to_le_bytes()], bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, address = config.collateral_vault @ MarketError::InvalidParam)]
    pub collateral_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.seed_reserve @ MarketError::InvalidParam)]
    pub seed_reserve: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Spec 0018 AC-3: every pool starts with `s` shares per outcome, paid for with
/// `C0 = ceil_C(q0)` from the seed reserve.
pub fn open_market(ctx: Context<OpenMarket>, p: OpenMarketParams) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(
        (MIN_OUTCOMES..=MAX_OUTCOMES).contains(&p.outcome_count),
        MarketError::InvalidParam
    );
    require!(
        p.resolution_mode == MODE_DIRECT || p.resolution_mode == MODE_OPTIMISTIC,
        MarketError::InvalidParam
    );
    require!(
        p.trading_closes_at > now && p.trading_closes_at <= p.resolve_at,
        MarketError::InvalidParam
    );
    let a = ctx.accounts;
    let s = if p.seed_shares == 0 {
        a.config.seed_shares_per_outcome
    } else {
        p.seed_shares
    };
    require!(
        s >= a.config.seed_min && s <= a.config.seed_max,
        MarketError::InvalidParam
    );

    let n = p.outcome_count as usize;
    let mut q = [0u64; 8];
    q[..n].fill(s);
    let c0 = ceil_c(&q[..n])?;
    require!(a.seed_reserve.amount >= c0, MarketError::ReserveLow);
    usdc_from_program(
        &a.seed_reserve.to_account_info(),
        &a.collateral_vault.to_account_info(),
        &a.config.to_account_info(),
        a.config.bump,
        &a.token_program.to_account_info(),
        c0,
    )?;
    a.config.total_booked = add_u64(a.config.total_booked, c0)?;

    let m = &mut a.market;
    m.market_id = p.market_id;
    m.status = MARKET_OPEN;
    m.hold_kind = HOLD_NONE;
    m.outcome_count = p.outcome_count;
    m.winning_outcome = WINNER_NONE;
    m.resolution_mode = p.resolution_mode;
    m.bump = ctx.bumps.market;
    m.q = q;
    m.seed_shares = s;
    m.seed_cost = c0;
    m.pool_amount = c0;
    m.resolve_at = p.resolve_at;
    m.trading_closes_at = p.trading_closes_at;
    m.opened_ts = now;
    m.binding_hash = p.binding_hash;
    m.latitude_e6 = p.latitude_e6;
    m.longitude_e6 = p.longitude_e6;
    m.creator = p.creator;
    assert_booked(&mut a.collateral_vault, a.config.total_booked)?;

    emit!(MarketOpened {
        market: a.market.key(),
        market_id: p.market_id,
        outcome_count: p.outcome_count,
        resolution_mode: p.resolution_mode,
        seed_shares: s,
        seed_cost: c0,
        resolve_at: p.resolve_at,
        trading_closes_at: p.trading_closes_at,
        creator: p.creator,
        timestamp: now,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// Finalization accounts shared by resolve, void and force void.
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct Resolve<'info> {
    pub keeper: Signer<'info>,
    #[account(
        mut, seeds = [CONFIG_SEED], bump = config.bump,
        constraint = config.keeper_authority == keeper.key() @ MarketError::NotAuthorized,
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, address = config.collateral_vault @ MarketError::InvalidParam)]
    pub collateral_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.seed_reserve @ MarketError::InvalidParam)]
    pub seed_reserve: Box<Account<'info, TokenAccount>>,
    /// CHECK: the instructions sysvar, read to introspect the Ed25519 attestation.
    #[account(address = instructions_sysvar_id::ID @ MarketError::InvalidAttestation)]
    pub instructions_sysvar: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Resolve a direct market (spec 0007 AC-4, spec 0018 AC-7): the Ed25519 program
/// instruction right before this must be the oracle's signature over exactly this
/// attestation.
pub fn resolve(
    ctx: Context<Resolve>,
    winning_outcome: u8,
    observed_value: i64,
    observed_at: i64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = ctx.accounts;
    let market_key = a.market.key();
    {
        let m = &a.market;
        require!(
            m.resolution_mode == MODE_DIRECT,
            MarketError::WrongResolutionMode
        );
        require!(m.hold_kind != HOLD_ADMIN, MarketError::MarketHeld);
        require!(
            winning_outcome < m.outcome_count,
            MarketError::InvalidOutcome
        );
        require!(now >= m.resolve_at, MarketError::ResolveNotDue);
        require!(
            observed_at >= m.resolve_at
                && observed_at <= m.resolve_at.saturating_add(a.config.max_staleness_secs),
            MarketError::AttestationStale
        );
    }
    let msg = attestation_message(
        &crate::ID,
        &market_key,
        winning_outcome,
        observed_value,
        observed_at,
    );
    verify_attestation(&a.instructions_sysvar, &a.config.oracle_pubkey, &msg)?;

    let v = Vaults {
        config: a.config.to_account_info(),
        config_bump: a.config.bump,
        collateral_vault: a.collateral_vault.to_account_info(),
        seed_reserve: a.seed_reserve.to_account_info(),
        token_program: a.token_program.to_account_info(),
    };
    resolve_pool(
        &mut a.config,
        &mut a.market,
        market_key,
        winning_outcome,
        observed_value,
        observed_at,
        PATH_DIRECT,
        &v,
        now,
    )?;
    assert_booked(&mut a.collateral_vault, a.config.total_booked)
}

#[derive(Accounts)]
pub struct VoidMarket<'info> {
    /// The keeper, or the admin (the takedown, reason 3).
    pub authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, address = config.collateral_vault @ MarketError::InvalidParam)]
    pub collateral_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.seed_reserve @ MarketError::InvalidParam)]
    pub seed_reserve: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Void by the keeper (reasons 1, 2, 5, 6) or the admin (also 3, the takedown).
/// Rejected while a proposal is live (spec 0017 AC-19): finalize and expiry keep such
/// a market alive, and the admin takes it down through `decide_dispute(void)`.
pub fn void_market(ctx: Context<VoidMarket>, reason: u8) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = ctx.accounts;
    let signer = a.authority.key();
    let is_admin = signer == a.config.admin;
    require!(
        is_admin || signer == a.config.keeper_authority,
        MarketError::NotAuthorized
    );
    let keeper_reason = matches!(
        reason,
        VOID_NON_RESOLVABLE | VOID_AMBIGUOUS | VOID_FEED_GAP | VOID_EVENT_CANCELLED
    );
    require!(
        keeper_reason || (is_admin && reason == VOID_ADMIN),
        MarketError::InvalidVoidReason
    );
    require!(!a.market.proposal_live, MarketError::ProposalLive);
    require!(
        is_admin || a.market.hold_kind != HOLD_ADMIN,
        MarketError::MarketHeld
    );

    let market_key = a.market.key();
    let v = Vaults {
        config: a.config.to_account_info(),
        config_bump: a.config.bump,
        collateral_vault: a.collateral_vault.to_account_info(),
        seed_reserve: a.seed_reserve.to_account_info(),
        token_program: a.token_program.to_account_info(),
    };
    void_pool(&mut a.config, &mut a.market, market_key, reason, &v, now)?;
    assert_booked(&mut a.collateral_vault, a.config.total_booked)
}

#[derive(Accounts)]
pub struct ForceVoid<'info> {
    /// Anyone: pays the transaction fee, no authority.
    pub payer: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, address = config.collateral_vault @ MarketError::InvalidParam)]
    pub collateral_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.seed_reserve @ MarketError::InvalidParam)]
    pub seed_reserve: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Trustless backstop (spec 0007 AC-7): once the clock passes resolve_at +
/// force_void_timeout_secs, anyone may void. Never while a proposal is live.
pub fn force_void(ctx: Context<ForceVoid>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = ctx.accounts;
    require!(!a.market.proposal_live, MarketError::ProposalLive);
    let deadline = a
        .market
        .resolve_at
        .saturating_add(a.config.force_void_timeout_secs);
    require!(now >= deadline, MarketError::ForceVoidNotDue);
    let market_key = a.market.key();
    let v = Vaults {
        config: a.config.to_account_info(),
        config_bump: a.config.bump,
        collateral_vault: a.collateral_vault.to_account_info(),
        seed_reserve: a.seed_reserve.to_account_info(),
        token_program: a.token_program.to_account_info(),
    };
    void_pool(
        &mut a.config,
        &mut a.market,
        market_key,
        VOID_TIMEOUT,
        &v,
        now,
    )?;
    assert_booked(&mut a.collateral_vault, a.config.total_booked)
}

#[derive(Accounts)]
pub struct CloseMarket<'info> {
    /// Anyone: pays the fee, no authority.
    pub payer: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut, close = rent_recipient,
        seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump,
    )]
    pub market: Box<Account<'info, Market>>,
    #[account(mut, address = config.collateral_vault @ MarketError::InvalidParam)]
    pub collateral_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.seed_reserve @ MarketError::InvalidParam)]
    pub seed_reserve: Box<Account<'info, TokenAccount>>,
    /// The market's bond escrow; required once the market has had a proposal.
    #[account(mut, seeds = [BOND_ESCROW_SEED, market.key().as_ref()], bump)]
    pub bond_escrow: Option<Box<Account<'info, TokenAccount>>>,
    /// CHECK: the keeper, which paid the market rent at open.
    #[account(mut, address = config.keeper_authority @ MarketError::NotAuthorized)]
    pub rent_recipient: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Spec 0018: once every position is claimed, move the rounding dust to the
/// reserve, close the bond escrow, and reclaim the rent.
pub fn close_market(ctx: Context<CloseMarket>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = ctx.accounts;
    require!(a.market.is_final(), MarketError::MarketNotFinalized);
    require!(a.market.open_positions == 0, MarketError::PositionsOpen);
    require!(!a.market.proposal_live, MarketError::ProposalLive);

    let config_info = a.config.to_account_info();
    let token_program = a.token_program.to_account_info();
    let reserve_info = a.seed_reserve.to_account_info();
    let dust = sub_u64(a.market.pot()?, a.market.paid_out)?;
    usdc_from_program(
        &a.collateral_vault.to_account_info(),
        &reserve_info,
        &config_info,
        a.config.bump,
        &token_program,
        dust,
    )?;
    a.config.total_booked = sub_u64(a.config.total_booked, dust)?;

    if a.market.proposal_round > 0 {
        let escrow = a.bond_escrow.as_ref().ok_or(MarketError::InvalidParam)?;
        let escrow_info = escrow.to_account_info();
        usdc_from_program(
            &escrow_info,
            &reserve_info,
            &config_info,
            a.config.bump,
            &token_program,
            escrow.amount,
        )?;
        close_program_token_account(
            &escrow_info,
            &a.rent_recipient.to_account_info(),
            &config_info,
            a.config.bump,
            &token_program,
        )?;
    }
    assert_booked(&mut a.collateral_vault, a.config.total_booked)?;
    emit!(MarketClosed {
        market: a.market.key(),
        market_id: a.market.market_id,
        dust,
        timestamp: now,
    });
    Ok(())
}
