//! Postgres data layer for the keeper (spec 0007): find markets that are due to
//! resolve, load each market's oracle binding, and mirror the resolution attempts,
//! resolutions and voids. Postgres mirrors chain state; Solana stays the source of
//! truth for money. The binding fields live in `oracle_bindings` (feed_source plus a
//! `params` jsonb carrying query/comparator/threshold/tolerance).
use std::sync::{Arc, RwLock};
use std::time::Duration;

use shared::resolution::Comparator;
use tokio_postgres::{Client, NoTls};

use crate::oracle::{Binding, Rule};
use shared::validation::{validate_partition, WinCondition};

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("postgres: {0}")]
    Pg(#[from] tokio_postgres::Error),
    #[error("binding for market {0} is incomplete: {1}")]
    BadBinding(String, String),
    #[error("postgres: no connection within {0} s")]
    ConnectTimeout(u64),
}

/// A validated AI draft to write (spec 0008 AC-13: the model call is stored with it).
pub struct NewDraft<'a> {
    pub question: &'a str,
    pub category: &'a str,
    pub binding: &'a serde_json::Value,
    pub resolve_at: i64,
    pub model: &'a str,
    pub model_version: Option<&'a str>,
    pub prompt: &'a str,
    pub response: &'a str,
    pub sampling: &'a serde_json::Value,
    pub dedup_hash: &'a str,
    pub seed: &'a serde_json::Value,
    pub run_id: i64,
    pub filled: &'a serde_json::Value,
    /// The model's prior and the prompt version (spec 0019 AC-14).
    pub prior_bps: Option<i32>,
    pub prompt_version: &'a str,
}

/// An instrument the factory may draft a price market for.
pub struct PriceSeed {
    pub instrument_id: i64,
    /// What the `quotes` source looks the instrument up by.
    pub symbol: String,
    /// How the question names it ("Bitcoin", "NVIDIA").
    pub name: String,
}

/// A market that is due to resolve, with its binding and how many attempts have run.
pub struct DueMarket {
    pub db_id: i64,
    pub market_id: u64,
    pub attempt_no: u32,
    /// None: the market has no (or a malformed) oracle binding, so nothing can ever
    /// resolve it; the keeper voids it as non-resolvable (spec 0007, no stuck market).
    pub binding: Option<Binding>,
}

/// One Postgres connection that heals itself: the driver task reconnects with a
/// backoff whenever the socket closes (Railway drops idle connections; a closed
/// connection once left every job failing with "connection closed" until a
/// restart), swapping the new client in for every caller of `client()`.
pub struct Db {
    client: Arc<RwLock<Arc<Client>>>,
}

async fn connect_once(
    url: &str,
) -> Result<
    (
        Client,
        tokio_postgres::Connection<tokio_postgres::Socket, tokio_postgres::tls::NoTlsStream>,
    ),
    DbError,
> {
    // A connect to Railway can hang without an answer (2026-09-25 03:26: the engine
    // waited 20 minutes); a bounded connect lets the supervisor retry with its backoff.
    let mut config: tokio_postgres::Config = url.parse()?;
    config
        .connect_timeout(Duration::from_secs(10))
        .keepalives(true)
        .keepalives_idle(Duration::from_secs(30))
        .keepalives_interval(Duration::from_secs(10))
        .keepalives_retries(3);
    match tokio::time::timeout(
        Duration::from_secs(CONNECT_WAIT_SECS),
        config.connect(NoTls),
    )
    .await
    {
        Ok(r) => Ok(r?),
        Err(_) => Err(DbError::ConnectTimeout(CONNECT_WAIT_SECS)),
    }
}

/// The longest one connect (TCP, startup, authentication) may take.
const CONNECT_WAIT_SECS: u64 = 20;

/// Ping the current client every `PING_EVERY`; two pings in a row without an answer
/// within `PING_WAIT` mean the connection is dead.
const PING_EVERY: Duration = Duration::from_secs(20);
const PING_WAIT: Duration = Duration::from_secs(25);

