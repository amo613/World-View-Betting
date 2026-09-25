//! The agent's rows (spec 0017): the optimistic markets it works on, one
//! `agent_runs` row per run, the proposal mirror with its run and evidence, the
//! escalation queue entries and the dispute alarms.
use serde_json::Value;

use crate::chain::accounts::ProposalState;
use crate::db::{build_binding, Db};
use crate::indexer::store::hex;
use crate::oracle::Binding;

/// An optimistic market the chain has not finalized in the mirror yet.
pub struct OptimisticMarket {
    pub db_id: i64,
    pub market_id: u64,
    pub kind: String,
    /// None: no usable binding (free form markets resolve from evidence instead).
    pub binding: Option<Binding>,
    pub params: Value,
}

impl OptimisticMarket {
    /// A binding's counted window (`params.window_start` .. `params.window_end`).
    pub fn window(&self) -> Option<(i64, i64)> {
        let at = |k: &str| {
            self.params
                .get(k)
                .and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
        };
        match (at("window_start"), at("window_end")) {
            (Some(a), Some(b)) if a < b => Some((a, b)),
            _ => None,
        }
    }
}

pub async fn optimistic_markets(
    db: &Db,
    kind: Option<&str>,
) -> Result<Vec<OptimisticMarket>, tokio_postgres::Error> {
    let rows = db
        .client()
        .query(
            "SELECT m.id, m.market_id::text, coalesce(m.kind::text, 'free_form'), ob.feed_source, ob.metric, ob.params \
             FROM markets m LEFT JOIN oracle_bindings ob ON ob.market_id = m.id \
             WHERE m.resolution_mode = 'optimistic' AND m.market_id IS NOT NULL \
               AND m.status IN ('open', 'suspended', 'closed') \
               AND ($1::text IS NULL OR m.kind::text = $1) \
             ORDER BY m.id",
            &[&kind],
        )
        .await?;
    let mut out = Vec::new();
    for r in rows {
        let market_id_s: String = r.get(1);
        let Ok(market_id) = market_id_s.parse::<u64>() else {
            tracing::error!(market_id = %market_id_s, "market_id is not a u64; skipped");
            continue;
        };
        let params: Option<Value> = r.get(5);
        let binding = build_binding(&market_id_s, r.get(3), r.get(4), params.clone()).ok();
        out.push(OptimisticMarket {
            db_id: r.get(0),
            market_id,
            kind: r.get(2),
            binding,
            params: params.unwrap_or(Value::Null),
        });
    }
    Ok(out)
}

/// One optimistic market by its chain id.
pub async fn optimistic_market(
    db: &Db,
    market_id: u64,
) -> Result<Option<OptimisticMarket>, tokio_postgres::Error> {
    Ok(optimistic_markets(db, None)
        .await?
        .into_iter()
        .find(|m| m.market_id == market_id))
}

/// One agent run (spec 0017 AC-20): what it found and decided.
pub struct Run<'a> {
    pub kind: &'a str,
    pub verdict: &'a str,
    pub reason: Option<&'a str>,
    pub outcome: Option<u8>,
    pub value: Option<i64>,
    pub evidence_ids: &'a [i64],
    pub counts: Value,
}

pub async fn record_run(
    db: &Db,
    market_db_id: i64,
    run: &Run<'_>,
) -> Result<i64, tokio_postgres::Error> {
    let row = db
        .client()
        .query_one(
            "INSERT INTO agent_runs (market_id, kind, finished_at, evidence_ids, counts, verdict, reason, outcome_index, observed_value) \
             VALUES ($1, $2::text::agent_run_kind, now(), $3, $4, $5::text::agent_verdict, $6, $7, $8::float8::numeric) RETURNING id",
            &[
                &market_db_id,
                &run.kind,
                &serde_json::json!(run.evidence_ids),
                &run.counts,
                &run.verdict,
                &run.reason,
                &run.outcome.map(i16::from),
                &run.value.map(|v| v as f64),
            ],
        )
        .await?;
    Ok(row.get(0))
}

