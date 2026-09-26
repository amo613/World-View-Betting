//! The market factory job (spec 0008): seeds from live crypto prices (24/7, resolved
//! by the `quotes` source's two source quorum), a cheap model proposes a threshold,
//! code gates it and words the market, and a passing draft is written for the
//! publish loop (publish.rs), which opens it on chain as an AI market (keeper paid,
//! no creator); the keeper resolves it from the same source. The model authors
//! numbers and words only; code decides everything that touches money.
use std::sync::Arc;
use std::time::Duration;

use crate::templates::{comparator_to_partition, Comparator};
use chrono::{DateTime, Utc};
use serde_json::json;

use super::openrouter;
use super::{
    content_ok, dedup_hash, derive_settlement, is_undecided, validate_draft, FactoryConfig, Seed,
};
use crate::db::{Db, NewDraft, PriceSeed};
use crate::feeds::FeedRegistry;

/// How often the job runs; how many drafts a run may write is the factories' shared
/// pace (factory::allowance).
pub const RUN_EVERY: Duration = Duration::from_secs(3_600);
/// The cadence the settlement timing derives from: a one day price market.
const PRICE_CADENCE_SECS: u32 = 3_600;
/// Samples at resolve time must agree within this share of the threshold (as in the
/// community price template, features/market-create/oracle.ts).
const TOLERANCE_BPS: i64 = 50;