async fn watchdog(slot: std::sync::Weak<RwLock<Arc<Client>>>, dead: Arc<tokio::sync::Notify>) {
    let mut missed = 0u32;
    loop {
        tokio::time::sleep(PING_EVERY).await;
        let Some(slot) = slot.upgrade() else { return };
        let client = slot
            .read()
            .map(|c| c.clone())
            .unwrap_or_else(|e| e.into_inner().clone());
        drop(slot);
        match tokio::time::timeout(PING_WAIT, client.simple_query("SELECT 1")).await {
            Ok(Ok(_)) => missed = 0,
            // A closed client: the driver ends by itself and reconnects.
            Ok(Err(_)) => missed = 0,
            Err(_) => {
                missed += 1;
                tracing::warn!(missed, "postgres: no answer to the ping");
                if missed >= 2 {
                    missed = 0;
                    dead.notify_one();
                }
            }
        }
    }
}

impl Db {
    /// Connect, then keep the connection alive: when the driver ends, reconnect
    /// (1 s, 2 s, ... 30 s backoff) and swap the client. `sslmode` is left to the URL.
    pub async fn connect(url: &str) -> Result<Self, DbError> {
        let (client, connection) = connect_once(url).await?;
        let slot = Arc::new(RwLock::new(Arc::new(client)));
        // Weak: once every handle to this Db is dropped its connection ends and the
        // supervisor stops, instead of reconnecting a connection nobody uses.
        let supervisor = Arc::downgrade(&slot);
        let url = url.to_string();
        // A connection can die without a close (a half open TCP link to Railway): every
        // statement then hangs until the OS gives up, which took 5 minutes on
        // 2026-09-24. The watchdog pings; two missed pings in a row force a reconnect.
        let dead = Arc::new(tokio::sync::Notify::new());
        tokio::spawn(watchdog(Arc::downgrade(&slot), dead.clone()));
        tokio::spawn(async move {
            let mut conn = connection;
            let mut backoff = 1u64;
            loop {
                let result = tokio::select! {
                    r = &mut conn => r.map_err(|e| e.to_string()),
                    _ = dead.notified() => Err("no answer to two pings in a row".to_string()),
                };
                if supervisor.strong_count() == 0 {
                    return;
                }
                match result {
                    Err(e) => tracing::error!(error = %e, "postgres connection closed"),
                    Ok(()) => tracing::warn!("postgres connection ended"),
                }
                loop {
                    tokio::time::sleep(Duration::from_secs(backoff)).await;
                    match connect_once(&url).await {
                        Ok((client, connection)) => {
                            let Some(slot) = supervisor.upgrade() else {
                                return;
                            };
                            if let Ok(mut w) = slot.write() {
                                *w = Arc::new(client);
                            }
                            tracing::info!("postgres reconnected");
                            conn = connection;
                            backoff = 1;
                            break;
                        }
                        Err(e) => {
                            tracing::warn!(error = %e, backoff, "postgres reconnect failed");
                            backoff = (backoff * 2).min(30);
                        }
                    }
                }
            }
        });
        Ok(Self { client: slot })
    }

    /// The current client for the feature stores that keep their own SQL. A
    /// cheap handle: hold it for one statement; a reconnect swaps in a new one.
    pub(crate) fn client(&self) -> Arc<Client> {
        self.client
            .read()
            .map(|c| c.clone())
            .unwrap_or_else(|e| e.into_inner().clone())
    }

    /// Direct markets past resolve_at (and past any hold/retry window) that the keeper
    /// resolves: open, early halted or closed; an admin hold waits for the admin
    /// (spec 0018 AC-6); optimistic markets resolve through proposals (spec 0017).
    pub async fn due_markets(&self) -> Result<Vec<DueMarket>, DbError> {
        let rows = self
            .client()
            .query(
                "SELECT m.id, m.market_id::text, ob.feed_source, ob.metric, ob.params, \
                        COALESCE((SELECT max(ra.attempt_no) FROM resolution_attempts ra WHERE ra.market_id = m.id), -1)::int8 \
                 FROM markets m \
                 LEFT JOIN oracle_bindings ob ON ob.market_id = m.id \
                 WHERE m.status IN ('open', 'suspended', 'closed') AND m.market_id IS NOT NULL \
                   AND m.resolution_mode = 'direct' AND (m.hold_kind IS NULL OR m.hold_kind <> 'admin') \
                   AND m.resolve_at IS NOT NULL AND m.resolve_at <= now() \
                   AND (m.hold_until IS NULL OR m.hold_until <= now()) \
                   AND NOT EXISTS (SELECT 1 FROM resolution_attempts ra2 WHERE ra2.market_id = m.id AND ra2.next_retry_at > now())",
                &[],
            )
            .await?;
        let mut out = Vec::new();
        for row in rows {
            let db_id: i64 = row.get(0);
            let market_id_s: String = row.get(1);
            let feed_source: Option<String> = row.get(2);
            let metric: Option<String> = row.get(3);
            let params: Option<serde_json::Value> = row.get(4);
            let max_attempt: i64 = row.get(5);
            // One bad row must never stop the keeper for every other market.
            let Ok(market_id) = market_id_s.parse::<u64>() else {
                tracing::error!(market_id = %market_id_s, "market_id is not a u64; skipped");
                continue;
            };
            let binding = match build_binding(&market_id_s, feed_source, metric, params) {
                Ok(b) => Some(b),
                Err(e) => {
                    tracing::warn!(market_id = %market_id_s, error = %e, "market has no usable oracle binding; it will be voided");
                    None
                }
            };
            out.push(DueMarket {
                db_id,
                market_id,
                attempt_no: (max_attempt + 1).max(0) as u32,
                binding,
            });
        }
        Ok(out)
    }

