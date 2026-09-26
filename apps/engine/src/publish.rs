//! The publish path (spec 0008 AC-7, spec 0009 build step 5, spec 0018): a valid
//! draft (a community draft is approved; an AI draft goes straight from pending,
//! spec 0008) becomes a parimutuel pool on chain plus its mirror rows. One path for
//! AI and community drafts. The keeper signs and pays `open_market`, the seed comes
//! from the program's reserve; the creator pays nothing. The market id is derived
//! from the draft id, so a retry after a crash finds the market it already opened
//! instead of opening a second one.
//!
//! The reserve gate (spec 0018 AC-10): a draft is held, without spending an attempt,
//! while the seed reserve cannot fund its seed plus the bonds of the optimistic
//! markets that still await a proposal.
//!
//! Before anything is opened, the draft's binding is probed once through its feed
//! adapter: a market whose data source cannot answer is never opened (spec 0009
//! AC-2), after `MAX_ATTEMPTS` failed probes the draft is rejected with the reason.
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anchor_lang::prelude::Pubkey;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::chain::accounts::MarketState;
use crate::chain::gateway::{GatewayError, RpcGateway, SolanaGateway};
use crate::chain::program::{market_pda, open_market_ix, seed_reserve_pda, OpenMarketParams};
use crate::db::{build_binding, Db};
use crate::feeds::{FeedError, FeedRegistry};
use crate::indexer::{rows::market_row, store::upsert_market};

/// Market ids of published drafts: far above the millisecond timestamps the dev
/// scripts used, so the two never collide.
pub const MARKET_ID_BASE: u64 = 1 << 52;
const MAX_ATTEMPTS: i32 = 5;
/// A market must have at least this long left to trade when it is opened.
const MIN_TRADING_SECS: i64 = 600;
/// The wait after a failed attempt, times the attempt number (5 attempts span ~7 min).
const RETRY_BACKOFF: Duration = Duration::from_secs(45);
/// MarketError::ReserveLow: the seed reserve cannot fund another seed right now.
fn reserve_low_code() -> u32 {
    market::errors::MarketError::ReserveLow.into()
}

/// What the reserve must hold before another market opens (the pool crate's rule,
/// shared with the web's admin warning).
pub use pool::reserve_needed;

/// Anchored windows are published late (USGS reviews within about 20 minutes, FIRMS
/// near real time lands about 3 hours after the pass): the keeper waits this long
/// after resolve_at, so the count it reads is complete (markets.hold_until).
fn settle_delay(source: &str) -> i64 {
    match source {
        "usgs" => 1_800,
        "firms" => 10_800,
        _ => 0,
    }
}

/// The program error code in a failed send's simulation result, if any.
fn program_error(e: &GatewayError) -> Option<u32> {
    let text = e.to_string();
    let at = text.find("\"Custom\":")? + "\"Custom\":".len();
    text[at..]
        .chars()
        .take_while(char::is_ascii_digit)
        .collect::<String>()
        .parse()
        .ok()
}

pub fn market_id_for(draft_id: i64) -> u64 {
    MARKET_ID_BASE + draft_id as u64
}

/// Trading closes before the resolve time by a twenty fourth of the horizon,
/// between five minutes and one hour (a one day market closes an hour early).
pub fn trading_close_for(resolve_at: i64, now: i64) -> i64 {
    let horizon = (resolve_at - now).max(0);
    resolve_at - (horizon / 24).clamp(300, 3_600)
}

/// The binding hash stored on chain: sha256 over the canonical binding JSON
/// (serde_json keeps object keys sorted, so equal bindings hash equally).
pub fn binding_hash(binding: &Value) -> [u8; 32] {
    Sha256::digest(binding.to_string().as_bytes()).into()
}

fn coord_e6(v: Option<f64>) -> i32 {
    // i32::MIN is the program's "unset" sentinel.
    v.filter(|x| x.is_finite())
        .map(|x| (x * 1_000_000.0).round() as i32)
        .unwrap_or(i32::MIN)
}

