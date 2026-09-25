//! `truth_posts` markets (spec 0017 AC-8, the tracer kind). While such a market awaits
//! its proposal, the mirror feed is polled every `TRUTH_POLL_SECS` (600), every 60
//! seconds once a count is within 2 of an outcome boundary, and every post inside a
//! market's window is stored as evidence of that market, so a post deleted later
//! still counts. The count is the stored evidence, each post id once. When the count
//! can no longer flip before the window ends, the market is halted first and the
//! early proposal follows (AC-13, AC-15).
use std::sync::Arc;
use std::time::Duration;

use ed25519_dalek::SigningKey;
use market::constants::HOLD_ADMIN;
use serde_json::json;

use super::evidence::{count_posts, store_post, use_posts};
use super::rules::{distance_to_boundary, settled_early};
use super::store::{optimistic_markets, OptimisticMarket};
use super::{halt, now_ts, propose, AgentParams, Finding};
use crate::chain::gateway::{RpcGateway, SolanaGateway};
use crate::db::Db;
use crate::sources::truth_social::{Post, TruthSocialAdapter};

/// The poll interval near a threshold (AC-8).
pub const NEAR_POLL_SECS: u64 = 60;
/// "Near": this many posts or fewer from the next outcome boundary.
pub const NEAR_DISTANCE: i64 = 2;

pub async fn run(
    db: Arc<Db>,
    gateway: Arc<RpcGateway>,
    oracle_key: SigningKey,
    params: Arc<AgentParams>,
    poll_secs: u64,
) {
    let adapter = TruthSocialAdapter::new();
    tracing::info!(poll_secs, "truth_posts poller started");
    loop {
        let next = match pass(&db, &gateway, &adapter, &oracle_key, &params).await {
            Ok(near) if near => NEAR_POLL_SECS,
            Ok(_) => poll_secs,
            Err(e) => {
                tracing::warn!(error = %e, "truth_posts poll failed");
                NEAR_POLL_SECS.max(poll_secs / 5)
            }
        };
        tokio::time::sleep(Duration::from_secs(next)).await;
    }
}

/// One poll over every waiting `truth_posts` market; true when a count is near a boundary.
async fn pass(
    db: &Db,
    gateway: &RpcGateway,
    adapter: &TruthSocialAdapter,
    key: &SigningKey,
    params: &AgentParams,
) -> anyhow::Result<bool> {
    let markets = optimistic_markets(db, Some("truth_posts")).await?;
    if markets.is_empty() {
        return Ok(false);
    }
    let posts = adapter.posts().await?;
    let mut near = false;
    for om in &markets {
        match poll_market(db, gateway, key, params, om, &posts).await {
            Ok(n) => near |= n,
            Err(e) => {
                tracing::warn!(market_id = om.market_id, error = %e, "truth_posts: market poll failed")
            }
        }
    }
    Ok(near)
}

/// Store the market's posts, count them, and halt plus propose early once settled.
async fn poll_market(
    db: &Db,
    gateway: &RpcGateway,
    key: &SigningKey,
    params: &AgentParams,
    om: &OptimisticMarket,
    posts: &[Post],
) -> anyhow::Result<bool> {
    let (Some((start, end)), Some(binding)) = (om.window(), om.binding.as_ref()) else {
        anyhow::bail!("a truth_posts market needs a window and a threshold binding");
    };
    let mut fresh = 0;
    for p in posts
        .iter()
        .filter(|p| p.published_at >= start && p.published_at < end)
    {
        if store_post(db, om.db_id, p).await? {
            fresh += 1;
        }
    }
    let count = count_posts(db, om.db_id, start, end).await?;
    if fresh > 0 {
        tracing::info!(
            market_id = om.market_id,
            fresh,
            count,
            "truth_posts: new posts stored"
        );
    }
    let now = now_ts();
    let near =
        now < end && distance_to_boundary(binding, count).is_some_and(|d| d <= NEAR_DISTANCE);
    let Some(outcome) = settled_early(binding, count) else {
        return Ok(near);
    };
    let m = gateway.get_market(om.market_id).await?;
    // Early only before resolve_at; afterwards the regular proposal follows the hold.
    if m.is_final() || m.proposal_live || m.hold_kind == HOLD_ADMIN || now >= m.resolve_at {
        return Ok(false);
    }
    halt(gateway, om.market_id, &m).await?;
    let m = gateway.get_market(om.market_id).await?;
    let used = use_posts(db, om.db_id, start, end).await?;
    let counts = json!({ "posts": count, "window_start": start, "window_end": end, "early": true });
    propose(
        db, gateway, key, params, om, &m, outcome, count, &used, counts, true,
    )
    .await?;
    Ok(false)
}

/// The regular proposal's finding: one last poll, then the stored count (AC-8).
pub async fn finding(db: &Db, om: &OptimisticMarket, _early: bool) -> anyhow::Result<Finding> {
    let (Some((start, end)), Some(binding)) = (om.window(), om.binding.as_ref()) else {
        return Ok(Finding::NotYet(
            "a truth_posts market needs a window and a threshold binding".into(),
        ));
    };
    let posts = match TruthSocialAdapter::new().posts().await {
        Ok(p) => p,
        Err(e) => {
            return Ok(Finding::NotYet(format!(
                "the Truth Social mirror cannot answer: {e}"
            )))
        }
    };
    for p in posts
        .iter()
        .filter(|p| p.published_at >= start && p.published_at < end)
    {
        store_post(db, om.db_id, p).await?;
    }
    let count = count_posts(db, om.db_id, start, end).await?;
    let used = use_posts(db, om.db_id, start, end).await?;
    if used.len() as i64 != count {
        return Ok(Finding::NotYet(format!(
            "{} rows for a count of {count}",
            used.len()
        )));
    }
    let Some(outcome) = binding.outcome_for(count) else {
        return Ok(Finding::NotYet(format!(
            "the count {count} falls in no outcome"
        )));
    };
    Ok(Finding::Ready {
        outcome,
        value: count,
        used,
        counts: json!({ "posts": count, "window_start": start, "window_end": end }),
    })
}