    /// Record one resolution attempt (spec 0007 AC-8 audit trail).
    pub async fn record_attempt(
        &self,
        db_id: i64,
        attempt_no: u32,
        result: &str,
        failure_kind: Option<&str>,
        observed_value: Option<i64>,
        next_retry_at: Option<i64>,
    ) -> Result<(), DbError> {
        let next =
            next_retry_at.map(|t| chrono::DateTime::from_timestamp(t, 0).unwrap_or_default());
        self.client()
            .execute(
                "INSERT INTO resolution_attempts (market_id, attempt_no, result, failure_kind, observed_value, next_retry_at) \
                 VALUES ($1, $2, $3::text::resolution_attempt_result, $4, $5::float8, $6) \
                 ON CONFLICT (market_id, attempt_no) DO NOTHING",
                &[&db_id, &(attempt_no as i32), &result, &failure_kind, &observed_value.map(|v| v as f64), &next],
            )
            .await?;
        Ok(())
    }

    /// The resolution row of a resolve confirmed on chain (spec 0007 AC-8): the
    /// attested value, the chain's finalize time and the transaction signature. The
    /// markets row itself is written by indexer::store::set_market_status.
    pub async fn record_resolution(
        &self,
        db_id: i64,
        outcome: u8,
        observed_value: i64,
        tx_sig: Option<&str>,
        finalized_ts: i64,
    ) -> Result<(), DbError> {
        self.client()
            .execute(
                "INSERT INTO resolutions (market_id, winning_outcome_index, observed_value, resolved_at, tx_sig) \
                 VALUES ($1, $2, $3::float8, to_timestamp($4::float8), $5) \
                 ON CONFLICT (market_id) DO UPDATE SET winning_outcome_index = EXCLUDED.winning_outcome_index, \
                   observed_value = EXCLUDED.observed_value, resolved_at = EXCLUDED.resolved_at, \
                   tx_sig = COALESCE(EXCLUDED.tx_sig, resolutions.tx_sig)",
                &[&db_id, &(outcome as i16), &(observed_value as f64), &(finalized_ts as f64), &tx_sig],
            )
            .await?;
        Ok(())
    }

    /// The resolution row of a void confirmed on chain: its reason, time and signature.
    pub async fn record_void(
        &self,
        db_id: i64,
        reason_code: u8,
        tx_sig: Option<&str>,
        finalized_ts: i64,
    ) -> Result<(), DbError> {
        let reason = void_reason_label(reason_code);
        self.client()
            .execute(
                "INSERT INTO resolutions (market_id, void_reason, resolved_at, tx_sig) VALUES ($1, $2, to_timestamp($3::float8), $4) \
                 ON CONFLICT (market_id) DO UPDATE SET void_reason = EXCLUDED.void_reason, resolved_at = EXCLUDED.resolved_at, \
                   tx_sig = COALESCE(EXCLUDED.tx_sig, resolutions.tx_sig)",
                &[&db_id, &reason, &(finalized_ts as f64), &tx_sig],
            )
            .await?;
        Ok(())
    }

    // --- Feed ingestion (spec 0006 AC-3) ---