struct Draft {
    id: i64,
    question: String,
    category: Option<String>,
    binding: Value,
    outcomes: Vec<String>,
    resolve_at: i64,
    filled: Value,
    location: Value,
    creator_user_id: Option<String>,
    creator_wallet: Option<String>,
    attempts: i32,
    /// Spec 0017: an optimistic draft resolves through proposals.
    optimistic: bool,
    kind: Option<String>,
    cancel_rule: Option<String>,
}

async fn due_drafts(db: &Db, waiting: &[i64]) -> Result<Vec<Draft>, tokio_postgres::Error> {
    let rows = db
        .client()
        .query(
            "SELECT d.id, d.question, d.category, coalesce(d.resolved_binding, d.proposed_binding), coalesce(d.proposed_outcomes, '[\"Yes\",\"No\"]'::jsonb), \
                    extract(epoch from d.proposed_resolve_at)::bigint, coalesce(d.filled_params, '{}'::jsonb), coalesce(d.proposed_location, '{}'::jsonb), \
                    d.creator_user_id, u.wallet_pubkey, d.publish_attempts, coalesce(d.resolution_mode = 'optimistic', false), \
                    d.kind::text, d.cancel_rule::text \
             FROM market_drafts d LEFT JOIN users u ON u.id = d.creator_user_id \
             WHERE d.validation_status = 'valid' AND d.publish_attempts < $1 \
               AND (d.status = 'approved' OR (d.status = 'pending' AND d.published_by = 'system' AND d.topic_seed_id IS NULL)) \
               AND NOT (d.id = ANY($2)) \
             ORDER BY d.id LIMIT 5",
            &[&MAX_ATTEMPTS, &waiting],
        )
        .await?;
    Ok(rows
        .into_iter()
        .map(|r| Draft {
            id: r.get(0),
            question: r.get(1),
            category: r.get(2),
            binding: r.get::<_, Option<Value>>(3).unwrap_or(Value::Null),
            outcomes: r
                .get::<_, Value>(4)
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default(),
            resolve_at: r.get::<_, Option<i64>>(5).unwrap_or(0),
            filled: r.get(6),
            location: r.get(7),
            creator_user_id: r.get(8),
            creator_wallet: r.get(9),
            attempts: r.get(10),
            optimistic: r.get(11),
            kind: r.get(12),
            cancel_rule: r.get(13),
        })
        .collect())
}

/// Count a failed attempt; the draft is rejected on the last one. Returns true: the
/// caller waits before the next attempt.
async fn fail(db: &Db, d: &Draft, why: &str) -> bool {
    let why = &crate::redact::redact(why);
    let rejected = d.attempts + 1 >= MAX_ATTEMPTS;
    let status = if rejected { "rejected" } else { "approved" };
    tracing::warn!(draft = d.id, rejected, error = why, "publish failed");
    if let Err(e) = db
        .client()
        .execute(
            "UPDATE market_drafts SET publish_attempts = publish_attempts + 1, publish_error = $2, status = $3::text::draft_status WHERE id = $1",
            &[&d.id, &why, &status],
        )
        .await
    {
        tracing::error!(draft = d.id, error = %e, "publish: cannot record the failed attempt");
    }
    true
}

/// Keep the draft due without spending an attempt; the creator sees why it waits.
async fn held(db: &Db, d: &Draft, why: &str) -> bool {
    let why = &crate::redact::redact(why);
    tracing::info!(draft = d.id, why, "draft held");
    if let Err(e) = db
        .client()
        .execute(
            "UPDATE market_drafts SET publish_error = $2 WHERE id = $1",
            &[&d.id, &why],
        )
        .await
    {
        tracing::error!(draft = d.id, error = %e, "publish: cannot record the hold");
    }
    true
}

async fn reject(db: &Db, d: &Draft, why: &str) -> bool {
    let why = &crate::redact::redact(why);
    tracing::warn!(draft = d.id, error = why, "draft rejected");
    if let Err(e) = db
        .client()
        .execute(
            "UPDATE market_drafts SET status = 'rejected', publish_error = $2 WHERE id = $1",
            &[&d.id, &why],
        )
        .await
    {
        tracing::error!(draft = d.id, error = %e, "publish: cannot record the rejection");
    }
    false
}

