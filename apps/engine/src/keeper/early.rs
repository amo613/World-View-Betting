//! Early determination (spec 0008 AC-5, spec 0009 AC-4): a count that can only grow
//! (a USGS window count bound with gte, "an M5+ quake near Tokyo before T") is
//! decided the moment it reaches its threshold, while trading would still be open
//! until shortly before T. The watcher suspends such a market at once, so nobody
//! trades a result that is already known; the keeper still resolves it at its
//! resolve time, from the same anchored window (the program settles a suspended
//! market like an open one).
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use crate::chain::gateway::{RpcGateway, SolanaGateway};
use crate::chain::program::suspend_market_ix;
use crate::db::Db;
use crate::feeds::FeedRegistry;
use crate::keeper::rules::HOLD_EARLY;

pub async fn run(
    db: Arc<Db>,
    gateway: Arc<RpcGateway>,
    registry: Arc<FeedRegistry>,
    every: Duration,
) {
    loop {
        if let Err(e) = pass(&db, &gateway, &registry).await {
            tracing::warn!(error = %e, "early determination pass failed");
        }
        tokio::time::sleep(every).await;
    }
}

async fn pass(db: &Db, gateway: &RpcGateway, registry: &FeedRegistry) -> anyhow::Result<()> {
    let rows = db
        .client()
        .query(
            "SELECT m.id, m.market_id::text, ob.params FROM markets m JOIN oracle_bindings ob ON ob.market_id = m.id \
             WHERE m.status = 'open' AND m.market_id IS NOT NULL AND m.trading_closes_at > now() AND m.resolution_mode = 'direct' \
               AND ob.feed_source = 'usgs' AND ob.params->>'comparator' IN ('gte', 'ge', '>=')",
            &[],
        )
        .await?;
    let Some(usgs) = registry.get("usgs") else {
        return Ok(());
    };
    for row in rows {
        let id: i64 = row.get(0);
        let market_id: String = row.get(1);
        let params: Value = row.get(2);
        let (Ok(market_id), Some(query), Some(threshold)) = (
            market_id.parse::<u64>(),
            params.get("query").and_then(Value::as_str),
            params.get("threshold").and_then(Value::as_i64),
        ) else {
            continue;
        };
        let count = match usgs.fetch(query).await {
            Ok(r) => r.value,
            Err(e) => {
                tracing::debug!(market_id, error = %e, "early determination: usgs unreadable");
                continue;
            }
        };
        if count < threshold {
            continue;
        }
        // An early halt: the market still resolves at its resolve time (spec 0018 AC-6).
        gateway
            .submit(vec![suspend_market_ix(
                &gateway.keeper_pubkey(),
                market_id,
                HOLD_EARLY,
            )])
            .await?;
        // The sweep reopens the row if the chain disagrees (suspended is not final).
        db.client()
            .execute(
                "UPDATE markets SET status = 'suspended', hold_kind = 'early_halt' WHERE id = $1 AND status = 'open'",
                &[&id],
            )
            .await?;
        tracing::info!(
            market_id,
            count,
            threshold,
            "decided early: trading suspended"
        );
    }
    Ok(())
}