    /// Ensure a feeds-catalog row exists (feed_samples.source FKs it).
    pub async fn ensure_feed(&self, source: &str) -> Result<(), DbError> {
        self.client()
            .execute(
                "INSERT INTO feeds (source, name) VALUES ($1, $1) ON CONFLICT (source) DO NOTHING",
                &[&source],
            )
            .await?;
        Ok(())
    }

    /// Write one ingested sample (deduped-idempotent by time+source+metric via the
    /// hypertable index; a plain INSERT is fine on the managed image without it).
    pub async fn write_feed_sample(
        &self,
        source: &str,
        metric: &str,
        value: i64,
        ts: i64,
    ) -> Result<(), DbError> {
        self.client()
            .execute(
                // $4 is bound as float8; the assignment cast to the numeric column is done in SQL
                // (tokio-postgres has no direct f64 -> numeric serializer).
                "INSERT INTO feed_samples (time, source, metric, value) VALUES (to_timestamp($1), $2, $3, $4::float8)",
                &[&(ts as f64), &source, &metric, &(value as f64)],
            )
            .await?;
        Ok(())
    }

    // --- LLM market factory (spec 0008) ---

    /// Open a generation run row; returns its id.
    pub async fn start_generation_run(&self, model: &str) -> Result<i64, DbError> {
        let row = self
            .client()
            .query_one(
                "INSERT INTO market_generation_runs (model, status) VALUES ($1, 'running') RETURNING id",
                &[&model],
            )
            .await?;
        Ok(row.get(0))
    }

    /// Close a generation run with its counts.
    pub async fn finish_generation_run(
        &self,
        run_id: i64,
        seeds: i32,
        drafted: i32,
        valid: i32,
        rejected: i32,
        reject_reasons: &serde_json::Value,
    ) -> Result<(), DbError> {
        self.client()
            .execute(
                "UPDATE market_generation_runs SET finished_at = now(), seed_count = $2, drafted_count = $3, \
                 valid_count = $4, rejected_count = $5, reject_reasons = $6, status = 'done' WHERE id = $1",
                &[&run_id, &seeds, &drafted, &valid, &rejected, reject_reasons],
            )
            .await?;
        Ok(())
    }

    /// True if a near-duplicate draft already exists (spec 0008 AC-6 dedup).
    pub async fn draft_exists(&self, dedup_hash: &str) -> Result<bool, DbError> {
        let rows = self
            .client()
            .query(
                "SELECT 1 FROM market_drafts WHERE dedup_hash = $1 LIMIT 1",
                &[&dedup_hash],
            )
            .await?;
        Ok(!rows.is_empty())
    }

    /// Insert a validated AI draft (spec 0008): status pending, validation valid,
    /// published_by system, in the binding shape the publish loop and the keeper read;
    /// the publish loop opens it on chain (apps/engine/src/publish.rs).
    pub async fn insert_draft(&self, d: &NewDraft<'_>) -> Result<i64, DbError> {
        let row = self
            .client()
            .query_one(
                "INSERT INTO market_drafts \
                 (question, category, proposed_binding, resolved_binding, proposed_outcomes, proposed_resolve_at, status, \
                  gen_model, model_version, raw_prompt, raw_response, sampling_params, validation_status, dedup_hash, \
                  source_seed, gen_run_id, published_by, filled_params, ai_prior_bps, prompt_version) \
                 VALUES ($1, $2, $3, $3, '[\"Yes\",\"No\"]'::jsonb, to_timestamp($4::float8), 'pending', \
                         $5, $6, $7, $8, $9, 'valid', $10, $11, $12, 'system', $13, $14, $15) RETURNING id",
                &[
                    &d.question, &d.category, d.binding, &(d.resolve_at as f64), &d.model, &d.model_version, &d.prompt,
                    &d.response, d.sampling, &d.dedup_hash, d.seed, &d.run_id, d.filled, &d.prior_bps, &d.prompt_version,
                ],
            )
            .await?;
        Ok(row.get(0))
    }