/// Wait until the market account is readable (the gateway sends without confirming).
async fn await_market(
    gateway: &RpcGateway,
    market_id: u64,
) -> Result<crate::chain::accounts::MarketState, GatewayError> {
    let mut last = GatewayError::NotFound(format!("market {market_id}"));
    for _ in 0..45 {
        match gateway.get_market(market_id).await {
            Ok(m) => return Ok(m),
            Err(e) => last = e,
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    Err(last)
}

/// Why an attempt did not open the market.
enum Setback {
    /// Can never be published (a bad binding, too little time left): rejected now.
    Reject(String),
    /// May work on a later attempt: counted, rejected after MAX_ATTEMPTS.
    Fail(String),
    /// The seed reserve cannot fund it right now: waits without spending an attempt (spec 0018 AC-10).
    Held(String),
}

/// One publish attempt. Returns true when it did not publish and the draft stays due.
async fn publish_one(
    db: &Db,
    gateway: &RpcGateway,
    registry: &FeedRegistry,
    d: &Draft,
    now: i64,
) -> bool {
    let source = d
        .binding
        .get("feed_source")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let metric = d
        .binding
        .get("metric")
        .and_then(Value::as_str)
        .map(str::to_string);
    let params = d.binding.get("params").cloned().unwrap_or(Value::Null);
    let market_id = market_id_for(d.id);
    // An earlier attempt may have opened it already: then only the mirror rows are missing.
    let opened = match gateway.get_market(market_id).await {
        Ok(m) => Ok(m),
        Err(GatewayError::NotFound(_)) => {
            open(
                db,
                gateway,
                registry,
                d,
                &source,
                metric.clone(),
                &params,
                now,
            )
            .await
        }
        Err(e) => Err(Setback::Fail(format!(
            "cannot read the market account: {e}"
        ))),
    };
    let market = match opened {
        Ok(m) => m,
        Err(Setback::Reject(why)) => return reject(db, d, &why).await,
        Err(Setback::Fail(why)) => return fail(db, d, &why).await,
        Err(Setback::Held(why)) => return held(db, d, &why).await,
    };
    if let Err(e) = write_rows(
        db,
        d,
        &source,
        metric.as_deref(),
        &params,
        market_id,
        &market,
    )
    .await
    {
        return fail(db, d, &format!("mirror write failed: {e}")).await;
    }
    tracing::info!(draft = d.id, market_id, source = %source, question = %d.question, "market published");
    false
}

/// The reserve gate: Held while the reserve cannot fund this seed plus the pending bonds.
async fn reserve_gate(
    db: &Db,
    gateway: &RpcGateway,
    outcome_count: usize,
    optimistic: bool,
) -> Result<(), Setback> {
    let config = gateway
        .get_config()
        .await
        .map_err(|e| Setback::Fail(format!("cannot read the program config: {e}")))?;
    let balance = gateway
        .token_balance(&seed_reserve_pda())
        .await
        .map_err(|e| Setback::Fail(format!("cannot read the seed reserve: {e}")))?
        .unwrap_or(0);
    let seed = vec![config.seed_shares_per_outcome; outcome_count];
    let seed_cost =
        pool::ceil_c(&seed).map_err(|e| Setback::Reject(format!("seed too large: {e:?}")))?;
    let pots = pending_pots(db)
        .await
        .map_err(|e| Setback::Fail(format!("cannot read the pending bonds: {e}")))?;
    let needed = reserve_needed(
        seed_cost,
        &pots,
        config.proposal_bond,
        config.bond_pot_bps,
        optimistic,
    );
    if balance < needed {
        return Err(Setback::Held(format!(
            "the seed reserve holds {:.2} tUSDC and needs {:.2} (seed plus pending bonds)",
            balance as f64 / 1e6,
            needed as f64 / 1e6
        )));
    }
    Ok(())
}

/// The pots of the optimistic markets that still await a proposal (each needs a bond).
pub async fn pending_pots(db: &Db) -> Result<Vec<u64>, tokio_postgres::Error> {
    let rows = db
        .client()
        .query(
            "SELECT (m.pool_amount + m.bonus_amount)::text FROM markets m \
             WHERE m.resolution_mode = 'optimistic' AND m.status NOT IN ('resolved', 'voided') \
               AND NOT EXISTS (SELECT 1 FROM market_proposals p WHERE p.market_id = m.id AND p.status IN ('in_challenge', 'disputed'))",
            &[],
        )
        .await?;
    Ok(rows
        .iter()
        .filter_map(|r| r.get::<_, String>(0).parse().ok())
        .collect())
}

/// Check the draft, probe its source and open the market on chain.
#[allow(clippy::too_many_arguments)]
async fn open(
    db: &Db,
    gateway: &RpcGateway,
    registry: &FeedRegistry,
    d: &Draft,
    source: &str,
    metric: Option<String>,
    params: &Value,
    now: i64,
) -> Result<MarketState, Setback> {
    // The keeper's own parser: a binding it could not resolve from is never opened. A
    // free form market has no data binding: the agent judges its evidence (spec 0017
    // AC-20), and the binding carries only its search query and window.
    let binding = if d.kind.as_deref() == Some("free_form") {
        if params
            .get("query")
            .and_then(Value::as_str)
            .is_none_or(|q| q.trim().is_empty())
        {
            return Err(Setback::Reject(
                "a free form market needs its search query".into(),
            ));
        }
        None
    } else {
        Some(
            build_binding(
                &d.id.to_string(),
                Some(source.to_string()),
                metric,
                Some(params.clone()),
            )
            .map_err(|e| Setback::Reject(format!("the data binding is unusable: {e}")))?,
        )
    };
    // 2..8 outcomes (spec 0018 AC-9), exactly as many as the binding decides between.
    let decides = binding
        .as_ref()
        .map_or(d.outcomes.len(), |b| b.outcome_count());
    if !(2..=8).contains(&d.outcomes.len()) || d.outcomes.len() != decides {
        return Err(Setback::Reject(format!(
            "{} outcomes, but the data binding decides between {decides}",
            d.outcomes.len(),
        )));
    }
    let trading_closes_at = d
        .filled
        .get("tradingClosesAt")
        .and_then(Value::as_i64)
        .unwrap_or_else(|| trading_close_for(d.resolve_at, now));
    // A by_date market closes at its window's end, which is its resolve time (spec 0017
    // AC-28); the program allows that, never a close after resolve.
    if trading_closes_at - now < MIN_TRADING_SECS || trading_closes_at > d.resolve_at {
        return Err(Setback::Reject(
            "the resolve time is too close to open a market".into(),
        ));
    }
    // `resolve_no` exists only on yes/no markets (spec 0017 AC-3).
    if d.cancel_rule.as_deref() == Some("resolve_no") && d.outcomes.len() != 2 {
        return Err(Setback::Reject(
            "a market with more than two outcomes voids on cancellation; resolve_no is yes/no only"
                .into(),
        ));
    }
    if own_resolver(d.kind.as_deref()) {
        // Resolved from transcripts or evidence after the event: nothing to probe now,
        // but the binding must carry what the agent needs.
        if d.kind.as_deref() == Some("mention_count")
            && crate::agent::mentions::params_of(params, d.resolve_at).is_none()
        {
            return Err(Setback::Reject(
                "a mention market needs its word, event and date".into(),
            ));
        }
    } else if let Some(binding) = &binding {
        // Probe: the source must answer this exact query now, or it will not at resolve time either.
        let adapter = registry
            .get(&binding.source_id)
            .ok_or_else(|| Setback::Reject(format!("no adapter for data source {source}")))?;
        match adapter.fetch(&binding.query).await {
            Ok(_) => {}
            // The source answered; the record comes with the event (spec 0017 kinds).
            Err(FeedError::NoData) if record_comes_later(d.kind.as_deref()) => {}
            Err(e) => {
                return Err(Setback::Fail(format!(
                    "data source {source} cannot answer: {e}"
                )))
            }
        }
    }

    let creator = d
        .creator_wallet
        .as_deref()
        .and_then(|w| Pubkey::from_str(w).ok())
        .map(|p| p.to_bytes())
        .unwrap_or([0u8; 32]);
    let coord = |key: &str| {
        d.filled
            .get(key)
            .or_else(|| d.location.get(key))
            .and_then(Value::as_f64)
    };
    reserve_gate(db, gateway, d.outcomes.len(), d.optimistic).await?;
    let params = OpenMarketParams {
        market_id: market_id_for(d.id),
        outcome_count: d.outcomes.len() as u8,
        seed_shares: 0, // the Config default (spec 0018 AC-3)
        resolve_at: d.resolve_at,
        trading_closes_at,
        binding_hash: binding_hash(&d.binding),
        latitude_e6: coord_e6(coord("latitude")),
        longitude_e6: coord_e6(coord("longitude")),
        creator: Pubkey::new_from_array(creator),
        resolution_mode: u8::from(d.optimistic),
    };
    let market_id = params.market_id;
    if let Err(e) = gateway
        .submit(vec![open_market_ix(&gateway.keeper_pubkey(), params)])
        .await
    {
        return Err(match program_error(&e) {
            Some(code) if code == reserve_low_code() => {
                Setback::Held("the seed reserve cannot fund another market right now".into())
            }
            _ => Setback::Fail(format!("open_market failed: {e}")),
        });
    }
    await_market(gateway, market_id)
        .await
        .map_err(|e| Setback::Fail(format!("open_market not confirmed: {e}")))
}

async fn write_rows(
    db: &Db,
    d: &Draft,
    source: &str,
    metric: Option<&str>,
    params: &Value,
    market_id: u64,
    market: &crate::chain::accounts::MarketState,
) -> Result<(), String> {
    let pda = market_pda(market_id);
    let id = upsert_market(db, &market_row(&pda, market), 1)
        .await
        .map_err(|e| e.to_string())?;
    let c = db.client();
    let country = d
        .filled
        .get("country")
        .or_else(|| d.location.get("country"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let instrument = d.filled.get("instrumentId").and_then(|v| {
        v.as_str()
            .map(str::to_string)
            .or_else(|| v.as_i64().map(|n| n.to_string()))
    });
    let is_ai = d.creator_user_id.is_none();
    let delay = settle_delay(source);
    let hold_until = (delay > 0).then(|| (market.resolve_at + delay) as f64);
    c.execute(
        "UPDATE markets SET question = $2, category = $3, is_ai = $4, creator_user_id = $5, country = coalesce($6, country), \
                instrument_id = coalesce($7::text::bigint, instrument_id), opened_at = to_timestamp($8::float8), \
                hold_until = to_timestamp($9::float8) WHERE id = $1",
        &[&id, &d.question, &d.category, &is_ai, &d.creator_user_id, &country, &instrument, &(market.opened_ts as f64), &hold_until],
    )
    .await
    .map_err(|e| e.to_string())?;
    // The market kind and rules (spec 0017 AC-1, AC-2): the draft's own, else the kind
    // its data source implies.
    c.execute(
        "UPDATE markets m SET kind = COALESCE(d.kind, $3::text::market_kind), rules_text = d.rules_text, \
                deadline_kind = d.deadline_kind, cancel_rule = d.cancel_rule, scheduled_event_id = d.scheduled_event_id \
         FROM market_drafts d WHERE m.id = $1 AND d.id = $2",
        &[&id, &d.id, &kind_of_source(source)],
    )
    .await
    .map_err(|e| e.to_string())?;
    // What happens in edge cases (spec 0019 AC-2): the agent's checked answer, else the
    // defaults of the market's kind.
    let (kind, cancel): (String, String) = {
        let row = c
            .query_one(
                "SELECT coalesce(kind::text, ''), coalesce(cancel_rule::text, 'void') FROM markets WHERE id = $1",
                &[&id],
            )
            .await
            .map_err(|e| e.to_string())?;
        (row.get(0), row.get(1))
    };
    c.execute(
        "UPDATE markets m SET edge_cases = coalesce(d.edge_cases, $3) FROM market_drafts d WHERE m.id = $1 AND d.id = $2",
        &[&id, &d.id, &crate::agent::edge_cases::defaults(&kind, &cancel)],
    )
    .await
    .map_err(|e| e.to_string())?;
    // The binding's feed must exist as a catalog row (FK) and is live: it just answered the probe.
    c.execute(
        "INSERT INTO feeds (source, name, adapter_status) VALUES ($1, $1, 'live') ON CONFLICT (source) DO UPDATE SET adapter_status = 'live'",
        &[&source],
    )
    .await
    .map_err(|e| e.to_string())?;
    let hash = hex_of(&binding_hash(&d.binding));
    c.execute(
        "INSERT INTO oracle_bindings (market_id, feed_source, metric, params, binding_hash) VALUES ($1, $2, $3, $4, $5) \
         ON CONFLICT (market_id) DO UPDATE SET feed_source = EXCLUDED.feed_source, metric = EXCLUDED.metric, params = EXCLUDED.params, binding_hash = EXCLUDED.binding_hash",
        &[&id, &source, &metric, params, &hash],
    )
    .await
    .map_err(|e| e.to_string())?;
    for (i, label) in d.outcomes.iter().enumerate() {
        let idx = i as i16;
        c.execute(
            "UPDATE market_outcomes SET label = $3 WHERE market_id = $1 AND outcome_index = $2",
            &[&id, &idx, label],
        )
        .await
        .map_err(|e| e.to_string())?;
    }
    c.execute(
        "UPDATE market_drafts SET status = 'published', intended_market_pubkey = $2, publish_error = NULL WHERE id = $1",
        &[&d.id, &pda.to_string()],
    )
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Kinds the agent resolves from transcripts or searched evidence, not a feed reading.
pub fn own_resolver(kind: Option<&str>) -> bool {
    matches!(kind, Some("mention_count") | Some("free_form"))
}

/// Kinds whose record appears only with the event (a poll, a final score, a release,
/// a vote, a finished day's views): the probe passes when the source answered the
/// query with no record yet. A storm must be active when its market opens.
pub fn record_comes_later(kind: Option<&str>) -> bool {
    matches!(
        kind,
        Some(
            "poll_threshold"
                | "sports_result"
                | "econ_release"
                | "vote_result"
                | "attention"
                | "energy_price"
                | "conflict_count"
        )
    )
}

/// The market kind a data source implies (spec 0017 AC-1's existing kinds).
pub fn kind_of_source(source: &str) -> Option<&'static str> {
    match source {
        "quotes" | "coingecko" | "binance" | "dia" => Some("price"),
        "usgs" => Some("quake"),
        "firms" => Some("fire"),
        "adsb" => Some("flights"),
        _ => None,
    }
}

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Give every market without edge cases its kind's defaults (spec 0019 AC-2): the
/// markets opened before the field existed. Idempotent; runs once at startup.
pub async fn backfill_edge_cases(db: &Db) -> Result<u64, tokio_postgres::Error> {
    let rows = db
        .client()
        .query(
            "SELECT id, coalesce(kind::text, ''), coalesce(cancel_rule::text, 'void') FROM markets WHERE edge_cases IS NULL",
            &[],
        )
        .await?;
    let mut n = 0;
    for r in rows {
        let (id, kind, cancel): (i64, String, String) = (r.get(0), r.get(1), r.get(2));
        n += db
            .client()
            .execute(
                "UPDATE markets SET edge_cases = $2 WHERE id = $1 AND edge_cases IS NULL",
                &[&id, &crate::agent::edge_cases::defaults(&kind, &cancel)],
            )
            .await?;
    }
    Ok(n)
}

/// Every `every`, publish the approved drafts (a handful at a time, oldest first).
pub async fn run(
    db: Arc<Db>,
    gateway: Arc<RpcGateway>,
    registry: Arc<FeedRegistry>,
    every: Duration,
) {
    // A failed attempt waits before the next one, longer each time, so a source that
    // is briefly rate limited (adsb.lol answers 429 for a minute or two) does not use
    // up every attempt within seconds.
    let mut retry_at: HashMap<i64, Instant> = HashMap::new();
    loop {
        let now = Instant::now();
        retry_at.retain(|_, t| *t > now);
        // Drafts waiting out their backoff are left out of the query, so they never
        // crowd newer drafts out of the batch.
        let waiting: Vec<i64> = retry_at.keys().copied().collect();
        match due_drafts(&db, &waiting).await {
            Ok(drafts) => {
                for d in &drafts {
                    if publish_one(&db, &gateway, &registry, d, crate::now_ts()).await {
                        retry_at.insert(
                            d.id,
                            Instant::now() + RETRY_BACKOFF * (d.attempts.max(0) as u32 + 1),
                        );
                    }
                }
            }
            Err(e) => tracing::warn!(error = %e, "publish: cannot read drafts"),
        }
        tokio::time::sleep(every).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_program_error_code_of_a_failed_send() {
        let low = GatewayError::Rpc(
            r#"{"code":-32002,"data":{"err":{"InstructionError":[0,{"Custom":6013}]}}}"#.into(),
        );
        assert_eq!(program_error(&low), Some(reserve_low_code()));
        assert_eq!(reserve_low_code(), 6013, "the IDL's ReserveLow code");
        assert_eq!(program_error(&GatewayError::Rpc("timeout".into())), None);
    }

    #[test]
    fn the_reserve_must_cover_the_seed_and_every_pending_bond() {
        let c0 = pool::ceil_c(&[10_000_000, 10_000_000]).unwrap();
        // No optimistic market waiting: the seed alone.
        assert_eq!(reserve_needed(c0, &[], 10_000_000, 100, false), c0);
        // Two waiting pots: 10 tUSDC each below 1,000 tUSDC, 1 % above it.
        assert_eq!(
            reserve_needed(c0, &[500_000_000, 5_000_000_000], 10_000_000, 100, false),
            c0 + 10_000_000 + 50_000_000
        );
        // A new optimistic market also needs its own bond.
        assert_eq!(
            reserve_needed(c0, &[], 10_000_000, 100, true),
            c0 + 10_000_000
        );
    }

    #[test]
    fn market_ids_are_deterministic_and_clear_of_timestamps() {
        assert_eq!(market_id_for(1), MARKET_ID_BASE + 1);
        assert!(
            market_id_for(1) > 1_790_000_000_000 * 1_000,
            "far above any millisecond timestamp id"
        );
    }

    #[test]
    fn trading_closes_a_twenty_fourth_of_the_horizon_before_resolve_within_bounds() {
        assert_eq!(trading_close_for(86_400, 0), 86_400 - 3_600);
        assert_eq!(trading_close_for(3_600, 0), 3_600 - 300);
        assert_eq!(trading_close_for(30 * 86_400, 0), 30 * 86_400 - 3_600);
    }

    #[test]
    fn equal_bindings_hash_equally_whatever_the_key_order() {
        let a: Value = serde_json::from_str(
            r#"{"feed_source":"quotes","params":{"query":"NVDA","comparator":"gt","threshold":1}}"#,
        )
        .unwrap();
        let b: Value = serde_json::from_str(
            r#"{"params":{"threshold":1,"comparator":"gt","query":"NVDA"},"feed_source":"quotes"}"#,
        )
        .unwrap();
        assert_eq!(binding_hash(&a), binding_hash(&b));
    }

    #[test]
    fn transcript_and_evidence_kinds_have_their_own_resolver() {
        assert!(own_resolver(Some("mention_count")) && own_resolver(Some("free_form")));
        assert!(!own_resolver(Some("truth_posts")) && !own_resolver(None));
    }

    #[test]
    fn a_record_still_to_come_passes_the_probe_only_for_the_event_kinds() {
        for k in [
            "poll_threshold",
            "sports_result",
            "econ_release",
            "vote_result",
            "attention",
        ] {
            assert!(record_comes_later(Some(k)), "{k}");
        }
        // A storm must be active, a count answers now, and the direct kinds answer at once.
        for k in [
            "hazard",
            "executive_orders",
            "truth_posts",
            "price",
            "quake",
            "fire",
            "flights",
        ] {
            assert!(!record_comes_later(Some(k)), "{k}");
        }
        assert!(!record_comes_later(None));
    }

    #[test]
    fn the_kind_follows_the_data_source() {
        assert_eq!(kind_of_source("quotes"), Some("price"));
        assert_eq!(kind_of_source("usgs"), Some("quake"));
        assert_eq!(kind_of_source("firms"), Some("fire"));
        assert_eq!(kind_of_source("adsb"), Some("flights"));
        assert_eq!(kind_of_source("gdelt"), None);
    }

    #[test]
    fn coordinates_scale_to_e6_with_the_unset_sentinel() {
        assert_eq!(coord_e6(Some(52.52)), 52_520_000);
        assert_eq!(coord_e6(None), i32::MIN);
    }
}
