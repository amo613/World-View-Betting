//! Conditional exits (spec 0019 AC-32): the owner (or their session key) places an
//! order to sell up to `shares` of an outcome once the pool's chance of it reaches
//! a trigger, for at least a minimum payout; anyone may execute a due order (the
//! keeper cranks them), the proceeds and the order's rent go to the owner. The sale
//! is the same as a sell (`sell_core`), so its money path and fee split match.
use anchor_lang::prelude::*;
use anchor_spl::token::{Token, TokenAccount};

use crate::constants::*;
use crate::errors::MarketError;
use crate::events::{ExitOrderCancelled, ExitOrderExecuted, ExitOrderPlaced};
use crate::state::{Config, ExitOrder, Market, Position, Session};
use crate::utils::pool::chance_bps;

use super::user::{authorize, require_tradable, sell_core, Sale};

/// Whether an order is due at this chance.
pub fn exit_due(direction: u8, trigger_bps: u16, chance_bps: u16) -> bool {
    if direction == EXIT_AT_OR_ABOVE {
        chance_bps >= trigger_bps
    } else {
        chance_bps <= trigger_bps
    }
}

#[derive(Accounts)]
#[instruction(outcome: u8, direction: u8)]
pub struct PlaceExitOrder<'info> {
    /// The owner directly, or the session key; pays the order's rent.
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: the position holder; must be the signer or the owner of the given session.
    pub owner: UncheckedAccount<'info>,
    #[account(
        seeds = [SESSION_SEED, owner.key().as_ref(), authority.key().as_ref()],
        bump = session.bump,
    )]
    pub session: Option<Box<Account<'info, Session>>>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(seeds = [MARKET_SEED, &market.market_id.to_le_bytes()], bump = market.bump)]
    pub market: Box<Account<'info, Market>>,
    #[account(
        seeds = [POSITION_SEED, market.key().as_ref(), owner.key().as_ref()], bump = position.bump,
        constraint = position.owner == owner.key() @ MarketError::NotAuthorized,
    )]
    pub position: Box<Account<'info, Position>>,
    #[account(
        init_if_needed, payer = authority, space = ExitOrder::LEN,
        seeds = [EXIT_ORDER_SEED, market.key().as_ref(), owner.key().as_ref(), &[outcome, direction]],
        bump,
    )]
    pub exit_order: Box<Account<'info, ExitOrder>>,
    pub system_program: Program<'info, System>,
}

/// Place (or replace) the owner's exit order of this outcome and direction.
pub fn place_exit_order(
    ctx: Context<PlaceExitOrder>,
    outcome: u8,
    direction: u8,
    trigger_bps: u16,
    shares: u64,
    min_payout: u64,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let bump = ctx.bumps.exit_order;
    let a = ctx.accounts;
    require!(
        outcome < a.market.outcome_count,
        MarketError::InvalidOutcome
    );
    require!(direction <= EXIT_AT_OR_BELOW, MarketError::InvalidParam);
    require!(
        trigger_bps > 0 && (trigger_bps as u128) < BPS,
        MarketError::InvalidParam
    );
    require!(
        shares > 0 && shares <= a.position.shares[outcome as usize],
        MarketError::InsufficientShares
    );
    require_tradable(&a.config, &a.market, now)?;
    authorize(&a.authority.key(), &a.owner.key(), &mut a.session, 0, now)?;

    let o = &mut a.exit_order;
    o.owner = a.owner.key();
    o.market = a.market.key();
    o.outcome = outcome;
    o.direction = direction;
    o.trigger_bps = trigger_bps;
    o.shares = shares;
    o.min_payout = min_payout;
    o.created_ts = now;
    o.bump = bump;
    emit!(ExitOrderPlaced {
        market: o.market,
        owner: o.owner,
        outcome,
        direction,
        trigger_bps,
        shares,
        min_payout,
        timestamp: now,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct CancelExitOrder<'info> {
    pub authority: Signer<'info>,
    /// CHECK: the order's owner; gets the rent back.
    #[account(mut, address = exit_order.owner @ MarketError::NotAuthorized)]
    pub owner: UncheckedAccount<'info>,
    #[account(
        seeds = [SESSION_SEED, owner.key().as_ref(), authority.key().as_ref()],
        bump = session.bump,
    )]
    pub session: Option<Box<Account<'info, Session>>>,
    /// CHECK: the order's market, read as a Market while it exists (it may be closed).
    #[account(address = exit_order.market @ MarketError::InvalidParam)]
    pub market: UncheckedAccount<'info>,
    #[account(
        mut, close = owner,
        seeds = [
            EXIT_ORDER_SEED, market.key().as_ref(), owner.key().as_ref(),
            &[exit_order.outcome, exit_order.direction],
        ],
        bump = exit_order.bump,
    )]
    pub exit_order: Box<Account<'info, ExitOrder>>,
}

