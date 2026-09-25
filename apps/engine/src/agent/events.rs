//! Scheduled events (spec 0017 AC-3): a `scheduled_event` market closes
//! `EVENT_CLOSE_BUFFER_SECS` before its event starts. When the start moves earlier the
//! keeper halts trading at once; a known cancellation halts at once; a cancelled
//! event, or one moved past the market's resolve time, ends the market by its cancel
//! rule: `resolve_no` (yes/no markets only) proposes No, `void` voids with reason 6.
//! The event rows are kept current by their sources (fixtures, release calendars) and
//! the admin; this loop only reacts to them.
use std::sync::Arc;
use std::time::Duration;

use ed25519_dalek::SigningKey;
use market::constants::{MARKET_OPEN, VOID_EVENT_CANCELLED};
use serde_json::json;

use super::evidence::store_reading;
use super::store::optimistic_market;
use super::{halt, propose, AgentParams};
use crate::chain::accounts::MarketState;
use crate::chain::gateway::{RpcGateway, SolanaGateway};
use crate::chain::program::void_market_ix;
use crate::db::Db;

/// Trading closes this long before the event starts (AC-3).
pub const EVENT_CLOSE_BUFFER_SECS: i64 = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventStatus {
    Scheduled,
    Live,
    Finished,
    Cancelled,
    Postponed,
}

