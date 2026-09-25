//! Admin setup and holds (specs 0018 and 0015): the fresh Config with its two
//! program owned token accounts (the collateral vault and the seed reserve),
//! reserve funding, and the trading halts.
use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::constants::*;
use crate::errors::MarketError;
use crate::events::{MarketStatusChanged, ReserveFunded};
use crate::state::{Config, ConfigParams, Market};
use crate::utils::transfer::usdc_from_user;

use super::settle::reopened_status;

fn validate(p: &ConfigParams) -> Result<()> {
    require!(p.trading_fee_bps as u128 <= BPS, MarketError::InvalidParam);
    require!(
        p.fee_platform_bps as u128 + p.fee_pool_bps as u128 + p.fee_creator_bps as u128 == BPS,
        MarketError::InvalidParam
    );
    require!(
        p.seed_min > 0
            && p.seed_min <= p.seed_shares_per_outcome
            && p.seed_shares_per_outcome <= p.seed_max
            && p.seed_max <= pool::MAX_Q,
        MarketError::InvalidParam
    );
    require!(p.bond_pot_bps as u128 <= BPS, MarketError::InvalidParam);
    require!(p.max_staleness_secs > 0, MarketError::InvalidParam);
    require!(
        p.challenge_window_secs >= MIN_WINDOW_SECS && p.dispute_timeout_secs >= MIN_WINDOW_SECS,
        MarketError::InvalidParam
    );
    // The public void must never open inside a live challenge or dispute (spec 0017 AC-19),
    // nor inside the keeper's retry grace (spec 0007 AC-7).
    let windows = p
        .challenge_window_secs
        .checked_add(p.dispute_timeout_secs)
        .ok_or(MarketError::MathOverflow)?;
    require!(
        p.force_void_timeout_secs >= MIN_FORCE_VOID_TIMEOUT_SECS
            && p.force_void_timeout_secs > windows,
        MarketError::InvalidParam
    );
    Ok(())
}

fn apply(c: &mut Config, p: &ConfigParams) {
    c.keeper_authority = p.keeper_authority;
    c.oracle_pubkey = p.oracle_pubkey;
    c.trading_fee_bps = p.trading_fee_bps;
    c.fee_platform_bps = p.fee_platform_bps;
    c.fee_pool_bps = p.fee_pool_bps;
    c.fee_creator_bps = p.fee_creator_bps;
    c.seed_shares_per_outcome = p.seed_shares_per_outcome;
    c.seed_min = p.seed_min;
    c.seed_max = p.seed_max;
    c.reserve_target = p.reserve_target;
    c.proposal_bond = p.proposal_bond;
    c.bond_pot_bps = p.bond_pot_bps;
    c.max_staleness_secs = p.max_staleness_secs;
    c.force_void_timeout_secs = p.force_void_timeout_secs;
    c.challenge_window_secs = p.challenge_window_secs;
    c.dispute_timeout_secs = p.dispute_timeout_secs;
    c.paused = p.paused;
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = Config::LEN, seeds = [CONFIG_SEED], bump)]
    pub config: Box<Account<'info, Config>>,
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(constraint = treasury_usdc.mint == usdc_mint.key() @ MarketError::InvalidParam)]
    pub treasury_usdc: Box<Account<'info, TokenAccount>>,
    #[account(
        init, payer = admin, seeds = [COLLATERAL_VAULT_SEED], bump,
        token::mint = usdc_mint, token::authority = config,
    )]
    pub collateral_vault: Box<Account<'info, TokenAccount>>,
    #[account(
        init, payer = admin, seeds = [SEED_RESERVE_SEED], bump,
        token::mint = usdc_mint, token::authority = config,
    )]
    pub seed_reserve: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn init_config(ctx: Context<InitConfig>, params: ConfigParams) -> Result<()> {
    validate(&params)?;
    let c = &mut ctx.accounts.config;
    c.admin = ctx.accounts.admin.key();
    c.usdc_mint = ctx.accounts.usdc_mint.key();
    c.treasury_usdc = ctx.accounts.treasury_usdc.key();
    c.collateral_vault = ctx.accounts.collateral_vault.key();
    c.seed_reserve = ctx.accounts.seed_reserve.key();
    c.total_booked = 0;
    c.bump = ctx.bumps.config;
    apply(c, &params);
    Ok(())
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut, seeds = [CONFIG_SEED], bump = config.bump,
        constraint = config.admin == admin.key() @ MarketError::NotAuthorized,
    )]
    pub config: Box<Account<'info, Config>>,
    /// The platform's fee sink from now on.
    #[account(constraint = treasury_usdc.mint == config.usdc_mint @ MarketError::InvalidParam)]
    pub treasury_usdc: Box<Account<'info, TokenAccount>>,
}