    /// Price seeds for the factory (spec 0008 AC-1): active crypto instruments (24/7,
    /// so a market can resolve at any hour) with a fresh quote of at least a cent,
    /// no stablecoins, and not already covered by an open market or an AI draft of
    /// the last day, so no model call is spent on a duplicate.
    pub async fn factory_price_seeds(&self, limit: i64) -> Result<Vec<PriceSeed>, DbError> {
        let rows = self
            .client()
            .query(
                "SELECT i.id, i.symbol, i.name FROM instruments i \
                 JOIN LATERAL (SELECT price, time FROM quotes WHERE instrument_id = i.id ORDER BY time DESC LIMIT 1) q ON true \
                 WHERE i.active AND i.kind = 'crypto' AND i.symbol NOT IN ('tether', 'usd-coin') \
                   AND q.time > now() - interval '15 minutes' AND q.price >= 0.01 \
                   AND NOT EXISTS (SELECT 1 FROM market_drafts d WHERE d.published_by = 'system' AND d.status <> 'rejected' \
                                   AND d.created_at > now() - interval '1 day' AND d.resolved_binding->'params'->>'query' = i.symbol) \
                   AND NOT EXISTS (SELECT 1 FROM oracle_bindings ob JOIN markets m ON m.id = ob.market_id \
                                   WHERE m.status = 'open' AND ob.feed_source = 'quotes' AND ob.params->>'query' = i.symbol) \
                 ORDER BY i.id LIMIT $1",
                &[&limit],
            )
            .await?;
        Ok(rows
            .iter()
            .map(|r| PriceSeed {
                instrument_id: r.get(0),
                symbol: r.get(1),
                name: r.get(2),
            })
            .collect())
    }

    /// When the factory last started a run (unix seconds), if ever.
    pub async fn last_generation_run(&self) -> Result<Option<i64>, DbError> {
        let row = self
            .client()
            .query_one(
                "SELECT extract(epoch from max(started_at))::bigint FROM market_generation_runs",
                &[],
            )
            .await?;
        Ok(row.get(0))
    }

    /// Open AI markets, against the factory's cap (spec 0008 AC-8).
    /// The AI factories' pace (factory::Pace): their drafts are the system drafts from
    /// a topic seed (event factory) or a generation run (price factory).
    pub async fn ai_pace(&self) -> Result<crate::factory::Pace, DbError> {
        let row = self
            .client()
            .query_one(
                "SELECT count(*) FILTER (WHERE created_at > now() - interval '24 hours'), \
                        count(*) FILTER (WHERE created_at > now() - interval '24 hours' AND gen_run_id IS NOT NULL), \
                        extract(epoch from now() - max(created_at))::bigint \
                 FROM market_drafts WHERE creator_user_id IS NULL AND status <> 'rejected' \
                   AND (topic_seed_id IS NOT NULL OR gen_run_id IS NOT NULL)",
                &[],
            )
            .await?;
        Ok(crate::factory::Pace {
            made_24h: row.get(0),
            price_24h: row.get(1),
            last_age_secs: row.get(2),
        })
    }

    pub async fn open_ai_markets(&self) -> Result<i64, DbError> {
        let row = self
            .client()
            .query_one(
                "SELECT count(*) FROM markets WHERE is_ai AND status = 'open'",
                &[],
            )
            .await?;
        Ok(row.get(0))
    }

    // --- Country instability index (spec 0006 AC-10; display only) ---

    /// Latest value for one source+metric from feed_samples (a CII input, e.g.
    /// the shared GDELT conflict_events count). None if there is no sample yet
    /// or its value is NULL.
    pub async fn latest_feed_value(
        &self,
        source: &str,
        metric: &str,
    ) -> Result<Option<f64>, DbError> {
        let rows = self
            .client()
            .query(
                "SELECT value::float8 FROM feed_samples WHERE source = $1 AND metric = $2 ORDER BY time DESC LIMIT 1",
                &[&source, &metric],
            )
            .await?;
        Ok(rows.first().and_then(|r| r.get::<_, Option<f64>>(0)))
    }

    /// The country's last written score, if any (used to derive a genuine trend
    /// instead of hardcoding one).
    pub async fn country_instability_score(&self, country: &str) -> Result<Option<f64>, DbError> {
        let rows = self
            .client()
            .query(
                "SELECT score::float8 FROM country_instability WHERE country = $1",
                &[&country],
            )
            .await?;
        Ok(rows.first().and_then(|r| r.get::<_, Option<f64>>(0)))
    }

