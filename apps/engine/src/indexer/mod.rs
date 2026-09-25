//! The chain indexer (spec 0016 data flow child, "chain mirror"): three loops that
//! keep the mirror tables current so the web reads rows only.
//! - `logs`: a program logs subscription at finalized commitment; every event in
//!   a transaction becomes rows (keyed by tx_sig, so the web submit path racing
//!   on the same transaction is harmless). A subscription can go silent while its
//!   socket stays open (46 minutes on 2026-09-25): it is renewed every 10 minutes,
//!   and every (re)subscribe queues the program's transactions since the last seen
//!   slot for the backlog, so a missed notification is mirrored anyway.
//! - `sweep`: every 5 minutes a reconciliation over every Market, Position and
//!   Session account (slot stamped snapshots, later slot wins), including each
//!   session key's lamports, with a cursor in sync_cursors.
//! - `backlog`: every 60 seconds the transactions the submit path could not
//!   mirror, fetched with getTransaction and written the same way.
pub mod rows;
pub mod store;

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

use crate::chain::accounts::{
    account_discriminator, decode_market, decode_position, decode_session,
};
use crate::chain::events::decode_events;
use crate::chain::gateway::{RpcGateway, SolanaGateway};
use crate::chain::program::{close_market_ix, program_id};
use crate::db::Db;
use crate::realtime::bus::Bus;

use rows::market_row;
use store::IndexError;

/// One reconciliation pass over the program accounts. Returns the read slot.
pub async fn sweep_once(db: &Db, gw: &RpcGateway) -> Result<u64, IndexError> {
    let rpc = |e: crate::chain::gateway::GatewayError| IndexError::Rpc(e.to_string());

    // Markets and their outcomes.
    let (slot, markets) = gw
        .program_accounts(account_discriminator("Market"))
        .await
        .map_err(rpc)?;
    let mut n_markets = 0usize;
    let mut closable = Vec::new();
    for acc in &markets {
        match decode_market(&acc.data) {
            Ok(m) => {
                store::upsert_market(db, &market_row(&acc.pubkey, &m), slot).await?;
                n_markets += 1;
                if closable_now(&m) {
                    closable.push(m);
                }
            }
            Err(e) => {
                tracing::debug!(account = %acc.pubkey, error = %e, "sweep: skip undecodable market")
            }
        }
    }
    let ids = store::market_db_ids(db).await?;

    // Positions (snapshots of the account, never sums of trades).
    let (pslot, positions) = gw
        .program_accounts(account_discriminator("Position"))
        .await
        .map_err(rpc)?;
    let mut n_positions = 0usize;
    for acc in &positions {
        let Ok(p) = decode_position(&acc.data) else {
            continue;
        };
        let Some(id) = ids.get(&p.market.to_string()) else {
            continue;
        };
        let wallet = p.owner.to_string();
        for i in 0..8usize {
            if p.shares[i] > 0 || p.cost_basis[i] > 0 {
                store::upsert_position(
                    db,
                    *id,
                    &wallet,
                    i as i16,
                    p.shares[i],
                    p.cost_basis[i],
                    pslot,
                )
                .await?;
                n_positions += 1;
            }
        }
    }

    // Sessions, with each session key's SOL (the key pays its own trade fees).
    let (sslot, sessions) = gw
        .program_accounts(account_discriminator("Session"))
        .await
        .map_err(rpc)?;
    let decoded: Vec<_> = sessions
        .iter()
        .filter_map(|a| decode_session(&a.data).ok())
        .collect();
    let keys: Vec<_> = decoded.iter().map(|s| s.session_key).collect();
    let lamports = gw.lamports_of(&keys).await.map_err(rpc)?;
    let mut live = Vec::with_capacity(decoded.len());
    for (i, s) in decoded.iter().enumerate() {
        let key = s.session_key.to_string();
        let sol = lamports.get(i).copied().flatten().map(|l| l as i64);
        store::upsert_session(
            db,
            &key,
            &s.owner.to_string(),
            s.expires_ts,
            s.max_spend_usd,
            s.spent_usd,
            sol,
            None,
            sslot,
        )
        .await?;
        live.push(key);
    }
    let revoked = store::revoke_missing_sessions(db, &live).await?;

    // The close crank (spec 0018 "Claims"): a final pool whose every position is
    // claimed closes; its rounding dust goes to the reserve and its rent to the keeper.
    for m in &closable {
        let keeper = gw.keeper_pubkey();
        match gw
            .submit(vec![close_market_ix(
                &keeper,
                m.market_id,
                &keeper,
                m.proposal_round > 0,
            )])
            .await
        {
            Ok(sig) => tracing::info!(market_id = m.market_id, sig, "closed a claimed out market"),
            Err(e) => tracing::warn!(market_id = m.market_id, error = %e, "close crank failed"),
        }
    }

    store::set_cursor(db, "indexer_sweep", slot).await?;
    tracing::info!(
        slot,
        markets = n_markets,
        positions = n_positions,
        sessions = live.len(),
        revoked,
        "indexer sweep"
    );
    Ok(slot)
}

