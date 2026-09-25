//! The admin's chain actions on optimistic markets (spec 0017 AC-17, AC-19, AC-23),
//! signed with the admin key through its own gateway: decide a dispute, propose from
//! the escalation queue (with the oracle's GEVPROP1 co signature, like the agent), and
//! the takedown, which voids on chain and returns any live bonds in the same
//! instruction. Each waits until the chain shows the effect.
use std::time::Duration;

use ed25519_dalek::SigningKey;
use market::constants::{
    DECISION_OVERTURNED, DECISION_UPHELD, DECISION_VOID, MODE_OPTIMISTIC, PROPOSAL_DISPUTED,
    VOID_ADMIN,
};
use serde_json::json;

use super::evidence::store_admin_note;
use super::store::optimistic_market;
use super::{associated_token, now_ts, propose, AgentParams};
use crate::chain::accounts::{MarketState, ProposalState};
use crate::chain::gateway::{RpcGateway, SolanaGateway};
use crate::chain::program::{decide_dispute_ix, void_market_ix};
use crate::db::Db;

#[derive(Debug, thiserror::Error)]
pub enum AdminError {
    /// The request does not fit the market's state (409 for the caller).
    #[error("{0}")]
    Refused(String),
    #[error(transparent)]
    Other(#[from] anyhow::Error),
}

fn refused(why: impl Into<String>) -> AdminError {
    AdminError::Refused(why.into())
}

/// The market and its live proposal, when there is one.
async fn read(
    gw: &RpcGateway,
    market_id: u64,
) -> Result<(MarketState, Option<ProposalState>), AdminError> {
    let m = gw
        .get_market(market_id)
        .await
        .map_err(|e| refused(format!("cannot read market {market_id}: {e}")))?;
    let live = if m.proposal_live {
        gw.get_proposal(market_id, m.proposal_round.saturating_sub(1))
            .await
            .map_err(anyhow::Error::from)?
    } else {
        None
    };
    Ok((m, live))
}

/// Wait until the chain no longer shows the live proposal (or the market went final).
async fn await_settled(gw: &RpcGateway, market_id: u64, sig: &str) -> Result<(), AdminError> {
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if let Ok(m) = gw.get_market(market_id).await {
            if !m.proposal_live || m.is_final() {
                return Ok(());
            }
        }
    }
    Err(AdminError::Other(anyhow::anyhow!(
        "sent ({sig}) but not confirmed yet; check the market again shortly"
    )))
}

/// The token account a decision must pay the disputer into: the disputer gets a
/// bond back on every decision except `upheld` (AC-17); an undisputed proposal has none.
pub fn disputer_account(
    p: &ProposalState,
    decision: u8,
    usdc_mint: &anchor_lang::prelude::Pubkey,
) -> Option<anchor_lang::prelude::Pubkey> {
    (p.status == PROPOSAL_DISPUTED && decision != DECISION_UPHELD)
        .then(|| associated_token(&p.disputer, usdc_mint))
}

/// `decide_dispute` (AC-17): 1 upheld, 2 overturned to `outcome`, 3 rejected, 4 void.
pub async fn decide(
    gw: &RpcGateway,
    usdc_mint: &anchor_lang::prelude::Pubkey,
    market_id: u64,
    decision: u8,
    outcome: u8,
) -> Result<String, AdminError> {
    let (m, live) = read(gw, market_id).await?;
    let Some(p) = live else {
        return Err(refused("this market has no live proposal to decide"));
    };
    if decision != DECISION_VOID && p.status != PROPOSAL_DISPUTED {
        return Err(refused(
            "only a disputed proposal can be upheld, overturned or rejected",
        ));
    }
    if decision == DECISION_OVERTURNED && (outcome >= m.outcome_count || outcome == p.outcome) {
        return Err(refused("overturning needs another outcome of this market"));
    }
    if !(1..=4).contains(&decision) {
        return Err(refused(
            "the decision must be 1 upheld, 2 overturned, 3 rejected or 4 void",
        ));
    }
    let admin = gw.keeper_pubkey();
    let ix = decide_dispute_ix(
        &admin,
        market_id,
        p.round,
        &p.proposer,
        disputer_account(&p, decision, usdc_mint),
        decision,
        outcome,
    );
    let sig = gw.submit(vec![ix]).await.map_err(anyhow::Error::from)?;
    await_settled(gw, market_id, &sig).await?;
    tracing::info!(
        market_id,
        round = p.round,
        decision,
        outcome,
        sig,
        "dispute decided by the admin"
    );
    Ok(sig)
}