/// A run that found nothing to propose yet, recorded once per reason and half hour
/// (the backoff retries far more often than anyone needs to read about it).
pub async fn record_not_yet(
    db: &Db,
    market_db_id: i64,
    reason: &str,
) -> Result<(), tokio_postgres::Error> {
    db.client()
        .execute(
            "INSERT INTO agent_runs (market_id, kind, finished_at, verdict, reason) \
             SELECT $1, 'propose', now(), 'not_yet', $2 \
             WHERE NOT EXISTS (SELECT 1 FROM agent_runs WHERE market_id = $1 AND verdict = 'not_yet' AND reason = $2 \
                                 AND started_at > now() - interval '30 minutes')",
            &[&market_db_id, &reason],
        )
        .await?;
    Ok(())
}

/// Sources that decide different outcomes (AC-7): a `sources_disagree` run, which puts
/// the market on the escalation queue; recorded once per reason and half hour.
pub async fn record_disagreement(
    db: &Db,
    market_db_id: i64,
    reason: &str,
) -> Result<(), tokio_postgres::Error> {
    db.client()
        .execute(
            "INSERT INTO agent_runs (market_id, kind, finished_at, verdict, reason) \
             SELECT $1, 'propose', now(), 'sources_disagree', $2 \
             WHERE NOT EXISTS (SELECT 1 FROM agent_runs WHERE market_id = $1 AND verdict = 'sources_disagree' AND reason = $2 \
                                 AND started_at > now() - interval '30 minutes')",
            &[&market_db_id, &reason],
        )
        .await?;
    Ok(())
}

/// Put a market on the admin's escalation queue once per reason (AC-19, AC-23).
pub async fn escalate_once(
    db: &Db,
    market_db_id: i64,
    reason: &str,
) -> Result<(), tokio_postgres::Error> {
    db.client()
        .execute(
            "INSERT INTO agent_runs (market_id, kind, finished_at, verdict, reason) \
             SELECT $1, 'recheck', now(), 'escalate', $2 \
             WHERE NOT EXISTS (SELECT 1 FROM agent_runs WHERE market_id = $1 AND verdict = 'escalate' AND reason = $2)",
            &[&market_db_id, &reason],
        )
        .await?;
    Ok(())
}

/// Mirror a confirmed proposal with the run behind it; the indexer writes the same
/// row from the chain event, so whichever lands first, the other fills the gaps.
pub async fn upsert_proposal(
    db: &Db,
    market_db_id: i64,
    proposal_pubkey: &str,
    p: &ProposalState,
    agent_run_id: i64,
    tx_sig: &str,
) -> Result<i64, tokio_postgres::Error> {
    let row = db
        .client()
        .query_one(
            "INSERT INTO market_proposals (market_id, round, proposal_pubkey, proposer_pubkey, outcome_index, observed_value, evidence_bundle_sha256, \
                                           bond_amount, proposed_at, challenge_ends_at, is_early, status, agent_run_id, tx_sig) \
             VALUES ($1, $2, $3, $4, $5, $6::text::numeric, $7, $8::text::numeric, to_timestamp($9::float8), to_timestamp($10::float8), $11, \
                     'in_challenge', $12, $13) \
             ON CONFLICT (market_id, round) DO UPDATE SET agent_run_id = COALESCE(market_proposals.agent_run_id, EXCLUDED.agent_run_id), \
               tx_sig = COALESCE(market_proposals.tx_sig, EXCLUDED.tx_sig) \
             RETURNING id",
            &[
                &market_db_id,
                &(p.round as i32),
                &proposal_pubkey,
                &p.proposer.to_string(),
                &(p.outcome as i16),
                &p.observed_value.to_string(),
                &hex(&p.evidence_hash),
                &p.bond.to_string(),
                &(p.proposed_at as f64),
                &(p.challenge_ends_at as f64),
                &p.is_early,
                &agent_run_id,
                &tx_sig,
            ],
        )
        .await?;
    Ok(row.get(0))
}

/// Raise an open dispute's alarm to `level` (24 or 48 hours, AC-23); never lowers it.
pub async fn raise_alarm(
    db: &Db,
    market_db_id: i64,
    round: u32,
    level: i16,
) -> Result<bool, tokio_postgres::Error> {
    if level == 0 {
        return Ok(false);
    }
    let n = db
        .client()
        .execute(
            "UPDATE market_disputes SET alarm_level = $3 \
             WHERE proposal_id = (SELECT id FROM market_proposals WHERE market_id = $1 AND round = $2) AND alarm_level < $3 AND decision IS NULL",
            &[&market_db_id, &(round as i32), &level],
        )
        .await?;
    Ok(n > 0)
}