    /// Upsert one country's instability score (spec 0002 `country_instability`).
    /// `trend` is 'up' | 'down' | 'stable'; the index is display only at GA
    /// (spec 0006 AC-10), never a resolution source.
    #[allow(clippy::too_many_arguments)]
    /// Write a country's index (cii-v4): the score, trend, band, advisory level and
    /// sub scores. The score of a day ago rotates once a day; a change of at least
    /// cii::ALERT_DELTA against it is recorded once a day for the watchers (spec 0019
    /// AC-20).
    pub async fn write_country_instability(&self, i: &Instability<'_>) -> Result<(), DbError> {
        let (sub_u, sub_c, sub_s, sub_i) = i.subs;
        let advisory = i.advisory.map(i16::from);
        let row = self
            .client()
            .query_one(
                "INSERT INTO country_instability (country, score, trend, sub_u, sub_c, sub_s, sub_i, updated_at, band, advisory_level, score_24h, score_24h_at) \
                 VALUES ($1, $2::float8, $3::text::instability_trend, $4::float8, $5::float8, $6::float8, $7::float8, now(), $8, $9, $2::float8, now()) \
                 ON CONFLICT (country) DO UPDATE SET score = EXCLUDED.score, trend = EXCLUDED.trend, \
                   sub_u = EXCLUDED.sub_u, sub_c = EXCLUDED.sub_c, sub_s = EXCLUDED.sub_s, sub_i = EXCLUDED.sub_i, \
                   updated_at = EXCLUDED.updated_at, band = EXCLUDED.band, advisory_level = EXCLUDED.advisory_level, \
                   score_24h = CASE WHEN country_instability.score_24h_at IS NULL OR country_instability.score_24h_at < now() - interval '24 hours' \
                                    THEN country_instability.score ELSE country_instability.score_24h END, \
                   score_24h_at = CASE WHEN country_instability.score_24h_at IS NULL OR country_instability.score_24h_at < now() - interval '24 hours' \
                                    THEN now() ELSE country_instability.score_24h_at END \
                 RETURNING score_24h::float8",
                &[&i.country, &i.score, &i.trend, &sub_u, &sub_c, &sub_s, &sub_i, &i.band, &advisory],
            )
            .await?;
        let day_ago: Option<f64> = row.get(0);
        if crate::cii::alerts(day_ago, i.score) {
            self.client()
                .execute(
                    "INSERT INTO instability_alerts (country, day, score, delta, band) \
                     VALUES ($1, (now() AT TIME ZONE 'UTC')::date, $2::float8, $3::float8, $4) ON CONFLICT (country, day) DO NOTHING",
                    &[&i.country, &i.score, &(i.score - day_ago.unwrap_or(i.score)), &i.band],
                )
                .await?;
        }
        Ok(())
    }
}

/// One country's index to write (cii-v4).
pub struct Instability<'a> {
    pub country: &'a str,
    pub score: f64,
    pub trend: &'a str,
    pub band: &'a str,
    pub advisory: Option<u8>,
    /// Unrest, conflict, security, information.
    pub subs: (f64, f64, f64, f64),
}

/// Void reason code -> the label stored in resolutions.void_reason (spec 0007 AC-13).
pub fn void_reason_label(code: u8) -> &'static str {
    match code {
        1 => "void_non_resolvable",
        2 => "ambiguous_resolution",
        3 => "admin_void",
        4 => "timeout_void",
        5 => "feed_gap",
        6 => "event_cancelled",
        7 => "dispute_timeout",
        _ => "void_non_resolvable",
    }
}

fn parse_comparator(s: &str) -> Option<Comparator> {
    match s.to_ascii_lowercase().as_str() {
        "ge" | "gte" | ">=" => Some(Comparator::Ge),
        "gt" | ">" => Some(Comparator::Gt),
        "le" | "lte" | "<=" => Some(Comparator::Le),
        "lt" | "<" => Some(Comparator::Lt),
        _ => None,
    }
}

