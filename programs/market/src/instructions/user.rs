//! User instructions: buy and sell outcome shares against the pool (spec 0018
//! AC-1, AC-4), claim after the market finalizes (AC-7, AC-8), and open or close
//! a session key (spec 0016).
use anchor_lang::prelude::*;
use anchor_spl::token::{Token, TokenAccount};

use crate::constants::*;
use crate::errors::MarketError;
use crate::events::{Claimed, SessionCreated, SessionRevoked, Traded};
use crate::state::{Config, Market, Position, Session};
use crate::utils::math::{add_u64, sub_u64};
use crate::utils::pool::{
    buy_shares, chance_bps, claim_amount, cost_basis_removed, route_platform, sell_gross,
    split_fee, total_fee, Settlement, MIN_TRADE,
};
use crate::utils::transfer::{usdc_from_program, usdc_from_user, usdc_from_user_via_session};

use super::settle::{assert_booked, assert_pool_covers};

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/// Tradable (spec 0018 AC-6): not paused, status Open (a halt, a close or a
/// finalization all block), and the clock is still before trading close.
pub(crate) fn require_tradable(config: &Config, market: &Market, now: i64) -> Result<()> {
    require!(!config.paused, MarketError::Paused);
    require!(
        market.status == MARKET_OPEN && now < market.trading_closes_at,
        MarketError::NotTradable
    );
    Ok(())
}

/// Either the owner signs directly, or a session key with a valid session PDA.
/// Returns true when trading through the session (transfers then use the session
/// PDA as the SPL delegate). `spend` counts against the session budget.
pub(crate) fn authorize(
    authority: &Pubkey,
    owner: &Pubkey,
    session: &mut Option<Box<Account<Session>>>,
    spend: u64,
    now: i64,
) -> Result<bool> {
    match session {
        Some(s) => {
            require!(
                s.owner == *owner && s.session_key == *authority,
                MarketError::SessionMismatch
            );
            require!(now < s.expires_ts, MarketError::SessionExpired);
            // Saturating: an uncapped session (max_spend = u64::MAX) can never overflow.
            let spent = s.spent_usd.saturating_add(spend);
            require!(spent <= s.max_spend_usd, MarketError::SessionSpendExceeded);
            s.spent_usd = spent;
            Ok(true)
        }
        None => {
            require!(authority == owner, MarketError::NotAuthorized);
            Ok(false)
        }
    }
}

/// The creator earns only on a market with a creator, and never on a self trade by
/// the beneficial owner (spec 0011 AC-5, AC-15; spec 0018 AC-4).
fn creator_eligible(market: &Market, owner: &Pubkey) -> bool {
    market.creator != Pubkey::default() && *owner != market.creator
}

/// The creator's token account, checked, when the creator is owed a fee part.
fn creator_account<'a, 'info>(
    creator_usdc: &'a Option<Box<Account<'info, TokenAccount>>>,
    market: &Market,
    config: &Config,
) -> Result<&'a Account<'info, TokenAccount>> {
    let cu = creator_usdc.as_ref().ok_or(MarketError::NotAuthorized)?;
    require!(
        cu.owner == market.creator && cu.mint == config.usdc_mint,
        MarketError::NotAuthorized
    );
    Ok(cu)
}

/// Average price per share in basis points (display only; rounding can nudge it
/// a hair above one, so it is capped there).
fn avg_price_bps(money: u64, shares: u64) -> u16 {
    if shares == 0 {
        return 0;
    }
    ((money as u128 * BPS) / shares as u128).min(BPS) as u16
}

// ---------------------------------------------------------------------------
// Buy
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct Buy<'info> {
    /// The owner directly, or the session key; pays rent for a new position and the tx fee.
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: position holder; must be the signer or the owner of the given session.
    pub owner: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, owner.key().as_ref(), authority.key().as_ref()],
        bump = session.bump,
    )]
    pub session: Option<Box<Account<'info, Session>>>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        init_if_needed, payer = authority, space = Position::LEN,
        seeds = [POSITION_SEED, market.key().as_ref(), owner.key().as_ref()], bump,
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(
        mut,
        constraint = owner_usdc.mint == config.usdc_mint @ MarketError::InvalidParam,
        constraint = owner_usdc.owner == owner.key() @ MarketError::NotAuthorized,
    )]
    pub owner_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.collateral_vault @ MarketError::InvalidParam)]
    pub collateral_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.seed_reserve @ MarketError::InvalidParam)]
    pub seed_reserve: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.treasury_usdc @ MarketError::InvalidParam)]
    pub treasury_usdc: Box<Account<'info, TokenAccount>>,
    /// The market creator's account; needed only when the creator is owed a fee part.
    #[account(mut)]
    pub creator_usdc: Option<Box<Account<'info, TokenAccount>>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