/// A final pool with no position left to claim and no live proposal (close_market's checks).
pub fn closable_now(m: &crate::chain::accounts::MarketState) -> bool {
    m.is_final() && m.open_positions == 0 && !m.proposal_live
}

/// The sweep loop: once at start, then every `every`.
pub async fn run_sweep(db: Arc<Db>, gw: Arc<RpcGateway>, every: Duration) {
    loop {
        if let Err(e) = sweep_once(&db, &gw).await {
            tracing::warn!(error = %e, "indexer sweep failed");
        }
        tokio::time::sleep(every).await;
    }
}

/// Drain mirror_backlog: fetch each transaction and write its rows; a failed
/// transaction has nothing to mirror and is dropped.
pub async fn drain_backlog_once(db: &Db, gw: &RpcGateway, bus: &Bus) -> Result<usize, IndexError> {
    let rows = store::backlog_rows(db, 50).await?;
    let mut done = 0usize;
    for (sig, _attempts) in rows {
        match gw.transaction_logs(&sig).await {
            Ok(Some(tx)) => {
                if tx.failed {
                    store::backlog_done(db, &sig).await?;
                    continue;
                }
                let events = decode_events(&tx.logs);
                match store::apply_events(db, gw, &sig, tx.slot, tx.block_time, &events, Some(bus))
                    .await
                {
                    Ok(()) => {
                        store::backlog_done(db, &sig).await?;
                        done += 1;
                        tracing::info!(sig, events = events.len(), "backlog: mirrored");
                    }
                    Err(e) => store::backlog_failed(db, &sig, &e.to_string()).await?,
                }
            }
            Ok(None) => store::backlog_failed(db, &sig, "transaction not found yet").await?,
            Err(e) => store::backlog_failed(db, &sig, &e.to_string()).await?,
        }
    }
    Ok(done)
}

pub async fn run_backlog(db: Arc<Db>, gw: Arc<RpcGateway>, every: Duration, bus: Bus) {
    loop {
        if let Err(e) = drain_backlog_once(&db, &gw, &bus).await {
            tracing::warn!(error = %e, "backlog drain failed");
        }
        tokio::time::sleep(every).await;
    }
}

/// The `logsNotification` payload the subscription delivers, or None for anything else.
pub fn parse_logs_notification(text: &str) -> Option<(String, u64, bool, Vec<String>)> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    if v.get("method")?.as_str()? != "logsNotification" {
        return None;
    }
    let result = v.get("params")?.get("result")?;
    let slot = result.get("context")?.get("slot")?.as_u64()?;
    let value = result.get("value")?;
    let sig = value.get("signature")?.as_str()?.to_string();
    let failed = value.get("err").map(|e| !e.is_null()).unwrap_or(false);
    let logs = value
        .get("logs")?
        .as_array()?
        .iter()
        .filter_map(|l| l.as_str().map(String::from))
        .collect();
    Some((sig, slot, failed, logs))
}

/// Program logs subscription at finalized commitment; reconnects with backoff.
/// How long one logs subscription lives before it is renewed.
const LOGS_RENEW: Duration = Duration::from_secs(600);
/// At most this many signature pages (1,000 each) per gap fill.
const GAP_PAGES: usize = 3;

/// The signatures to queue from newest first pages: those after `since_slot`, not failed.
pub fn gap_signatures(pages: &[Vec<(String, u64, bool)>], since_slot: u64) -> (Vec<String>, bool) {
    let mut out = Vec::new();
    for page in pages {
        for (sig, slot, failed) in page {
            if *slot <= since_slot {
                return (out, true);
            }
            if !failed {
                out.push(sig.clone());
            }
        }
    }
    (out, false)
}

/// Queue every program transaction after `since_slot` for the backlog drain.
async fn gap_fill(db: &Db, gw: &RpcGateway, since_slot: u64) -> Result<usize, IndexError> {
    let mut pages: Vec<Vec<(String, u64, bool)>> = Vec::new();
    let mut before: Option<String> = None;
    for _ in 0..GAP_PAGES {
        let page = gw
            .signatures_for_address(&program_id(), before.as_deref(), 1_000)
            .await
            .map_err(|e| IndexError::Rpc(e.to_string()))?;
        let reached =
            page.last().is_none_or(|(_, slot, _)| *slot <= since_slot) || page.len() < 1_000;
        before = page.last().map(|(s, _, _)| s.clone());
        pages.push(page);
        if reached {
            break;
        }
    }
    let (sigs, _) = gap_signatures(&pages, since_slot);
    store::backlog_queue(db, &sigs, "gap").await?;
    Ok(sigs.len())
}

