//! The exit order crank (spec 0019 AC-32): every pass reads the program's exit
//! orders, sells each one that is due (the program checks again, so this only
//! spares failed transactions), and clears orders whose market is final or closed.
//! The keeper key pays the fees; the owner gets the proceeds and the order's rent.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use anchor_lang::prelude::Pubkey;

use crate::agent::associated_token;
use crate::chain::accounts::{
    account_discriminator, decode_exit_order, decode_market, decode_position, live_q, ConfigState,
    ExitOrderState, MarketState,
};
use crate::chain::gateway::{RpcGateway, SolanaGateway};
use crate::chain::program::{
    clear_exit_order_ix, create_ata_idempotent_ix, execute_exit_order_ix, position_pda,
};

/// What the crank does with one order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExitAction {
    /// Sell this many shares (the order's, or fewer when the owner sold some).
    Execute {
        shares: u64,
    },
    /// The market is final or gone: close the order, its rent to the owner.
    Clear,
    Wait,
}

/// The action for an order on `market` (None when the account is closed), with
/// `held` shares of its outcome left in the position.
pub fn decide(
    order: &ExitOrderState,
    market: Option<&MarketState>,
    held: u64,
    config: &ConfigState,
    now: i64,
) -> ExitAction {
    let Some(m) = market else {
        return ExitAction::Clear;
    };
    if m.is_final() {
        return ExitAction::Clear;
    }
    if config.paused || m.status != market::constants::MARKET_OPEN || now >= m.trading_closes_at {
        return ExitAction::Wait;
    }
    let q = live_q(m);
    let oi = order.outcome as usize;
    let mut chances = [0u16; 8];
    if oi >= q.len() || pool::chance_bps(q, &mut chances[..q.len()]).is_err() {
        return ExitAction::Wait;
    }
    if !market::instructions::exit_due(order.direction, order.trigger_bps, chances[oi]) {
        return ExitAction::Wait;
    }
    let shares = order.shares.min(held);
    let Ok(gross) = pool::sell_gross(q, oi, shares) else {
        return ExitAction::Wait;
    };
    let payout = gross - pool::total_fee(gross, config.trading_fee_bps);
    if shares == 0 || gross < pool::MIN_TRADE || payout < order.min_payout {
        return ExitAction::Wait;
    }
    ExitAction::Execute { shares }
}

async fn pass(gateway: &RpcGateway) -> anyhow::Result<()> {
    let (_, raw) = gateway
        .program_accounts(account_discriminator("ExitOrder"))
        .await?;
    let orders: Vec<ExitOrderState> = raw
        .iter()
        .filter_map(|a| decode_exit_order(&a.data).ok())
        .collect();
    if orders.is_empty() {
        return Ok(());
    }
    let config = gateway.get_config().await?;
    let mut market_keys: Vec<Pubkey> = orders.iter().map(|o| o.market).collect();
    market_keys.sort();
    market_keys.dedup();
    let markets: HashMap<Pubkey, MarketState> = market_keys
        .iter()
        .zip(gateway.accounts_of(&market_keys).await?)
        .filter_map(|(k, d)| Some((*k, decode_market(&d?).ok()?)))
        .collect();
    let position_keys: Vec<Pubkey> = orders
        .iter()
        .map(|o| position_pda(&o.market, &o.owner))
        .collect();
    let positions = gateway.accounts_of(&position_keys).await?;
    let now = chrono::Utc::now().timestamp();
    let keeper = gateway.keeper_pubkey();
    for (o, pos) in orders.iter().zip(positions) {
        let held = pos
            .and_then(|d| decode_position(&d).ok())
            .map(|p| p.shares[o.outcome as usize % 8])
            .unwrap_or(0);
        let market = markets.get(&o.market);
        let ixs = match decide(o, market, held, &config, now) {
            ExitAction::Wait => continue,
            ExitAction::Clear => vec![clear_exit_order_ix(
                &keeper,
                &o.market,
                &o.owner,
                o.outcome,
                o.direction,
            )],
            ExitAction::Execute { .. } => {
                let Some(m) = market else { continue };
                let creator =
                    (m.creator != Pubkey::default() && m.creator != o.owner).then_some(m.creator);
                let mut ixs: Vec<_> = creator
                    .map(|c| create_ata_idempotent_ix(&keeper, &c, &config.usdc_mint))
                    .into_iter()
                    .collect();
                ixs.push(execute_exit_order_ix(
                    &keeper,
                    &o.market,
                    &o.owner,
                    o.outcome,
                    o.direction,
                    &associated_token(&o.owner, &config.usdc_mint),
                    &config.treasury_usdc,
                    creator.map(|c| associated_token(&c, &config.usdc_mint)),
                ));
                ixs
            }
        };
        match gateway.submit(ixs).await {
            Ok(sig) => {
                tracing::info!(market = %o.market, owner = %o.owner, outcome = o.outcome, %sig, "exit order cranked")
            }
            Err(e) => {
                tracing::warn!(market = %o.market, owner = %o.owner, error = %e, "exit order crank failed")
            }
        }
    }
    Ok(())
}