/// Move `amount` from the owner's account (the owner signs, or the session PDA as delegate).
fn pay_from_owner<'info>(
    a: &Buy<'info>,
    via_session: bool,
    to: &AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    let from = a.owner_usdc.to_account_info();
    let token_program = a.token_program.to_account_info();
    if via_session {
        let s = a.session.as_ref().ok_or(MarketError::SessionMismatch)?;
        usdc_from_user_via_session(
            &from,
            to,
            &s.to_account_info(),
            &a.owner.key(),
            &a.authority.key(),
            s.bump,
            &token_program,
            amount,
        )
    } else {
        usdc_from_user(
            &from,
            to,
            &a.authority.to_account_info(),
            &token_program,
            amount,
        )
    }
}

/// Buy `outcome` with `amount` (gross, the fee included). The net enters the pool,
/// the fee's pool part goes to the market's bonus, the creator part to the creator,
/// and the platform part to the seed reserve until its target, then the treasury.
pub fn buy(ctx: Context<Buy>, outcome: u8, amount: u64, min_shares_out: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let position_bump = ctx.bumps.position;
    let a = ctx.accounts;
    require!(amount >= MIN_TRADE, MarketError::TradeTooSmall);
    require!(
        outcome < a.market.outcome_count,
        MarketError::InvalidOutcome
    );
    require_tradable(&a.config, &a.market, now)?;
    let via_session = authorize(
        &a.authority.key(),
        &a.owner.key(),
        &mut a.session,
        amount,
        now,
    )?;

    let owner_key = a.owner.key();
    let fee = total_fee(amount, a.config.trading_fee_bps);
    let net = sub_u64(amount, fee)?;
    let split = split_fee(
        fee,
        a.config.fee_pool_bps,
        a.config.fee_creator_bps,
        creator_eligible(&a.market, &owner_key),
    );
    let (to_reserve, to_treasury) = route_platform(
        split.platform,
        a.seed_reserve.amount,
        a.config.reserve_target,
    );

    let n = a.market.outcome_count as usize;
    let oi = outcome as usize;
    let x = buy_shares(&a.market.q[..n], oi, net)?;
    require!(
        x > 0 && x >= min_shares_out,
        MarketError::SharesBelowMinimum
    );

    let into_pool = add_u64(net, split.pool)?;
    pay_from_owner(
        a,
        via_session,
        &a.collateral_vault.to_account_info(),
        into_pool,
    )?;
    if split.creator > 0 {
        let cu = creator_account(&a.creator_usdc, &a.market, &a.config)?;
        pay_from_owner(a, via_session, &cu.to_account_info(), split.creator)?;
    }
    pay_from_owner(
        a,
        via_session,
        &a.seed_reserve.to_account_info(),
        to_reserve,
    )?;
    pay_from_owner(
        a,
        via_session,
        &a.treasury_usdc.to_account_info(),
        to_treasury,
    )?;

    let market_key = a.market.key();
    let m = &mut a.market;
    m.q[oi] = add_u64(m.q[oi], x)?;
    m.pool_amount = add_u64(m.pool_amount, net)?;
    m.bonus_amount = add_u64(m.bonus_amount, split.pool)?;
    m.cost_basis_total = add_u64(m.cost_basis_total, net)?;
    let pos = &mut a.position;
    if pos.owner == Pubkey::default() {
        pos.owner = owner_key;
        pos.market = market_key;
        pos.bump = position_bump;
        // The rent always returns to the beneficial owner on claim, even when a
        // session key paid it (spec 0016 AC-12b).
        pos.rent_payer = owner_key;
        m.open_positions = m
            .open_positions
            .checked_add(1)
            .ok_or(MarketError::MathOverflow)?;
    } else {
        require!(
            pos.owner == owner_key && pos.market == market_key,
            MarketError::NotAuthorized
        );
    }
    pos.shares[oi] = add_u64(pos.shares[oi], x)?;
    pos.cost_basis[oi] = add_u64(pos.cost_basis[oi], net)?;
    a.config.total_booked = add_u64(a.config.total_booked, into_pool)?;

    assert_pool_covers(m)?;
    assert_booked(&mut a.collateral_vault, a.config.total_booked)?;

    emit!(Traded {
        market: market_key,
        owner: owner_key,
        outcome,
        kind: 0,
        shares: x,
        amount,
        price_bps: avg_price_bps(net, x),
        fee,
        pool_fee: split.pool,
        creator_fee: split.creator,
        reserve_fee: to_reserve,
        treasury_fee: to_treasury,
        cost_basis_removed: 0,
        prices_bps_after: chance_bps(&m.q[..n])?,
        q_after: m.q,
        pool_amount_after: m.pool_amount,
        bonus_amount_after: m.bonus_amount,
        shares_after: pos.shares[oi],
        cost_basis_after: pos.cost_basis[oi],
        timestamp: now,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// Sell
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct Sell<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: position holder (signer or session owner); receives the proceeds on owner_usdc.
    pub owner: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [SESSION_SEED, owner.key().as_ref(), authority.key().as_ref()],
        bump = session.bump,
    )]
    pub session: Option<Box<Account<'info, Session>>>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut,
        seeds = [POSITION_SEED, market.key().as_ref(), owner.key().as_ref()], bump = position.bump,
        constraint = position.owner == owner.key() @ MarketError::NotAuthorized,
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(
        mut,
        constraint = owner_usdc.mint == config.usdc_mint @ MarketError::InvalidParam,
        constraint = owner_usdc.owner == owner.key() @ MarketError::NotAuthorized,
    )]
    pub owner_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.collateral_vault @ MarketError::InvalidParam)]
    pub collateral_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.seed_reserve @ MarketError::InvalidParam)]
    pub seed_reserve: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.treasury_usdc @ MarketError::InvalidParam)]
    pub treasury_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub creator_usdc: Option<Box<Account<'info, TokenAccount>>>,
    pub token_program: Program<'info, Token>,
}

