//! Early detection for the data kinds (spec 0017 AC-15, AC-28): while an optimistic
//! data market trades, its source is read at the kind's cadence. When the outcome can
//! no longer flip, trading halts first and the early proposal follows:
//! - counts that only grow (executive orders, a passed vote) and "first observed"
//!   marks (a storm's category, a Kp level, stars or views) settle once reached;
//! - a poll market settles the moment its poll is published, whatever it shows.
//!
//! A user hint checked since the last read triggers a read at once (the optimistic
//! child's early check). Truth Social posts have their own poller (`truth`); mention
//! markets and sports results propose after their event.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use ed25519_dalek::SigningKey;
use market::constants::HOLD_ADMIN;
use serde_json::json;

use super::evidence::store_reading;
use super::rules::settled_early;
use super::store::{optimistic_markets, OptimisticMarket};
use super::{halt, now_ts, propose, AgentParams};
use crate::chain::gateway::{RpcGateway, SolanaGateway};
use crate::db::Db;
use crate::feeds::FeedRegistry;
use crate::oracle::Binding;

/// A failed early read is tried again after this long.
const RETRY_SECS: i64 = 60;

/// How often each watched kind reads its source (the source adapters' cadences).
pub fn cadence_secs(kind: &str) -> Option<i64> {
    match kind {
        "executive_orders" => Some(600),
        "poll_threshold" => Some(600),
        "vote_result" => Some(900),
        "hazard" => Some(900),
        "attention" => Some(600),
        // Spec 0019 AC-18: a lift off, a report or a designation settles Yes early.
        "launch" => Some(900),
        "outbreak" => Some(1_800),
        "sanctions" => Some(3_600),
        "ground_stop" => Some(300),
        "gps_jam" => Some(900),
        _ => None,
    }
}

/// The outcome a reading settles early, if any: a poll at publication, the other
/// kinds once the value sits in an outcome open to the top. An attention market settles
/// early only on a "first observed" mark (stars, total views), never on a day's views.
pub fn early_outcome(
    kind: &str,
    first_observed: bool,
    binding: &Binding,
    value: i64,
) -> Option<u8> {
    match kind {
        "poll_threshold" => binding.outcome_for(value),
        "attention" if !first_observed => None,
        _ => settled_early(binding, value),
    }
}

pub async fn run(
    db: Arc<Db>,
    gw: Arc<RpcGateway>,
    registry: Arc<FeedRegistry>,
    key: SigningKey,
    params: Arc<AgentParams>,
    every: Duration,
) {
    tracing::info!(every_secs = every.as_secs(), "early watcher started");
    let mut next: HashMap<u64, i64> = HashMap::new();
    loop {
        match optimistic_markets(&db, None).await {
            Ok(markets) => {
                let now = now_ts();
                for om in markets.iter().filter(|m| cadence_secs(&m.kind).is_some()) {
                    let every = cadence_secs(&om.kind).unwrap_or(600);
                    if let Some(t) = next.get(&om.market_id).copied().filter(|t| now < *t) {
                        // Not due: only a hint checked since the last read calls a read now.
                        if !hint_since(&db, om.db_id, t - every).await.unwrap_or(false) {
                            continue;
                        }
                        tracing::info!(
                            market_id = om.market_id,
                            "early watch: a checked hint triggers a read"
                        );
                    }
                    next.insert(om.market_id, now + every);
                    if let Err(e) = watch_one(&db, &gw, &registry, &key, &params, om, now).await {
                        // A failed read (an RPC rate limit) is tried again in a minute,
                        // not only after the kind's whole cadence.
                        next.insert(om.market_id, now + RETRY_SECS);
                        tracing::warn!(market_id = om.market_id, error = %e, "early watch failed; retried in a minute");
                    }
                }
            }
            Err(e) => tracing::warn!(error = %e, "early watcher: cannot read the markets"),
        }
        tokio::time::sleep(every).await;
    }
}

/// Whether a user hint of the market was checked after `since` (unix seconds).
async fn hint_since(db: &Db, market_db_id: i64, since: i64) -> Result<bool, tokio_postgres::Error> {
    let row = db
        .client()
        .query_one(
            "SELECT EXISTS (SELECT 1 FROM evidence WHERE market_id = $1 AND origin = 'user_hint' AND review_status = 'checked' AND fetched_at > to_timestamp($2::float8))",
            &[&market_db_id, &(since as f64)],
        )
        .await?;
    Ok(row.get(0))
}

