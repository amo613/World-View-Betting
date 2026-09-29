//! The optimistic resolution agent (spec 0017 optimistic child, "Engine agent loop"):
//! for every `optimistic` market it proposes the result with evidence once the kind's
//! hold has passed (the keeper key signs `propose_outcome`, the oracle key co signs
//! the GEVPROP1 attestation), finalizes proposals past their challenge window,
//! expires disputes past their timeout, voids a market still unproposed after the
//! grace, raises the dispute alarms and fills the admin's escalation queue. The
//! decisions are the pure `rules`; this module only reads, sends and mirrors.
pub mod admin;
pub mod drafts;
pub mod edge_cases;
pub mod events;
pub mod evidence;
pub mod hints;
pub mod judge;
pub mod mentions;
pub mod model;
pub mod rules;
pub mod store;
pub mod transcripts;
pub mod truth;
pub mod watch;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anchor_lang::solana_program::pubkey::Pubkey;
use ed25519_dalek::SigningKey;
use market::constants::{HOLD_EARLY, MARKET_OPEN, PROPOSAL_DISPUTED, VOID_NON_RESOLVABLE};
use serde_json::json;
use shared::attestation::sign_proposal;

use crate::chain::accounts::{MarketState, ProposalState};
use crate::chain::gateway::{RpcGateway, SolanaGateway};
use crate::chain::program::{
    expire_dispute_ix, finalize_proposal_ix, proposal_pda, propose_outcome_ix, suspend_market_ix,
    void_market_ix,
};
use crate::chain::{attestation_ix, market_pda};
use crate::feeds::{FeedError, FeedRegistry};
use crate::oracle;
use crate::research::Research;
use evidence::{bundle_hash, UsedRow};
use rules::Step;
use store::{OptimisticMarket, Run};

pub struct AgentParams {
    /// The program id bytes bound into the GEVPROP1 message.
    pub program_id: [u8; 32],
    /// RESOLUTION_GRACE_SECS (KEEPER_GRACE_SECS): counted from the end of the hold.
    pub grace_secs: i64,
    /// Readings per data value (the oracle's guarded median).
    pub samples: usize,
    pub usdc_mint: Pubkey,
}

/// What the agent found for a market.
pub enum Finding {
    /// A value, its outcome and the evidence rows it rests on.
    Ready {
        outcome: u8,
        value: i64,
        used: Vec<UsedRow>,
        counts: serde_json::Value,
    },
    /// Nothing to propose yet (a source down, a transcript not stable yet).
    NotYet(String),
    /// The sources decide different outcomes: no proposal, the admin's escalation queue.
    Disagree(String),
}

fn now_ts() -> i64 {
    chrono::Utc::now().timestamp()
}

/// The standard token account of `owner` for `mint` (a disputer is paid there).
pub fn associated_token(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    let token_program = crate::chain::program::token_program_id();
    let ata_program = Pubkey::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    Pubkey::find_program_address(
        &[owner.as_ref(), token_program.as_ref(), mint.as_ref()],
        &ata_program,
    )
    .0
}

/// A market whose value is not there yet waits before the next try, longer each
/// time (the spec 0007 backoff), so a source that is down is not asked every pass.
#[derive(Default)]
pub struct Backoff {
    next: Mutex<HashMap<u64, (u32, i64)>>,
}

impl Backoff {
    fn due(&self, market_id: u64, now: i64) -> bool {
        self.next
            .lock()
            .map(|m| m.get(&market_id).is_none_or(|(_, at)| now >= *at))
            .unwrap_or(true)
    }

    /// Wait longer each time; a kind with a fixed cadence (`every`) waits that long.
    fn failed(&self, market_id: u64, now: i64, every: Option<i64>) {
        if let Ok(mut m) = self.next.lock() {
            let tries = m.get(&market_id).map_or(0, |(n, _)| *n) + 1;
            let wait = every.unwrap_or_else(|| crate::keeper::ladder::backoff_secs(tries - 1));
            m.insert(market_id, (tries, now + wait));
        }
    }

    fn cleared(&self, market_id: u64) {
        if let Ok(mut m) = self.next.lock() {
            m.remove(&market_id);
        }
    }
}

pub async fn run(
    db: Arc<crate::db::Db>,
    gateway: Arc<RpcGateway>,
    registry: Arc<FeedRegistry>,
    oracle_key: SigningKey,
    params: Arc<AgentParams>,
    research: Arc<Research>,
    every: Duration,
) {
    tracing::info!(
        every_secs = every.as_secs(),
        grace_secs = params.grace_secs,
        "optimistic agent started"
    );
    let backoff = Backoff::default();
    loop {
        if let Err(e) = pass(
            &db,
            &gateway,
            &registry,
            &oracle_key,
            &params,
            &research,
            &backoff,
        )
        .await
        {
            tracing::warn!(error = %e, "agent pass failed");
        }
        tokio::time::sleep(every).await;
    }
}