/// Sell `shares` of `outcome`: the gross comes out of the pool, the fee is split
/// the same way as on a buy, and the owner receives the rest.
pub fn sell(ctx: Context<Sell>, outcome: u8, shares: u64, min_proceeds: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = ctx.accounts;
    require!(
        outcome < a.market.outcome_count,
        MarketError::InvalidOutcome
    );
    require_tradable(&a.config, &a.market, now)?;
    // Sells spend no session budget (money flows to the owner).
    authorize(&a.authority.key(), &a.owner.key(), &mut a.session, 0, now)?;
    sell_core(
        Sale {
            config: &mut a.config,
            market: &mut a.market,
            position: &mut a.position,
            owner_usdc: &a.owner_usdc,
            collateral_vault: &mut a.collateral_vault,
            seed_reserve: &a.seed_reserve,
            treasury_usdc: &a.treasury_usdc,
            creator_usdc: &a.creator_usdc,
            token_program: &a.token_program,
        },
        a.owner.key(),
        outcome,
        shares,
        min_proceeds,
        now,
    )?;
    Ok(())
}

/// The accounts a sale moves money through: a sell, and an executed exit order.
pub(crate) struct Sale<'a, 'info> {
    pub config: &'a mut Box<Account<'info, Config>>,
    pub market: &'a mut Box<Account<'info, Market>>,
    pub position: &'a mut Box<Account<'info, Position>>,
    pub owner_usdc: &'a Account<'info, TokenAccount>,
    pub collateral_vault: &'a mut Box<Account<'info, TokenAccount>>,
    pub seed_reserve: &'a Account<'info, TokenAccount>,
    pub treasury_usdc: &'a Account<'info, TokenAccount>,
    pub creator_usdc: &'a Option<Box<Account<'info, TokenAccount>>>,
    pub token_program: &'a Program<'info, Token>,
}