/// Admin: set the fee split, seed defaults and bounds, reserve target, bonds,
/// windows, timeouts, keys and the pause flag in one validated write.
pub fn update_config(ctx: Context<UpdateConfig>, params: ConfigParams) -> Result<()> {
    validate(&params)?;
    let c = &mut ctx.accounts.config;
    c.treasury_usdc = ctx.accounts.treasury_usdc.key();
    apply(c, &params);
    Ok(())
}

#[derive(Accounts)]
pub struct FundReserve<'info> {
    pub funder: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(
        mut,
        constraint = funder_usdc.mint == config.usdc_mint @ MarketError::InvalidParam,
        constraint = funder_usdc.owner == funder.key() @ MarketError::NotAuthorized,
    )]
    pub funder_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.seed_reserve @ MarketError::InvalidParam)]
    pub seed_reserve: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Spec 0018 AC-3: move tUSDC into the seed reserve (the deploy script's one time
/// funding, or any later top up).
pub fn fund_reserve(ctx: Context<FundReserve>, amount: u64) -> Result<()> {
    require!(amount > 0, MarketError::InvalidParam);
    let a = ctx.accounts;
    usdc_from_user(
        &a.funder_usdc.to_account_info(),
        &a.seed_reserve.to_account_info(),
        &a.funder.to_account_info(),
        &a.token_program.to_account_info(),
        amount,
    )?;
    a.seed_reserve.reload()?;
    emit!(ReserveFunded {
        funder: a.funder.key(),
        amount,
        balance_after: a.seed_reserve.amount,
        timestamp: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// Trading halts (spec 0018 AC-6). The keeper may only halt (early halt: the
// outcome is known early, the market still resolves at resolve_at); an admin hold
// also pauses the resolution ladder. Only the admin reopens.
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct SuspendMarket<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

pub fn suspend_market(ctx: Context<SuspendMarket>, hold_kind: u8) -> Result<()> {
    let signer = ctx.accounts.authority.key();
    let config = &ctx.accounts.config;
    let m = &mut ctx.accounts.market;
    require!(!m.is_final(), MarketError::MarketFinalized);
    match hold_kind {
        HOLD_EARLY => {
            require!(
                signer == config.keeper_authority || signer == config.admin,
                MarketError::NotAuthorized
            );
            require!(m.status == MARKET_OPEN, MarketError::NotTradable);
        }
        // An admin hold may also cover a market that is already halted or closed.
        HOLD_ADMIN => require!(signer == config.admin, MarketError::NotAuthorized),
        _ => return err!(MarketError::InvalidParam),
    }
    m.status = MARKET_SUSPENDED;
    m.hold_kind = hold_kind;
    emit!(MarketStatusChanged {
        market: m.key(),
        status: m.status,
        hold_kind,
        timestamp: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct UnsuspendMarket<'info> {
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED], bump = config.bump,
        constraint = config.admin == admin.key() @ MarketError::NotAuthorized,
    )]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
}

/// Admin: reopen a halted market. A live proposal keeps it halted until its
/// decision (spec 0017 AC-15).
pub fn unsuspend_market(ctx: Context<UnsuspendMarket>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let m = &mut ctx.accounts.market;
    require!(m.status == MARKET_SUSPENDED, MarketError::InvalidParam);
    require!(!m.proposal_live, MarketError::ProposalLive);
    m.status = reopened_status(m, now);
    m.hold_kind = HOLD_NONE;
    emit!(MarketStatusChanged {
        market: m.key(),
        status: m.status,
        hold_kind: HOLD_NONE,
        timestamp: now,
    });
    Ok(())
}