async fn pass(
    db: &crate::db::Db,
    gateway: &RpcGateway,
    registry: &FeedRegistry,
    key: &SigningKey,
    params: &AgentParams,
    research: &Research,
    backoff: &Backoff,
) -> anyhow::Result<()> {
    let markets = store::optimistic_markets(db, None).await?;
    if markets.is_empty() {
        return Ok(());
    }
    let config = gateway.get_config().await?;
    // Every market of the pass in one read (getMultipleAccounts), not one call each.
    let ids: Vec<u64> = markets.iter().map(|m| m.market_id).collect();
    let states = gateway.get_markets(&ids).await?;
    for (om, m) in markets.iter().zip(states) {
        let Some(m) = m else { continue }; // closed after it ended: the mirror has it
        if let Err(e) = unwind_safe(step_one(
            db,
            gateway,
            registry,
            key,
            params,
            research,
            backoff,
            config.dispute_timeout_secs,
            om,
            m,
        ))
        .await
        {
            tracing::warn!(market_id = om.market_id, error = %e, "agent: market pass failed");
        }
    }
    Ok(())
}

/// One market's step (or one hint's check) with a panic turned into an error. Both
/// parse arbitrary web pages; a parser bug on one page then fails that item for this
/// pass only, and the loop keeps running the finalize, expiry and void cranks every
/// optimistic market depends on. A bare `tokio::spawn` loop would end on the panic,
/// silently, while `/health` stays green.
pub(crate) async fn unwind_safe<F>(work: F) -> anyhow::Result<()>
where
    F: std::future::Future<Output = anyhow::Result<()>>,
{
    use futures_util::FutureExt;
    match std::panic::AssertUnwindSafe(work).catch_unwind().await {
        Ok(result) => result,
        Err(panic) => {
            let msg = panic
                .downcast_ref::<&str>()
                .map(|s| s.to_string())
                .or_else(|| panic.downcast_ref::<String>().cloned())
                .unwrap_or_else(|| "unknown panic".into());
            Err(anyhow::anyhow!("panicked: {msg}"))
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn step_one(
    db: &crate::db::Db,
    gateway: &RpcGateway,
    registry: &FeedRegistry,
    key: &SigningKey,
    params: &AgentParams,
    research: &Research,
    backoff: &Backoff,
    dispute_timeout_secs: i64,
    om: &OptimisticMarket,
    m: MarketState,
) -> anyhow::Result<()> {
    if m.is_final() {
        return Ok(()); // the indexer mirrors it
    }
    let live = if m.proposal_live {
        gateway
            .get_proposal(om.market_id, m.proposal_round.saturating_sub(1))
            .await?
    } else {
        None
    };
    let now = now_ts();
    if let Some(p) = live.as_ref().filter(|p| p.status == PROPOSAL_DISPUTED) {
        let level = rules::alarm_level(p.disputed_at, now);
        if store::raise_alarm(db, om.db_id, p.round, level).await? {
            tracing::warn!(
                market_id = om.market_id,
                hours = level,
                "dispute alarm: no decision yet"
            );
        }
    }
    let hold = rules::hold_secs(&om.kind);
    let keeper = gateway.keeper_pubkey();
    match rules::next_step(
        &m,
        live.as_ref(),
        dispute_timeout_secs,
        hold,
        params.grace_secs,
        now,
    ) {
        // A free form market still trading: a freshly checked hint triggers an early
        // judgment, which proposes only with independent corroboration (AC-21).
        Step::Idle
            if om.kind == "free_form"
                && m.status == MARKET_OPEN
                && !m.proposal_live
                && now < m.resolve_at =>
        {
            if !judge::fresh_hint(db, om.db_id).await? {
                return Ok(());
            }
            match judge::finding(db, research, om, m.resolve_at, m.opened_ts, true).await? {
                Finding::Ready {
                    outcome,
                    value,
                    used,
                    counts,
                } => {
                    halt(gateway, om.market_id, &m).await?;
                    let m = gateway.get_market(om.market_id).await?;
                    propose(
                        db, gateway, key, params, om, &m, outcome, value, &used, counts, true,
                    )
                    .await
                    .map(|_| ())
                }
                _ => Ok(()),
            }
        }
        Step::Idle => Ok(()),
        Step::Finalize => {
            let p = live.expect("a finalize step has its proposal");
            let sig = gateway
                .submit(vec![finalize_proposal_ix(
                    &keeper,
                    om.market_id,
                    p.round,
                    &p.proposer,
                )])
                .await?;
            tracing::info!(
                market_id = om.market_id,
                round = p.round,
                sig,
                "proposal finalized"
            );
            Ok(())
        }
        Step::Expire => {
            let p = live.expect("an expire step has its proposal");
            let disputer_usdc = associated_token(&p.disputer, &params.usdc_mint);
            let sig = gateway
                .submit(vec![expire_dispute_ix(
                    &keeper,
                    om.market_id,
                    p.round,
                    &p.proposer,
                    disputer_usdc,
                )])
                .await?;
            tracing::warn!(
                market_id = om.market_id,
                round = p.round,
                sig,
                "dispute expired: the market voids"
            );
            Ok(())
        }
        Step::Void => {
            let sig = gateway
                .submit(vec![void_market_ix(
                    &keeper,
                    om.market_id,
                    VOID_NON_RESOLVABLE,
                )])
                .await?;
            tracing::warn!(
                market_id = om.market_id,
                sig,
                "no proposal within the grace: voided as non resolvable"
            );
            Ok(())
        }
        Step::Propose if !backoff.due(om.market_id, now) => Ok(()),
        Step::Propose => match find(db, registry, params, research, om, &m, now).await? {
            Finding::Ready {
                outcome,
                value,
                used,
                counts,
            } => {
                backoff.cleared(om.market_id);
                propose(
                    db, gateway, key, params, om, &m, outcome, value, &used, counts, false,
                )
                .await
                .map(|_| ())
            }
            Finding::NotYet(why) => {
                backoff.failed(om.market_id, now, rules::check_every_secs(&om.kind));
                store::record_not_yet(db, om.db_id, &why).await?;
                if rules::half_grace_passed(&m, hold, params.grace_secs, now) {
                    store::escalate_once(db, om.db_id, "no evidence at half the grace").await?;
                }
                Ok(())
            }
            Finding::Disagree(why) => {
                backoff.failed(om.market_id, now, rules::check_every_secs(&om.kind));
                store::record_disagreement(db, om.db_id, &why).await?;
                tracing::warn!(
                    market_id = om.market_id,
                    why,
                    "sources disagree: escalated to the admin"
                );
                Ok(())
            }
        },
    }
}

/// The value of a data kind, computed by code from its named source (AC-20).
async fn find(
    db: &crate::db::Db,
    registry: &FeedRegistry,
    params: &AgentParams,
    research: &Research,
    om: &OptimisticMarket,
    m: &MarketState,
    now: i64,
) -> anyhow::Result<Finding> {
    match om.kind.as_str() {
        "truth_posts" => return truth::finding(db, om, false).await,
        "mention_count" => {
            return mentions::finding(db, research, om, m.resolve_at, params.grace_secs, now).await
        }
        "free_form" => {
            return judge::finding(db, research, om, m.resolve_at, m.opened_ts, false).await
        }
        _ => {}
    }
    let Some(binding) = om
        .binding
        .as_ref()
        .filter(|b| registry.get(&b.source_id).is_some())
    else {
        return Ok(Finding::NotYet(format!(
            "no resolver for a {} market yet",
            om.kind
        )));
    };
    match oracle::resolve(registry, binding, params.samples).await {
        Ok(r) => {
            let snapshot = json!({ "source": binding.source_id, "query": binding.query, "value": r.value, "observed_at": r.observed_at });
            let row =
                evidence::store_reading(db, om.db_id, &binding.source_id, &snapshot, r.observed_at)
                    .await?;
            Ok(Finding::Ready {
                outcome: r.outcome,
                value: r.value,
                used: vec![row],
                counts: snapshot,
            })
        }
        // Nothing happened by the deadline: a by_date yes/no market resolves No (AC-2),
        // once the record stayed absent past the sources' publishing lag.
        Err(oracle::OracleError::Feed(FeedError::NoData))
            if rules::absent_means_no(&om.kind, binding) =>
        {
            if now < m.resolve_at + rules::hold_secs(&om.kind) + rules::ABSENT_SLACK_SECS {
                return Ok(Finding::NotYet(format!(
                    "{} has no record yet; No once it stays absent",
                    binding.source_id
                )));
            }
            let snapshot = json!({ "source": binding.source_id, "query": binding.query, "value": 0, "absent": true, "observed_at": now });
            let row =
                evidence::store_reading(db, om.db_id, &binding.source_id, &snapshot, now).await?;
            Ok(Finding::Ready {
                outcome: 1,
                value: 0,
                used: vec![row],
                counts: snapshot,
            })
        }
        // Sources that must agree do not (spec 0019 AC-19): the admin's queue.
        Err(oracle::OracleError::Feed(FeedError::Disagree(why))) => Ok(Finding::Disagree(why)),
        Err(e) => Ok(Finding::NotYet(format!(
            "{} cannot answer yet: {e}",
            binding.source_id
        ))),
    }
}

/// Halt a market that is still open (the halt never waits on the proposal, AC-13).
pub async fn halt(gateway: &RpcGateway, market_id: u64, m: &MarketState) -> anyhow::Result<()> {
    if m.status != MARKET_OPEN {
        return Ok(());
    }
    let sig = gateway
        .submit(vec![suspend_market_ix(
            &gateway.keeper_pubkey(),
            market_id,
            HOLD_EARLY,
        )])
        .await?;
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if let Ok(now) = gateway.get_market(market_id).await {
            if now.status != MARKET_OPEN {
                tracing::info!(market_id, sig, "trading halted: the outcome is known");
                return Ok(());
            }
        }
    }
    anyhow::bail!("the halt of market {market_id} was sent ({sig}) but is not confirmed yet")
}

/// Record the run, sign GEVPROP1 with the oracle key, send the attestation with
/// `propose_outcome`, and mirror the confirmed proposal with its run and evidence.
#[allow(clippy::too_many_arguments)]
pub async fn propose(
    db: &crate::db::Db,
    gateway: &RpcGateway,
    key: &SigningKey,
    params: &AgentParams,
    om: &OptimisticMarket,
    m: &MarketState,
    outcome: u8,
    value: i64,
    used: &[UsedRow],
    counts: serde_json::Value,
    early: bool,
) -> anyhow::Result<String> {
    let ids: Vec<i64> = used.iter().map(|u| u.id).collect();
    let digests: Vec<[u8; 32]> = used.iter().map(|u| u.digest).collect();
    let hash = bundle_hash(&digests);
    let run_id = store::record_run(
        db,
        om.db_id,
        &Run {
            kind: if early { "early_check" } else { "propose" },
            verdict: "propose",
            reason: None,
            outcome: Some(outcome),
            value: Some(value),
            evidence_ids: &ids,
            counts,
        },
    )
    .await?;
    let round = m.proposal_round;
    let market = market_pda(om.market_id);
    let att = sign_proposal(
        key,
        &params.program_id,
        &market.to_bytes(),
        round,
        outcome,
        value,
        &hash,
    );
    let keeper = gateway.keeper_pubkey();
    let sig = gateway
        .submit(vec![
            attestation_ix(&att),
            propose_outcome_ix(
                &keeper,
                &params.usdc_mint,
                om.market_id,
                round,
                outcome,
                value,
                hash,
                early,
            ),
        ])
        .await?;
    let Some(p) = await_proposal(gateway, om.market_id, round).await else {
        anyhow::bail!("propose_outcome sent ({sig}) but the proposal is not readable yet");
    };
    let proposal_id = store::upsert_proposal(
        db,
        om.db_id,
        &proposal_pda(&market, round).to_string(),
        &p,
        run_id,
        &sig,
    )
    .await?;
    evidence::link_to_proposal(db, proposal_id, &ids).await?;
    tracing::info!(
        market_id = om.market_id,
        round,
        outcome,
        value,
        early,
        bond = p.bond,
        sig,
        "proposed"
    );
    Ok(sig)
}

async fn await_proposal(gateway: &RpcGateway, market_id: u64, round: u32) -> Option<ProposalState> {
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if let Ok(Some(p)) = gateway.get_proposal(market_id, round).await {
            return Some(p);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_associated_token_account_matches_spl_token() {
        // getAssociatedTokenAddressSync(wSOL mint, 1111...2) from @solana/spl-token.
        let owner = Pubkey::from_str_const("11111111111111111111111111111112");
        let mint = Pubkey::from_str_const("So11111111111111111111111111111111111111112");
        assert_eq!(
            associated_token(&owner, &mint).to_string(),
            "5os4kc32895qa1smTDGsAVXRiisXRo4UJWauUePnas1u"
        );
    }

    #[tokio::test]
    async fn a_panicking_step_is_an_error_and_the_next_step_still_runs() {
        let mut results = Vec::new();
        for i in 0..3 {
            results.push(
                unwind_safe(async move {
                    match i {
                        1 => panic!("boom {i}"),
                        2 => anyhow::bail!("plain error"),
                        _ => Ok(()),
                    }
                })
                .await,
            );
        }
        assert!(results[0].is_ok());
        assert_eq!(
            results[1].as_ref().unwrap_err().to_string(),
            "panicked: boom 1"
        );
        assert_eq!(results[2].as_ref().unwrap_err().to_string(), "plain error");
        // A static message panics with a &str payload.
        let r = unwind_safe(async { panic!("static") }).await;
        assert_eq!(r.unwrap_err().to_string(), "panicked: static");
    }
}