/// Sell `shares` of `outcome` for `owner_key` on a tradable market: pay the owner
/// the gross less the fee (at least `min_proceeds`), split the fee, update the pool
/// and the position, and emit `Traded`. Returns the owner's payout.
pub(crate) fn sell_core(
    s: Sale,
    owner_key: Pubkey,
    outcome: u8,
    shares: u64,
    min_proceeds: u64,
    now: i64,
) -> Result<u64> {
    require!(shares > 0, MarketError::InvalidParam);
    let oi = outcome as usize;
    let n = s.market.outcome_count as usize;
    let held = s.position.shares[oi];
    require!(shares <= held, MarketError::InsufficientShares);
    let gross = sell_gross(&s.market.q[..n], oi, shares)?;
    require!(gross >= MIN_TRADE, MarketError::TradeTooSmall);
    let fee = total_fee(gross, s.config.trading_fee_bps);
    let payout = sub_u64(gross, fee)?;
    require!(payout >= min_proceeds, MarketError::ProceedsBelowMinimum);
    let split = split_fee(
        fee,
        s.config.fee_pool_bps,
        s.config.fee_creator_bps,
        creator_eligible(s.market, &owner_key),
    );
    let (to_reserve, to_treasury) = route_platform(
        split.platform,
        s.seed_reserve.amount,
        s.config.reserve_target,
    );

    let config_info = s.config.to_account_info();
    let bump = s.config.bump;
    let vault = s.collateral_vault.to_account_info();
    let token_program = s.token_program.to_account_info();
    usdc_from_program(
        &vault,
        &s.owner_usdc.to_account_info(),
        &config_info,
        bump,
        &token_program,
        payout,
    )?;
    if split.creator > 0 {
        let cu = creator_account(s.creator_usdc, s.market, s.config)?;
        usdc_from_program(
            &vault,
            &cu.to_account_info(),
            &config_info,
            bump,
            &token_program,
            split.creator,
        )?;
    }
    usdc_from_program(
        &vault,
        &s.seed_reserve.to_account_info(),
        &config_info,
        bump,
        &token_program,
        to_reserve,
    )?;
    usdc_from_program(
        &vault,
        &s.treasury_usdc.to_account_info(),
        &config_info,
        bump,
        &token_program,
        to_treasury,
    )?;

    let pos = s.position;
    let cost_removed = cost_basis_removed(pos.cost_basis[oi], held, shares);
    pos.cost_basis[oi] = sub_u64(pos.cost_basis[oi], cost_removed)?;
    pos.shares[oi] = sub_u64(held, shares)?;
    let m = s.market;
    m.q[oi] = sub_u64(m.q[oi], shares)?;
    m.pool_amount = sub_u64(m.pool_amount, gross)?;
    m.bonus_amount = add_u64(m.bonus_amount, split.pool)?;
    m.cost_basis_total = sub_u64(m.cost_basis_total, cost_removed)?;
    // What left the vault: the proceeds, the creator part and the platform part.
    s.config.total_booked = sub_u64(s.config.total_booked, sub_u64(gross, split.pool)?)?;

    assert_pool_covers(m)?;
    assert_booked(s.collateral_vault, s.config.total_booked)?;

    emit!(Traded {
        market: m.key(),
        owner: owner_key,
        outcome,
        kind: 1,
        shares,
        amount: gross,
        price_bps: avg_price_bps(gross, shares),
        fee,
        pool_fee: split.pool,
        creator_fee: split.creator,
        reserve_fee: to_reserve,
        treasury_fee: to_treasury,
        cost_basis_removed: cost_removed,
        prices_bps_after: chance_bps(&m.q[..n])?,
        q_after: m.q,
        pool_amount_after: m.pool_amount,
        bonus_amount_after: m.bonus_amount,
        shares_after: pos.shares[oi],
        cost_basis_after: pos.cost_basis[oi],
        timestamp: now,
    });
    Ok(payout)
}

// ---------------------------------------------------------------------------
// Claim
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct Claim<'info> {
    pub cranker: Signer<'info>,
    /// CHECK: position holder, receives the payout (owner_usdc).
    pub owner: UncheckedAccount<'info>,
    /// CHECK: paid the position rent and gets it back on close.
    #[account(mut, address = position.rent_payer @ MarketError::NotAuthorized)]
    pub rent_payer: UncheckedAccount<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        mut, close = rent_payer,
        seeds = [POSITION_SEED, market.key().as_ref(), owner.key().as_ref()], bump = position.bump,
        constraint = position.owner == owner.key() @ MarketError::NotAuthorized,
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(
        mut,
        constraint = owner_usdc.mint == config.usdc_mint @ MarketError::InvalidParam,
        constraint = owner_usdc.owner == owner.key() @ MarketError::NotAuthorized,
    )]
    pub owner_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = config.collateral_vault @ MarketError::InvalidParam)]
    pub collateral_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// Pay a position its due from the fixed settlement (spec 0018 "Claims") and close