impl EventStatus {
    pub fn parse(s: &str) -> Self {
        match s {
            "live" => Self::Live,
            "finished" => Self::Finished,
            "cancelled" => Self::Cancelled,
            "postponed" => Self::Postponed,
            _ => Self::Scheduled,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    None,
    /// The start moved before the market's trading close: stop trading now.
    Halt,
    /// Cancelled, or moved past resolve: propose No (outcome index 1).
    ResolveNo,
    /// Cancelled, or moved past resolve, on a `void` rule or a market with more outcomes.
    Void,
}

/// What an event's state asks of its market. `resolve_no` holds only on a yes/no market.
pub fn action(
    status: EventStatus,
    starts_at: i64,
    m: &MarketState,
    cancel_rule_resolve_no: bool,
    now: i64,
) -> Action {
    if m.is_final() || m.proposal_live {
        return Action::None;
    }
    let gone = status == EventStatus::Cancelled || starts_at > m.resolve_at;
    if gone {
        return if cancel_rule_resolve_no && m.outcome_count == 2 {
            Action::ResolveNo
        } else {
            Action::Void
        };
    }
    let open = m.status == MARKET_OPEN && now < m.trading_closes_at;
    if open
        && (starts_at - EVENT_CLOSE_BUFFER_SECS < m.trading_closes_at
            || status == EventStatus::Live)
    {
        return Action::Halt;
    }
    Action::None
}

struct EventMarket {
    market_id: u64,
    event_id: i64,
    status: EventStatus,
    starts_at: i64,
    resolve_no: bool,
}

async fn event_markets(db: &Db) -> Result<Vec<EventMarket>, tokio_postgres::Error> {
    let rows = db
        .client()
        .query(
            "SELECT m.market_id::text, e.id, e.status::text, extract(epoch from e.starts_at)::bigint, coalesce(m.cancel_rule = 'resolve_no', false) \
             FROM markets m JOIN scheduled_events e ON e.id = m.scheduled_event_id \
             WHERE m.status IN ('open', 'suspended', 'closed') AND m.market_id IS NOT NULL AND m.resolution_mode = 'optimistic'",
            &[],
        )
        .await?;
    Ok(rows
        .iter()
        .filter_map(|r| {
            Some(EventMarket {
                market_id: r.get::<_, String>(0).parse().ok()?,
                event_id: r.get(1),
                status: EventStatus::parse(&r.get::<_, String>(2)),
                starts_at: r.get(3),
                resolve_no: r.get(4),
            })
        })
        .collect())
}

async fn react(
    db: &Db,
    gw: &RpcGateway,
    key: &SigningKey,
    params: &AgentParams,
    e: &EventMarket,
    now: i64,
) -> anyhow::Result<()> {
    let m = gw.get_market(e.market_id).await?;
    match action(e.status, e.starts_at, &m, e.resolve_no, now) {
        Action::None => Ok(()),
        Action::Halt => {
            halt(gw, e.market_id, &m).await?;
            tracing::warn!(
                market_id = e.market_id,
                event = e.event_id,
                "the event starts earlier: trading halted (AC-3)"
            );
            Ok(())
        }
        Action::Void => {
            halt(gw, e.market_id, &m).await?;
            let sig = gw
                .submit(vec![void_market_ix(
                    &gw.keeper_pubkey(),
                    e.market_id,
                    VOID_EVENT_CANCELLED,
                )])
                .await?;
            tracing::warn!(
                market_id = e.market_id,
                event = e.event_id,
                sig,
                "the event is cancelled or moved past resolve: voided (reason 6)"
            );
            Ok(())
        }
        Action::ResolveNo => {
            halt(gw, e.market_id, &m).await?;
            let Some(om) = optimistic_market(db, e.market_id).await? else {
                return Ok(());
            };
            let m: MarketState = gw.get_market(e.market_id).await?;
            let snapshot = json!({ "scheduled_event": e.event_id, "status": format!("{:?}", e.status), "starts_at": e.starts_at, "checked_at": now });
            let row = store_reading(db, om.db_id, "scheduled_events", &snapshot, now).await?;
            let early = now < m.resolve_at;
            propose(db, gw, key, params, &om, &m, 1, 0, &[row], snapshot, early).await?;
            tracing::warn!(
                market_id = e.market_id,
                event = e.event_id,
                "the event is cancelled: No proposed by the cancel rule"
            );
            Ok(())
        }
    }
}

pub async fn run(
    db: Arc<Db>,
    gw: Arc<RpcGateway>,
    key: SigningKey,
    params: Arc<AgentParams>,
    every: Duration,
) {
    tracing::info!(
        every_secs = every.as_secs(),
        "scheduled event watcher started"
    );
    loop {
        match event_markets(&db).await {
            Ok(list) => {
                let now = chrono::Utc::now().timestamp();
                for e in &list {
                    if let Err(err) = react(&db, &gw, &key, &params, e, now).await {
                        tracing::warn!(market_id = e.market_id, error = %err, "event reaction failed");
                    }
                }
            }
            Err(err) => {
                tracing::warn!(error = %err, "event watcher: cannot read the event markets")
            }
        }
        tokio::time::sleep(every).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain::accounts::market_fixture;
    use market::constants::{MARKET_CLOSED, MODE_OPTIMISTIC};

    const START: i64 = 10_000;

    fn market() -> MarketState {
        let mut m = market_fixture(1, MARKET_OPEN, START + 3_600);
        m.resolution_mode = MODE_OPTIMISTIC;
        m.trading_closes_at = START - EVENT_CLOSE_BUFFER_SECS;
        m.outcome_count = 2;
        m
    }

    #[test]
    fn nothing_happens_while_the_event_keeps_its_time() {
        assert_eq!(
            action(
                EventStatus::Scheduled,
                START,
                &market(),
                true,
                START - 3_600
            ),
            Action::None
        );
    }

    #[test]
    fn an_earlier_start_or_a_live_event_halts_at_once() {
        assert_eq!(
            action(
                EventStatus::Scheduled,
                START - 600,
                &market(),
                true,
                START - 3_600
            ),
            Action::Halt
        );
        assert_eq!(
            action(EventStatus::Live, START, &market(), true, START - 3_600),
            Action::Halt
        );
        // Past the close the chain refuses trades anyway: no halt needed.
        let mut closed = market();
        closed.status = MARKET_CLOSED;
        assert_eq!(
            action(EventStatus::Scheduled, START - 600, &closed, true, START),
            Action::None
        );
    }

    #[test]
    fn a_cancellation_follows_the_cancel_rule_and_resolve_no_needs_two_outcomes() {
        assert_eq!(
            action(EventStatus::Cancelled, START, &market(), true, START - 60),
            Action::ResolveNo
        );
        assert_eq!(
            action(EventStatus::Cancelled, START, &market(), false, START - 60),
            Action::Void
        );
        let mut three = market();
        three.outcome_count = 3;
        assert_eq!(
            action(EventStatus::Cancelled, START, &three, true, START - 60),
            Action::Void
        );
        // Moved past the market's resolve time counts as cancelled.
        assert_eq!(
            action(
                EventStatus::Postponed,
                START + 7_200,
                &market(),
                false,
                START - 60
            ),
            Action::Void
        );
    }

    #[test]
    fn final_markets_and_live_proposals_are_left_alone() {
        let mut m = market();
        m.proposal_live = true;
        assert_eq!(
            action(EventStatus::Cancelled, START, &m, true, START),
            Action::None
        );
    }
}