async fn watch_one(
    db: &Db,
    gw: &RpcGateway,
    registry: &FeedRegistry,
    key: &SigningKey,
    params: &AgentParams,
    om: &OptimisticMarket,
    now: i64,
) -> anyhow::Result<()> {
    let Some(binding) = om.binding.as_ref() else {
        return Ok(());
    };
    let Some(adapter) = registry.get(&binding.source_id) else {
        return Ok(());
    };
    let m = gw.get_market(om.market_id).await?;
    // Early only before resolve_at; afterwards the regular proposal follows the hold.
    if m.is_final() || m.proposal_live || m.hold_kind == HOLD_ADMIN || now >= m.resolve_at {
        return Ok(());
    }
    let reading = match adapter.fetch(&binding.query).await {
        Ok(r) => r,
        Err(_) => return Ok(()), // not published yet, or the source is down: the next read decides
    };
    let first_observed = om
        .params
        .get("first_observed")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let Some(outcome) = early_outcome(&om.kind, first_observed, binding, reading.value) else {
        return Ok(());
    };
    halt(gw, om.market_id, &m).await?;
    let m = gw.get_market(om.market_id).await?;
    let snapshot = json!({ "source": binding.source_id, "query": binding.query, "value": reading.value, "observed_at": reading.observed_at, "early": true });
    let row = store_reading(
        db,
        om.db_id,
        &binding.source_id,
        &snapshot,
        reading.observed_at,
    )
    .await?;
    propose(
        db,
        gw,
        key,
        params,
        om,
        &m,
        outcome,
        reading.value,
        &[row],
        snapshot,
        true,
    )
    .await?;
    tracing::info!(market_id = om.market_id, kind = %om.kind, value = reading.value, outcome, "settled early: halted and proposed");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use shared::resolution::Comparator;
    use shared::validation::WinCondition;

    #[test]
    fn a_poll_settles_at_publication_whatever_it_shows() {
        let afd_30 = Binding::threshold("dawum", "q", Comparator::Ge, 300, 0);
        assert_eq!(
            early_outcome("poll_threshold", false, &afd_30, 295),
            Some(1)
        );
        assert_eq!(
            early_outcome("poll_threshold", false, &afd_30, 301),
            Some(0)
        );
    }

    #[test]
    fn counts_and_first_observed_marks_settle_only_once_reached() {
        let three_orders = Binding::threshold("executive_orders", "q", Comparator::Ge, 3, 0);
        assert_eq!(
            early_outcome("executive_orders", false, &three_orders, 2),
            None
        );
        assert_eq!(
            early_outcome("executive_orders", false, &three_orders, 3),
            Some(0)
        );
        let cat5 = Binding::threshold("hazards", "storm:polo", Comparator::Ge, 5, 0);
        assert_eq!(early_outcome("hazard", false, &cat5, 4), None);
        assert_eq!(early_outcome("hazard", false, &cat5, 5), Some(0));
        let ranges = Binding {
            source_id: "attention".into(),
            query: "github:x/y".into(),
            rule: crate::oracle::Rule::Buckets(vec![
                WinCondition::Range {
                    lo: None,
                    hi: Some(100),
                },
                WinCondition::Range {
                    lo: Some(100),
                    hi: None,
                },
            ]),
            tolerance: 0,
        };
        assert_eq!(early_outcome("attention", true, &ranges, 99), None);
        assert_eq!(early_outcome("attention", true, &ranges, 130), Some(1));
        // A day's views are complete only the next day: never early.
        assert_eq!(early_outcome("attention", false, &ranges, 130), None);
    }

    #[test]
    fn only_the_watched_kinds_have_a_cadence() {
        for k in [
            "executive_orders",
            "poll_threshold",
            "vote_result",
            "hazard",
            "attention",
        ] {
            assert!(cadence_secs(k).is_some(), "{k}");
        }
        for k in [
            "truth_posts",
            "mention_count",
            "sports_result",
            "econ_release",
            "free_form",
            "price",
        ] {
            assert!(cadence_secs(k).is_none(), "{k}");
        }
    }
}