/// it; a zero due still closes it, so the market can close afterwards.
pub fn claim(ctx: Context<Claim>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.market.is_final(), MarketError::MarketNotFinalized);
    let n = a.market.outcome_count as usize;
    let pos = &a.position;
    let mut cost_basis = 0u64;
    for &c in &pos.cost_basis[..n] {
        cost_basis = add_u64(cost_basis, c)?;
    }
    let m = &a.market;
    let st = Settlement {
        payout_mode: m.payout_mode,
        win_pot: m.win_pot,
        win_divisor: m.win_divisor,
        refund_pot: m.refund_pot,
        refund_divisor: m.refund_divisor,
        seed_due: m.seed_due,
    };
    let (outcome, winning_shares) = if m.status == MARKET_RESOLVED {
        (m.winning_outcome, pos.shares[m.winning_outcome as usize])
    } else {
        (WINNER_NONE, 0)
    };
    let due = claim_amount(&st, winning_shares, cost_basis);
    let paid_after = add_u64(m.paid_out, due)?;
    require!(paid_after <= m.pot()?, MarketError::Insolvent);

    usdc_from_program(
        &a.collateral_vault.to_account_info(),
        &a.owner_usdc.to_account_info(),
        &a.config.to_account_info(),
        a.config.bump,
        &a.token_program.to_account_info(),
        due,
    )?;
    let m = &mut a.market;
    m.paid_out = paid_after;
    m.open_positions = m
        .open_positions
        .checked_sub(1)
        .ok_or(MarketError::MathOverflow)?;
    a.config.total_booked = sub_u64(a.config.total_booked, due)?;
    assert_booked(&mut a.collateral_vault, a.config.total_booked)?;

    emit!(Claimed {
        market: m.key(),
        owner: a.owner.key(),
        payout: due,
        outcome,
        shares_redeemed: winning_shares,
        cost_basis,
        timestamp: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct CreateSession<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    /// CHECK: the browser keypair; only its address is stored.
    pub session_key: UncheckedAccount<'info>,
    #[account(
        init, payer = owner, space = Session::LEN,
        seeds = [SESSION_SEED, owner.key().as_ref(), session_key.key().as_ref()], bump,
    )]
    pub session: Box<Account<'info, Session>>,
    pub system_program: Program<'info, System>,
}

pub fn create_session(
    ctx: Context<CreateSession>,
    expires_ts: i64,
    max_spend_usd: u64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(
        expires_ts > now && expires_ts <= now + MAX_SESSION_SECONDS,
        MarketError::InvalidParam
    );
    require!(max_spend_usd > 0, MarketError::InvalidParam);
    let s = &mut ctx.accounts.session;
    s.owner = ctx.accounts.owner.key();
    s.session_key = ctx.accounts.session_key.key();
    s.expires_ts = expires_ts;
    s.max_spend_usd = max_spend_usd;
    s.spent_usd = 0;
    s.bump = ctx.bumps.session;
    emit!(SessionCreated {
        owner: s.owner,
        session_key: s.session_key,
        expires_ts,
        max_spend_usd,
        timestamp: now,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct RevokeSession<'info> {
    #[account(mut)]
    pub owner: Signer<'info>,
    #[account(
        mut, close = owner,
        seeds = [SESSION_SEED, owner.key().as_ref(), session.session_key.as_ref()], bump = session.bump,
        has_one = owner @ MarketError::NotAuthorized,
    )]
    pub session: Box<Account<'info, Session>>,
}

pub fn revoke_session(ctx: Context<RevokeSession>) -> Result<()> {
    // The account closes after this body runs; read what the mirror needs first.
    let s = &ctx.accounts.session;
    emit!(SessionRevoked {
        owner: s.owner,
        session_key: s.session_key,
        spent_usd: s.spent_usd,
        timestamp: Clock::get()?.unix_timestamp,
    });
    Ok(())
}
