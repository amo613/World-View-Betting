//! Odds sync (spec 0012): periodically read every open pool via `getProgramAccounts`
//! and publish its chance per outcome to the realtime bus, so the web's `MarketOdds`
//! channel has live data even with no local trade mirror. The chance is the pool
//! math of spec 0018 AC-5 (`q_i^2 / sum q^2`, `crates/pool`), the same number the
//! program writes into every Traded event.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use crate::chain::accounts::{live_q, MarketState};
use crate::chain::gateway::{GatewayError, SolanaGateway};
use crate::realtime::bus::Bus;
use crate::realtime::{Channel, Update};

/// Chance per live outcome in basis points (floored, so the sum may be a hair under 10000).
pub fn chance_bps(m: &MarketState) -> Vec<u16> {
    let q = live_q(m);
    let mut out = vec![0u16; q.len()];
    // A q above MAX_Q cannot exist on chain (the program caps it); show zeros if it did.
    let _ = pool::chance_bps(q, &mut out);
    out
}

/// The odds channel state: the chance plus the pool (strings, u64 safe) so the web
/// can refresh its trade preview without a refetch.
pub fn odds_payload(m: &MarketState, prices: &[u16]) -> String {
    let q: Vec<String> = live_q(m).iter().map(|v| v.to_string()).collect();
    serde_json::json!({
        "market_id": m.market_id,
        "prices_bps": prices,
        "q": q,
        "pool_amount": m.pool_amount.to_string(),
        "bonus_amount": m.bonus_amount.to_string(),
        "seed_shares": m.seed_shares.to_string(),
    })
    .to_string()
}

/// Poll open markets once and publish odds that changed since the last poll
/// (dedupe): `last` carries every market's previous chance across calls, so an
/// unchanged market never republishes. An empty `last` (first call) always
/// publishes.
pub async fn tick(
    gateway: &dyn SolanaGateway,
    bus: &Bus,
    last: &mut HashMap<u64, Vec<u16>>,
    seq: &mut u64,
) -> Result<(), GatewayError> {
    let (slot, markets) = gateway.list_open_markets_at().await?;
    for m in markets {
        let prices = chance_bps(&m);
        let changed = last.get(&m.market_id).map(|p| p != &prices).unwrap_or(true);
        if changed {
            // The version is the read slot (monotonic across restarts); a gateway
            // without slots falls back to a process sequence.
            *seq = if slot > 0 {
                slot.max(*seq + 1)
            } else {
                *seq + 1
            };
            bus.publish(Update {
                channel: Channel::MarketOdds(m.market_id),
                seq: *seq,
                payload: odds_payload(&m, &prices),
            })
            .await;
            last.insert(m.market_id, prices);
        }
    }
    Ok(())
}

/// The spawned polling loop (wired in main.rs `run()`, next to the keeper loop).
pub async fn run<G: SolanaGateway + 'static>(gateway: Arc<G>, bus: Bus, poll_interval: Duration) {
    let mut last: HashMap<u64, Vec<u16>> = HashMap::new();
    let mut seq: u64 = 0;
    loop {
        if let Err(e) = tick(gateway.as_ref(), &bus, &mut last, &mut seq).await {
            tracing::debug!(error = %e, "chain-sync: list_open_markets failed");
        }
        tokio::time::sleep(poll_interval).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain::accounts::{config_fixture, market_fixture};
    use crate::chain::gateway::MockGateway;
    use crate::keeper::rules::MARKET_OPEN;
    use anchor_lang::solana_program::pubkey::Pubkey;

    #[test]
    fn the_chance_is_the_pool_math_of_the_program() {
        let mut m = market_fixture(1, MARKET_OPEN, 1_000);
        assert_eq!(chance_bps(&m), vec![5_000, 5_000]);
        // The first 10 tUSDC bet of the spec 0018 walk through (no fee): about 82.8 %.
        m.q[0] = 10_000_000 + pool::buy_shares(&[10_000_000, 10_000_000], 0, 10_000_000).unwrap();
        assert_eq!(chance_bps(&m)[0], 8_284);
        let payload: serde_json::Value =
            serde_json::from_str(&odds_payload(&m, &chance_bps(&m))).unwrap();
        assert_eq!(payload["q"][1], "10000000");
        assert_eq!(payload["pool_amount"], "14142136");
    }

    #[tokio::test]
    async fn publishes_odds_only_when_changed_and_dedupes_repeat_polls() {
        let keeper = Pubkey::new_unique();
        let market = market_fixture(1, MARKET_OPEN, 1_000);
        let gw = MockGateway::new(keeper, config_fixture(keeper, keeper), vec![market]);
        let bus = Bus::in_process(16);
        let mut rx = bus.subscribe();
        let mut last = HashMap::new();
        let mut seq = 0u64;

        tick(&gw, &bus, &mut last, &mut seq).await.unwrap();
        let first = rx.try_recv().expect("first poll publishes");
        assert_eq!(first.channel, Channel::MarketOdds(1));

        // An unchanged pool: a second poll must not republish.
        tick(&gw, &bus, &mut last, &mut seq).await.unwrap();
        assert!(rx.try_recv().is_err());
    }
}