/// Parse a stored binding into what the keeper resolves with; publish.rs gates on
/// the same parser, so a binding the keeper cannot read is never opened.
pub(crate) fn build_binding(
    market_id: &str,
    feed_source: Option<String>,
    metric: Option<String>,
    params: Option<serde_json::Value>,
) -> Result<Binding, DbError> {
    let bad = |why: &str| DbError::BadBinding(market_id.to_string(), why.to_string());
    let source_id = feed_source.ok_or_else(|| bad("missing feed_source"))?;
    let p = params.unwrap_or(serde_json::Value::Null);
    let query = p
        .get("query")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or(metric)
        .ok_or_else(|| bad("missing query/metric"))?;
    let tolerance = p.get("tolerance").and_then(json_i64).unwrap_or(0);
    // 2..8 outcomes (spec 0018 AC-9): contiguous half open buckets, one per outcome.
    if let Some(list) = p.get("buckets").and_then(|v| v.as_array()) {
        let bound = |b: &serde_json::Value, k: &str| -> Result<Option<i64>, DbError> {
            match b.get(k) {
                None | Some(serde_json::Value::Null) => Ok(None),
                Some(v) => json_i64(v)
                    .map(Some)
                    .ok_or_else(|| bad("a bucket bound is not an integer")),
            }
        };
        let buckets = list
            .iter()
            .map(|b| {
                Ok(WinCondition::Range {
                    lo: bound(b, "lo")?,
                    hi: bound(b, "hi")?,
                })
            })
            .collect::<Result<Vec<_>, DbError>>()?;
        validate_partition(&buckets).map_err(|e| bad(&format!("buckets: {e}")))?;
        return Ok(Binding {
            source_id,
            query,
            rule: Rule::Buckets(buckets),
            tolerance,
        });
    }
    let comparator = p
        .get("comparator")
        .and_then(|v| v.as_str())
        .and_then(parse_comparator)
        .ok_or_else(|| bad("missing/invalid comparator"))?;
    let threshold = p
        .get("threshold")
        .and_then(json_i64)
        .ok_or_else(|| bad("missing threshold"))?;
    Ok(Binding {
        source_id,
        query,
        rule: Rule::Threshold {
            comparator,
            threshold,
        },
        tolerance,
    })
}

fn json_i64(v: &serde_json::Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_a_binding_from_params_jsonb() {
        let params = serde_json::json!({ "query": "conflict", "comparator": "ge", "threshold": 50, "tolerance": 5 });
        let b = build_binding("1", Some("gdelt".into()), None, Some(params)).unwrap();
        assert_eq!(b.source_id, "gdelt");
        assert_eq!(b.query, "conflict");
        assert_eq!(
            b.rule,
            Rule::Threshold {
                comparator: Comparator::Ge,
                threshold: 50
            }
        );
        assert_eq!(b.tolerance, 5);
    }

    #[test]
    fn metric_is_the_query_fallback_and_tolerance_defaults_to_zero() {
        let params = serde_json::json!({ "comparator": "lt", "threshold": "100" });
        let b = build_binding(
            "2",
            Some("coingecko".into()),
            Some("bitcoin".into()),
            Some(params),
        )
        .unwrap();
        assert_eq!(b.query, "bitcoin");
        assert_eq!(
            b.rule,
            Rule::Threshold {
                comparator: Comparator::Lt,
                threshold: 100
            }
        );
        assert_eq!(b.tolerance, 0);
    }

    #[test]
    fn a_bucket_binding_needs_a_valid_partition() {
        let p = serde_json::json!({ "query": "x", "buckets": [{ "hi": 10 }, { "lo": 10, "hi": "20" }, { "lo": 20 }] });
        let b = build_binding("5", Some("usgs".into()), None, Some(p)).unwrap();
        assert_eq!(b.outcome_count(), 3);
        assert_eq!(
            (b.outcome_for(9), b.outcome_for(10), b.outcome_for(25)),
            (Some(0), Some(1), Some(2))
        );
        let gap = serde_json::json!({ "query": "x", "buckets": [{ "hi": 10 }, { "lo": 12 }] });
        assert!(build_binding("6", Some("usgs".into()), None, Some(gap)).is_err());
        let one = serde_json::json!({ "query": "x", "buckets": [{}] });
        assert!(build_binding("7", Some("usgs".into()), None, Some(one)).is_err());
    }

    #[test]
    fn a_bad_binding_is_rejected() {
        assert!(build_binding("3", None, None, None).is_err()); // no feed_source
        let p = serde_json::json!({ "query": "x", "threshold": 1 }); // no comparator
        assert!(build_binding("4", Some("gdelt".into()), None, Some(p)).is_err());
    }

    #[test]
    fn void_reason_labels_match_the_program() {
        assert_eq!(void_reason_label(1), "void_non_resolvable");
        assert_eq!(void_reason_label(2), "ambiguous_resolution");
        assert_eq!(void_reason_label(5), "feed_gap");
        assert_eq!(void_reason_label(6), "event_cancelled");
        assert_eq!(void_reason_label(7), "dispute_timeout");
    }
}