/// Close an exit order: the owner (or their session key) at any time, anyone once
/// the market is final or closed (so no order outlives its market).
pub fn cancel_exit_order(ctx: Context<CancelExitOrder>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = ctx.accounts;
    let settled = {
        let info = a.market.to_account_info();
        if info.data_is_empty() || *info.owner != crate::ID {
            true
        } else {
            Market::try_deserialize(&mut &info.data.borrow()[..])?.is_final()
        }
    };
    if !settled {
        authorize(&a.authority.key(), &a.owner.key(), &mut a.session, 0, now)?;
    }
    emit!(ExitOrderCancelled {
        market: a.exit_order.market,
        owner: a.exit_order.owner,
        outcome: a.exit_order.outcome,
        direction: a.exit_order.direction,
        timestamp: now,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct ExecuteExitOrder<'info> {
    #[account(mut)]
    pub cranker: Signer<'info>,
    /// CHECK: the order's owner: receives the proceeds (owner_usdc) and the order's rent.
    #[account(mut, address = exit_order.owner @ MarketError::NotAuthorized)]
    pub owner: UncheckedAccount<'info>,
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
        mut, close = owner,
        seeds = [
            EXIT_ORDER_SEED, market.key().as_ref(), owner.key().as_ref(),
            &[exit_order.outcome, exit_order.direction],
        ],
        bump = exit_order.bump,
    )]
    pub exit_order: Box<Account<'info, ExitOrder>>,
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

/// Sell a due order: the market is tradable and the pool's chance of the outcome
/// meets the trigger. It sells the order's shares, or fewer when the owner has
/// sold some since, for at least the order's minimum payout.
pub fn execute_exit_order(ctx: Context<ExecuteExitOrder>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let a = ctx.accounts;
    require_tradable(&a.config, &a.market, now)?;
    let (outcome, direction, trigger_bps, want, min_payout) = {
        let o = &a.exit_order;
        (
            o.outcome,
            o.direction,
            o.trigger_bps,
            o.shares,
            o.min_payout,
        )
    };
    let oi = outcome as usize;
    let n = a.market.outcome_count as usize;
    let chance = chance_bps(&a.market.q[..n])?[oi];
    require!(
        exit_due(direction, trigger_bps, chance),
        MarketError::ExitNotDue
    );
    let shares = want.min(a.position.shares[oi]);
    require!(shares > 0, MarketError::InsufficientShares);
    let owner_key = a.owner.key();
    let payout = sell_core(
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
        owner_key,
        outcome,
        shares,
        min_payout,
        now,
    )?;
    emit!(ExitOrderExecuted {
        market: a.market.key(),
        owner: owner_key,
        outcome,
        direction,
        trigger_bps,
        chance_bps: chance,
        shares,
        payout,
        cranker: a.cranker.key(),
        timestamp: now,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_order_is_due_on_its_side_of_the_trigger() {
        assert!(exit_due(EXIT_AT_OR_ABOVE, 7_000, 7_000));
        assert!(exit_due(EXIT_AT_OR_ABOVE, 7_000, 7_400));
        assert!(!exit_due(EXIT_AT_OR_ABOVE, 7_000, 6_999));
        assert!(exit_due(EXIT_AT_OR_BELOW, 3_000, 3_000));
        assert!(exit_due(EXIT_AT_OR_BELOW, 3_000, 1_200));
        assert!(!exit_due(EXIT_AT_OR_BELOW, 3_000, 3_001));
    }
}