/// The takedown (AC-19, spec 0015): a live proposal is voided through the decision
/// (its bonds return in the same instruction); otherwise `void_market` with reason 3.
pub async fn takedown(
    gw: &RpcGateway,
    usdc_mint: &anchor_lang::prelude::Pubkey,
    market_id: u64,
) -> Result<String, AdminError> {
    let (m, live) = read(gw, market_id).await?;
    if m.is_final() {
        return Err(refused("this market is already final"));
    }
    if live.is_some() {
        return decide(gw, usdc_mint, market_id, DECISION_VOID, 0).await;
    }
    let sig = gw
        .submit(vec![void_market_ix(
            &gw.keeper_pubkey(),
            market_id,
            VOID_ADMIN,
        )])
        .await
        .map_err(anyhow::Error::from)?;
    for _ in 0..40 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if gw.get_market(market_id).await.is_ok_and(|m| m.is_final()) {
            tracing::warn!(market_id, sig, "market taken down by the admin");
            return Ok(sig);
        }
    }
    Err(AdminError::Other(anyhow::anyhow!(
        "sent ({sig}) but not confirmed yet; check the market again shortly"
    )))
}

/// The admin proposes from the escalation queue (AC-23): the admin signs
/// `propose_outcome`, the engine's oracle key co signs GEVPROP1 over the admin's
/// stated value and the note stored as evidence; the challenge window applies as usual.
#[allow(clippy::too_many_arguments)]
pub async fn propose_as_admin(
    db: &Db,
    gw: &RpcGateway,
    oracle_key: &SigningKey,
    params: &AgentParams,
    market_id: u64,
    outcome: u8,
    value: i64,
    note: &str,
) -> Result<String, AdminError> {
    let (m, _) = read(gw, market_id).await?;
    if m.resolution_mode != MODE_OPTIMISTIC {
        return Err(refused("only an optimistic market takes a proposal"));
    }
    if m.is_final() || m.proposal_live {
        return Err(refused(
            "this market is final or already has a live proposal",
        ));
    }
    if outcome >= m.outcome_count {
        return Err(refused("no such outcome"));
    }
    let note = note.trim();
    if note.len() < 10 {
        return Err(refused(
            "state the evidence in a note of at least 10 characters",
        ));
    }
    let om = optimistic_market(db, market_id)
        .await
        .map_err(anyhow::Error::from)?
        .ok_or_else(|| refused("the market is not in the mirror yet"))?;
    let row = store_admin_note(
        db,
        om.db_id,
        &json!({ "note": note, "outcome": outcome, "value": value, "by": "admin" }),
    )
    .await
    .map_err(anyhow::Error::from)?;
    let early = now_ts() < m.resolve_at;
    Ok(propose(
        db,
        gw,
        oracle_key,
        params,
        &om,
        &m,
        outcome,
        value,
        &[row],
        json!({ "admin": true, "note": note }),
        early,
    )
    .await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use market::constants::{DECISION_REJECTED, PROPOSAL_IN_CHALLENGE};

    fn proposal(status: u8) -> ProposalState {
        ProposalState {
            market: Default::default(),
            round: 0,
            proposer: Default::default(),
            outcome: 0,
            status,
            is_early: false,
            bump: 0,
            observed_value: 0,
            evidence_hash: [0; 32],
            bond: 0,
            proposed_at: 0,
            challenge_ends_at: 0,
            disputer: anchor_lang::prelude::Pubkey::new_unique(),
            dispute_bond: 0,
            reason_hash: [0; 32],
            disputed_at: 0,
            _padding: [0; 32],
        }
    }

    #[test]
    fn the_disputer_is_paid_on_every_decision_but_upheld() {
        let mint = anchor_lang::prelude::Pubkey::new_unique();
        let disputed = proposal(PROPOSAL_DISPUTED);
        assert!(disputer_account(&disputed, DECISION_UPHELD, &mint).is_none());
        for d in [DECISION_OVERTURNED, DECISION_REJECTED, DECISION_VOID] {
            assert_eq!(
                disputer_account(&disputed, d, &mint),
                Some(associated_token(&disputed.disputer, &mint))
            );
        }
        // A takedown of an undisputed proposal has no disputer to pay.
        assert!(disputer_account(&proposal(PROPOSAL_IN_CHALLENGE), DECISION_VOID, &mint).is_none());
    }
}