pub async fn run_logs(ws_url: String, db: Arc<Db>, gw: Arc<RpcGateway>, bus: Bus) {
    let subscribe = serde_json::json!({
        "jsonrpc": "2.0", "id": 1, "method": "logsSubscribe",
        "params": [ { "mentions": [ program_id().to_string() ] }, { "commitment": "finalized" } ]
    })
    .to_string();
    let mut backoff = 1u64;
    let mut last_slot = store::get_cursor(&db, "logs").await.ok().flatten();
    loop {
        match connect_async(&ws_url).await {
            Ok((mut stream, _)) => {
                backoff = 1;
                if stream.send(Message::Text(subscribe.clone())).await.is_err() {
                    tracing::warn!("indexer logs: subscribe send failed; reconnecting");
                } else {
                    tracing::info!("indexer logs: subscribed (finalized)");
                    if let Some(since) = last_slot {
                        match gap_fill(&db, &gw, since).await {
                            Ok(n) if n > 0 => tracing::info!(
                                queued = n,
                                since,
                                "indexer logs: queued the transactions since the last seen slot"
                            ),
                            Ok(_) => {}
                            Err(e) => tracing::warn!(error = %e, "indexer logs: gap fill failed"),
                        }
                    }
                    let renew_at = tokio::time::Instant::now() + LOGS_RENEW;
                    while let Ok(Some(msg)) = tokio::time::timeout_at(renew_at, stream.next()).await
                    {
                        match msg {
                            Ok(Message::Text(text)) => {
                                if let Some((sig, slot, failed, logs)) =
                                    parse_logs_notification(&text)
                                {
                                    if last_slot.is_none_or(|s| slot > s) {
                                        last_slot = Some(slot);
                                        let _ = store::set_cursor(&db, "logs", slot).await;
                                    }
                                    if failed {
                                        continue;
                                    }
                                    let events = decode_events(&logs);
                                    if events.is_empty() {
                                        continue;
                                    }
                                    match store::apply_events(
                                        &db,
                                        &gw,
                                        &sig,
                                        slot,
                                        None,
                                        &events,
                                        Some(&bus),
                                    )
                                    .await
                                    {
                                        Ok(()) => tracing::info!(
                                            sig,
                                            slot,
                                            events = events.len(),
                                            "indexer: mirrored"
                                        ),
                                        Err(e) => {
                                            tracing::warn!(sig, error = %e, "indexer: mirror failed")
                                        }
                                    }
                                }
                            }
                            Ok(Message::Ping(_)) | Ok(Message::Pong(_)) => {}
                            Ok(Message::Close(_)) | Err(_) => break,
                            _ => {}
                        }
                    }
                }
                let _ = stream.close(None).await;
                tracing::info!("indexer logs: subscription renewed");
            }
            Err(e) => tracing::warn!(error = %e, "indexer logs: connect failed"),
        }
        tokio::time::sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(30);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_claimed_out_final_market_without_a_live_proposal_closes() {
        use crate::chain::accounts::market_fixture;
        let mut m = market_fixture(1, 3, 100);
        assert!(closable_now(&m));
        m.open_positions = 1;
        assert!(!closable_now(&m), "a position is still unclaimed");
        m.open_positions = 0;
        m.proposal_live = true;
        assert!(!closable_now(&m));
        let open = market_fixture(2, 0, 100);
        assert!(!closable_now(&open), "a live market never closes");
    }

    #[test]
    fn a_gap_fill_queues_the_good_transactions_after_the_last_seen_slot() {
        let page = |v: &[(&str, u64, bool)]| {
            v.iter()
                .map(|(s, slot, f)| (s.to_string(), *slot, *f))
                .collect::<Vec<_>>()
        };
        let pages = vec![
            page(&[("c", 120, false), ("b", 110, true), ("a", 105, false)]),
            page(&[("z", 100, false), ("y", 90, false)]),
        ];
        let (sigs, reached) = gap_signatures(&pages, 100);
        assert_eq!(sigs, vec!["c", "a"]); // b failed; z sits at the last seen slot
        assert!(reached);
        let (all, reached) = gap_signatures(&pages, 50);
        assert_eq!((all.len(), reached), (4, false));
    }

    #[test]
    fn parses_a_logs_notification_and_ignores_other_frames() {
        let text = r#"{"jsonrpc":"2.0","method":"logsNotification","params":{"result":{"context":{"slot":502425341},"value":{"signature":"5xyz","err":null,"logs":["Program log: Instruction: Buy","Program data: AAAA"]}},"subscription":7}}"#;
        let (sig, slot, failed, logs) = parse_logs_notification(text).unwrap();
        assert_eq!(sig, "5xyz");
        assert_eq!(slot, 502_425_341);
        assert!(!failed);
        assert_eq!(logs.len(), 2);

        let errored = r#"{"jsonrpc":"2.0","method":"logsNotification","params":{"result":{"context":{"slot":1},"value":{"signature":"s","err":{"InstructionError":[0,"Custom"]},"logs":[]}},"subscription":7}}"#;
        assert!(parse_logs_notification(errored).unwrap().2);

        assert!(parse_logs_notification(r#"{"jsonrpc":"2.0","result":7,"id":1}"#).is_none());
        assert!(parse_logs_notification("not json").is_none());
    }
}