/// A factory run's configuration.
pub struct JobConfig {
    pub model: String,
    pub deny: Vec<String>,
    /// FACTORY_AI_MAX_PER_DAY, shared with the event factory.
    pub per_day: i64,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct JobSummary {
    pub seeds: usize,
    pub drafted: usize,
    pub valid: usize,
    pub rejected: usize,
    pub reasons: Vec<String>,
}

/// The scheduled job: every RUN_EVERY, counted from the last run in the database,
/// so an engine restart does not start an extra run (spec 0008 AC-10 cost control).
pub async fn run(db: Arc<Db>, registry: Arc<FeedRegistry>, api_key: String, job: JobConfig) {
    let http = crate::layers::http();
    let cfg = FactoryConfig::default();
    match db.last_generation_run().await {
        Ok(Some(last)) => {
            let wait = (last + RUN_EVERY.as_secs() as i64 - crate::now_ts()).max(0);
            tracing::info!(wait_secs = wait, "factory: next run");
            tokio::time::sleep(Duration::from_secs(wait as u64)).await;
        }
        Ok(None) => {}
        Err(e) => tracing::warn!(error = %e, "factory: cannot read the last run; running now"),
    }
    loop {
        match run_once(&db, &registry, &http, &api_key, &cfg, &job, crate::now_ts()).await {
            Ok(s) => {
                tracing::info!(seeds = s.seeds, valid = s.valid, rejected = s.rejected, reasons = ?s.reasons, "factory: run done")
            }
            Err(e) => tracing::warn!(error = %e, "factory: run failed"),
        }
        tokio::time::sleep(RUN_EVERY).await;
    }
}

/// Run the factory once over the uncovered price seeds, writing valid drafts.
pub async fn run_once(
    db: &Db,
    registry: &FeedRegistry,
    http: &reqwest::Client,
    api_key: &str,
    cfg: &FactoryConfig,
    job: &JobConfig,
    now: i64,
) -> anyhow::Result<JobSummary> {
    if db.open_ai_markets().await? >= i64::from(cfg.max_open_markets) {
        return Ok(JobSummary {
            reasons: vec!["open AI market cap reached".into()],
            ..Default::default()
        });
    }
    let allowed = super::allowance(&db.ai_pace().await?, job.per_day, true);
    if allowed == 0 {
        return Ok(JobSummary {
            reasons: vec!["daily AI draft quota: not due".into()],
            ..Default::default()
        });
    }
    let seeds = db.factory_price_seeds(allowed as i64).await?;
    let run_id = db.start_generation_run(&job.model).await?;
    let mut s = JobSummary {
        seeds: seeds.len(),
        ..Default::default()
    };
    for seed in &seeds {
        s.drafted += 1;
        match draft_one(db, registry, http, api_key, cfg, job, seed, now, run_id).await {
            Ok(()) => s.valid += 1,
            Err(reason) => {
                s.rejected += 1;
                s.reasons
                    .push(crate::redact::redact(&format!("{}: {reason}", seed.symbol)));
            }
        }
    }
    db.finish_generation_run(
        run_id,
        s.seeds as i32,
        s.drafted as i32,
        s.valid as i32,
        s.rejected as i32,
        &json!(s.reasons),
    )
    .await?;
    Ok(s)
}

/// One seed through the pipeline; Err carries the reject reason.
#[allow(clippy::too_many_arguments)] // the db, registry, http, key, cfg, job, seed, clock and run id are all needed
async fn draft_one(
    db: &Db,
    registry: &FeedRegistry,
    http: &reqwest::Client,
    api_key: &str,
    cfg: &FactoryConfig,
    job: &JobConfig,
    seed: &PriceSeed,
    now: i64,
    run_id: i64,
) -> Result<(), String> {
    // The read path the keeper resolves with answers now (the spec 0006 probe), in e6.
    let adapter = registry.get("quotes").ok_or("no quotes source")?;
    let current = adapter
        .fetch(&seed.symbol)
        .await
        .map_err(|e| format!("feed_error:{e}"))?
        .value;
    let current_usd = current as f64 / 1e6;
    let timing = derive_settlement(
        &Seed {
            source_id: "quotes".into(),
            params_key: seed.symbol.clone(),
            threshold: 0,
            feed_cadence_secs: PRICE_CADENCE_SECS,
        },
        now,
        6,
        cfg,
    );

    let prompt = openrouter::prompt_for(&seed.name, current_usd, (timing.resolve_at - now) / 3_600);
    let exchange = openrouter::author(http, api_key, &job.model, &prompt)
        .await
        .map_err(|e| format!("author_error:{e}"))?;
    if !content_ok(
        &exchange.authored.question,
        &job.deny.iter().map(String::as_str).collect::<Vec<_>>(),
    ) {
        return Err("content_blocked".into());
    }

    // The threshold on the price's own step (as the create dialog offers it). The
    // model's number is untrusted: anything far from the price is refused before it
    // becomes an integer, so no value can overflow the e6 math below.
    let threshold_usd = on_price_step(exchange.authored.threshold, current_usd);
    if !(threshold_usd > 0.0 && (threshold_usd - current_usd).abs() <= current_usd) {
        return Err(format!(
            "threshold {threshold_usd} is far from the price {current_usd}"
        ));
    }
    let threshold = (threshold_usd * 1e6).round() as i64;
    // "Above" is strictly greater: No covers up to the threshold, Yes everything past it.
    let win = comparator_to_partition(Comparator::Gt, threshold);
    validate_draft(true, &win, &timing, now, cfg).map_err(|e| format!("invalid:{e}"))?;
    if !is_undecided(current, threshold, cfg) {
        return Err(format!(
            "already_decided: threshold {threshold_usd} against {current_usd}"
        ));
    }
    let hash = format!(
        "{:x}",
        dedup_hash("quotes", &seed.symbol, threshold, timing.resolve_at, cfg)
    );
    if db
        .draft_exists(&hash)
        .await
        .map_err(|e| format!("db:{e}"))?
    {
        return Err("duplicate".into());
    }

    let question = price_question(&seed.name, threshold_usd, timing.resolve_at);
    let binding = json!({
        "feed_source": "quotes",
        "metric": "price",
        "params": { "query": seed.symbol, "comparator": "gt", "threshold": threshold, "tolerance": threshold * TOLERANCE_BPS / 10_000 },
    });
    let filled = json!({
        "template": "quotes", "name": seed.symbol, "threshold": threshold_usd,
        "tradingClosesAt": timing.trading_closes_at, "instrumentId": seed.instrument_id.to_string(),
    });
    let seed_json = json!({ "source_id": "quotes", "params_key": seed.symbol, "current_value": current, "feed_cadence_secs": PRICE_CADENCE_SECS });
    db.insert_draft(&NewDraft {
        question: &question,
        category: "Markets",
        binding: &binding,
        resolve_at: timing.resolve_at,
        model: &job.model,
        model_version: exchange.model_version.as_deref(),
        prompt: &exchange.prompt,
        response: &exchange.response,
        sampling: &exchange.sampling,
        dedup_hash: &hash,
        seed: &seed_json,
        run_id,
        filled: &filled,
        prior_bps: exchange.authored.prior_bps,
        prompt_version: &exchange.prompt_version,
    })
    .await
    .map_err(|e| format!("db:{e}"))?;
    Ok(())
}

/// Round a proposed threshold to the price's step: a hundredth of its magnitude, at
/// least 0.0001 (features/market-create/oracle.ts priceThreshold).
fn on_price_step(proposed: f64, price: f64) -> f64 {
    let magnitude = 10f64.powf(price.log10().floor());
    let step = (magnitude / 100.0).max(0.0001);
    let v = (proposed / step).round() * step;
    (v * 10_000.0).round() / 10_000.0
}

/// "88,200" or "0.2567": thousands separated, at most four decimals.
fn usd_label(v: f64) -> String {
    let fixed = format!("{v:.4}");
    let (int, frac) = fixed.split_once('.').unwrap_or((fixed.as_str(), ""));
    let mut grouped = String::new();
    for (i, ch) in int.chars().enumerate() {
        if i > 0 && (int.len() - i) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(ch);
    }
    let frac = frac.trim_end_matches('0');
    if frac.is_empty() {
        grouped
    } else {
        format!("{grouped}.{frac}")
    }
}

/// The question, worded from the binding exactly as the community price template
/// words it (features/market-create/oracle.ts), so text and settlement agree.
fn price_question(name: &str, threshold: f64, resolve_at: i64) -> String {
    let at = DateTime::<Utc>::from_timestamp(resolve_at, 0).unwrap_or_default();
    format!(
        "Will {name} trade above ${} on {} UTC?",
        usd_label(threshold),
        at.format("%b %-d, %Y, %H:%M")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_counts_add_up() {
        let s = JobSummary {
            seeds: 3,
            drafted: 3,
            valid: 1,
            rejected: 2,
            reasons: vec!["duplicate".into(), "already_decided".into()],
        };
        assert_eq!(s.drafted, s.valid + s.rejected);
        assert_eq!(s.reasons.len(), s.rejected);
    }

    #[test]
    fn thresholds_sit_on_the_price_step() {
        assert_eq!(on_price_step(88_236.7, 86_664.31), 88_200.0); // step 100
        assert_eq!(on_price_step(2_811.2, 2_769.91), 2_810.0); // step 10
        assert_eq!(on_price_step(0.2634, 0.2558), 0.263); // step 0.001
        assert_eq!(on_price_step(123.456, 118.96), 123.0); // step 1
    }

    #[test]
    fn the_question_reads_like_the_community_template() {
        // 2026-09-24T01:00:00Z
        assert_eq!(
            price_question("Bitcoin", 88_200.0, 1_790_211_600),
            "Will Bitcoin trade above $88,200 on Sep 24, 2026, 01:00 UTC?"
        );
        assert_eq!(usd_label(0.26), "0.26");
        assert_eq!(usd_label(1_234.5), "1,234.5");
        assert_eq!(usd_label(123_456_789.0), "123,456,789");
    }
}