pub async fn run(gateway: Arc<RpcGateway>, every: Duration) {
    loop {
        if let Err(e) = pass(&gateway).await {
            tracing::warn!(error = %e, "exit order pass failed");
        }
        tokio::time::sleep(every).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain::accounts::{config_fixture, market_fixture};

    fn order(direction: u8, trigger_bps: u16, shares: u64, min_payout: u64) -> ExitOrderState {
        ExitOrderState {
            owner: Pubkey::new_unique(),
            market: Pubkey::new_unique(),
            outcome: 0,
            direction,
            trigger_bps,
            shares,
            min_payout,
            created_ts: 0,
            bump: 255,
            _padding: [0; 32],
        }
    }

    #[test]
    fn sells_a_due_order_and_waits_otherwise() {
        let config = config_fixture(Pubkey::new_unique(), Pubkey::new_unique());
        let mut m = market_fixture(7, 0, 10_000);
        m.q[0] = 30_000_000; // chance of outcome 0: 9 / 10 = 90 %
        let now = 1_000;
        let take = order(0, 8_000, 5_000_000, 0);
        assert_eq!(
            decide(&take, Some(&m), 5_000_000, &config, now),
            ExitAction::Execute { shares: 5_000_000 }
        );
        // Fewer shares held than ordered: sells what is there.
        assert_eq!(
            decide(&take, Some(&m), 2_000_000, &config, now),
            ExitAction::Execute { shares: 2_000_000 }
        );
        assert_eq!(decide(&take, Some(&m), 0, &config, now), ExitAction::Wait);
        // Not due, a payout below the minimum, or trading closed: wait.
        assert_eq!(
            decide(
                &order(0, 9_500, 5_000_000, 0),
                Some(&m),
                5_000_000,
                &config,
                now
            ),
            ExitAction::Wait
        );
        assert_eq!(
            decide(
                &order(1, 8_000, 5_000_000, 0),
                Some(&m),
                5_000_000,
                &config,
                now
            ),
            ExitAction::Wait
        );
        assert_eq!(
            decide(
                &order(0, 8_000, 5_000_000, 5_000_000),
                Some(&m),
                5_000_000,
                &config,
                now
            ),
            ExitAction::Wait
        );
        assert_eq!(
            decide(&take, Some(&m), 5_000_000, &config, m.trading_closes_at),
            ExitAction::Wait
        );
    }

    #[test]
    fn clears_orders_of_final_or_closed_markets() {
        let config = config_fixture(Pubkey::new_unique(), Pubkey::new_unique());
        let o = order(1, 3_000, 1_000_000, 0);
        assert_eq!(decide(&o, None, 1_000_000, &config, 0), ExitAction::Clear);
        let resolved = market_fixture(7, market::constants::MARKET_RESOLVED, 10_000);
        assert_eq!(
            decide(&o, Some(&resolved), 1_000_000, &config, 0),
            ExitAction::Clear
        );
        let halted = market_fixture(7, market::constants::MARKET_SUSPENDED, 10_000);
        assert_eq!(
            decide(&o, Some(&halted), 1_000_000, &config, 0),
            ExitAction::Wait
        );
    }
}
