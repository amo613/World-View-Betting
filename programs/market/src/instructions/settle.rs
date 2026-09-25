//! Shared money steps: the finalization of a pool (spec 0018 AC-7, AC-8) and the
//! solvency checks every money instruction ends with (spec 0018 AC-2).
use anchor_lang::prelude::*;
use anchor_spl::token::TokenAccount;

use crate::constants::*;
use crate::errors::MarketError;
use crate::events::{MarketResolved, MarketVoided};
use crate::state::{Config, Market};
use crate::utils::math::sub_u64;
use crate::utils::pool::{floor_c, settle_void, settle_winner, Settlement};
use crate::utils::transfer::usdc_from_program;

/// The program owned token accounts a finalization moves money between.
pub(crate) struct Vaults<'info> {
    pub config: AccountInfo<'info>,
    pub config_bump: u8,
    pub collateral_vault: AccountInfo<'info>,
    pub seed_reserve: AccountInfo<'info>,
    pub token_program: AccountInfo<'info>,
}

impl<'info> Vaults<'info> {
    pub fn pay(
        &self,
        from: &AccountInfo<'info>,
        to: &AccountInfo<'info>,
        amount: u64,
    ) -> Result<()> {
        usdc_from_program(
            from,
            to,
            &self.config,
            self.config_bump,
            &self.token_program,
            amount,
        )
    }
}

/// Fix the settlement on the market and move the seed's due to the reserve,
/// inside the finalizing instruction.
fn apply_settlement(
    config: &mut Config,
    market: &mut Market,
    st: &Settlement,
    v: &Vaults,
    now: i64,
) -> Result<()> {
    market.payout_mode = st.payout_mode;
    market.win_pot = st.win_pot;
    market.win_divisor = st.win_divisor;
    market.refund_pot = st.refund_pot;
    market.refund_divisor = st.refund_divisor;
    market.seed_due = st.seed_due;
    market.paid_out = st.seed_due;
    market.finalized_ts = now;
    v.pay(&v.collateral_vault, &v.seed_reserve, st.seed_due)?;
    config.total_booked = sub_u64(config.total_booked, st.seed_due)?;
    Ok(())
}

/// Resolve a pool to outcome `w` (spec 0018 AC-7).
#[allow(clippy::too_many_arguments)]
pub(crate) fn resolve_pool(
    config: &mut Config,
    market: &mut Market,
    market_key: Pubkey,
    w: u8,
    observed_value: i64,
    observed_at: i64,
    path: u8,
    v: &Vaults,
    now: i64,
) -> Result<()> {
    require!(!market.is_final(), MarketError::MarketFinalized);
    require!(w < market.outcome_count, MarketError::InvalidOutcome);
    let pot = market.pot()?;
    let st = settle_winner(
        pot,
        market.q[w as usize],
        market.seed_shares,
        market.seed_cost,
        market.cost_basis_total,
    );
    apply_settlement(config, market, &st, v, now)?;
    market.status = MARKET_RESOLVED;
    market.winning_outcome = w;
    market.observed_value = observed_value;
    market.observed_at = observed_at;
    emit!(MarketResolved {
        market: market_key,
        winning_outcome: w,
        observed_value,
        path,
        pot,
        payout_mode: st.payout_mode,
        win_pot: st.win_pot,
        win_divisor: st.win_divisor,
        refund_pot: st.refund_pot,
        refund_divisor: st.refund_divisor,
        seed_due: st.seed_due,
        timestamp: now,
    });
    Ok(())
}

/// Void a pool (spec 0018 AC-8): the seed keeps at least `s`, users get their cost
/// basis back while the pot allows.
pub(crate) fn void_pool(
    config: &mut Config,
    market: &mut Market,
    market_key: Pubkey,
    reason: u8,
    v: &Vaults,
    now: i64,
) -> Result<()> {
    require!(!market.is_final(), MarketError::MarketFinalized);
    let pot = market.pot()?;
    let st = settle_void(
        pot,
        market.seed_shares,
        market.seed_cost,
        market.cost_basis_total,
    );
    apply_settlement(config, market, &st, v, now)?;
    market.status = MARKET_VOID;
    market.void_reason = reason;
    market.winning_outcome = WINNER_NONE;
    emit!(MarketVoided {
        market: market_key,
        reason,
        pot,
        refund_pot: st.refund_pot,
        refund_divisor: st.refund_divisor,
        seed_due: st.seed_due,
        timestamp: now,
    });
    Ok(())
}

/// Spec 0018 AC-2: the pool covers `C(q)`.
pub(crate) fn assert_pool_covers(market: &Market) -> Result<()> {
    let n = market.outcome_count as usize;
    require!(
        market.pool_amount >= floor_c(&market.q[..n])?,
        MarketError::Insolvent
    );
    Ok(())
}

/// Spec 0018 AC-2: the collateral vault holds at least every booked amount. A
/// donation can only raise the balance, so this can never be used to block a market.
pub(crate) fn assert_booked(
    collateral_vault: &mut Account<TokenAccount>,
    total_booked: u64,
) -> Result<()> {
    collateral_vault.reload()?;
    require!(
        collateral_vault.amount >= total_booked,
        MarketError::Insolvent
    );
    Ok(())
}

/// Where a halted market goes when it reopens: Open before trading close, else Closed.
pub(crate) fn reopened_status(market: &Market, now: i64) -> u8 {
    if now < market.trading_closes_at {
        MARKET_OPEN
    } else {
        MARKET_CLOSED
    }
}
