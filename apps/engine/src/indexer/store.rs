//! The mirror rows' SQL (spec 0016 data flow child, spec 0018 pools, spec 0017
//! proposals). Every statement is idempotent: event rows are keyed by tx_sig (`on
//! conflict do nothing`), account snapshots by their key plus the read slot
//! (`where coalesce(slot, 0) <= excluded.slot`, later slot wins; equal slots carry
//! identical bytes). The web submit path writes the same rows the same way, so both
//! writers can run first. Exact integers travel as text into numeric columns
//! (`$n::text::numeric`), never through a float.
use std::collections::HashMap;

use anchor_lang::prelude::Pubkey;
use chrono::{DateTime, Utc};

use crate::chain::accounts::decode_market;
use crate::chain::events::{trade_outcome_count, ProgramEvent, Traded};
use crate::chain::gateway::RpcGateway;
use crate::db::{void_reason_label, Db, DbError};
use crate::realtime::bus::Bus;
use crate::realtime::{Channel, Update};

use super::rows::{hold_label, market_row, price_text, status_label, MarketRow};

#[derive(Debug, thiserror::Error)]
pub enum IndexError {
    #[error(transparent)]
    Db(#[from] DbError),
    #[error("postgres: {0}")]
    Pg(#[from] tokio_postgres::Error),
    #[error("rpc: {0}")]
    Rpc(String),
    #[error("market account {0} not found")]
    MarketMissing(String),
}

fn ts(secs: Option<i64>) -> DateTime<Utc> {
    secs.and_then(|s| DateTime::from_timestamp(s, 0))
        .unwrap_or_else(Utc::now)
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// markets.id by market pubkey, for the sweep's position rows.
pub async fn market_db_ids(db: &Db) -> Result<HashMap<String, i64>, IndexError> {
    let rows = db
        .client()
        .query(
            "SELECT market_pubkey, id FROM markets WHERE market_pubkey IS NOT NULL",
            &[],
        )
        .await?;
    Ok(rows
        .into_iter()
        .map(|r| (r.get::<_, String>(0), r.get::<_, i64>(1)))
        .collect())
}

/// Upsert a market snapshot and its outcome rows; returns the markets.id.
pub async fn upsert_market(db: &Db, r: &MarketRow, slot: u64) -> Result<i64, IndexError> {
    let c = db.client();
    let slot_i = slot as i64;
    let final_at = r.finalized_ts.map(|t| ts(Some(t)));
    let resolved_at = if r.status == "resolved" {
        final_at
    } else {
        None
    };
    let voided_at = if r.status == "voided" { final_at } else { None };
    let st = r.settlement.as_ref();
    // Resolve and void are final on chain: a snapshot read before them (a sweep racing
    // the event, a lagging RPC node) never turns the row back to open.
    c.execute(
        "INSERT INTO markets (market_pubkey, market_id, question, status, hold_kind, resolution_mode, outcome_count, winning_outcome_index, pricing_kind, \
                              pool_amount, bonus_amount, seed_shares, seed_cost, cost_basis_total, \
                              payout_mode, win_pot, win_divisor, refund_pot, refund_divisor, seed_due, \
                              creator_pubkey, latitude, longitude, resolve_at, trading_closes_at, opened_at, resolved_at, voided_at, slot, chain_synced_at) \
         VALUES ($1, $2::text::numeric, '', $3::text::market_status, $4::text::market_hold_kind, $5::text::resolution_mode, $6, $7, 'dpm', \
                 $8::text::numeric, $9::text::numeric, $10::text::numeric, $11::text::numeric, $12::text::numeric, \
                 $13, $14::text::numeric, $15::text::numeric, $16::text::numeric, $17::text::numeric, $18::text::numeric, \
                 $19, $20::float8, $21::float8, to_timestamp($22::float8), to_timestamp($23::float8), to_timestamp($24::float8), $25, $26, $27, now()) \
         ON CONFLICT (market_pubkey) DO UPDATE SET \
           status = EXCLUDED.status, hold_kind = EXCLUDED.hold_kind, resolution_mode = EXCLUDED.resolution_mode, \
           outcome_count = EXCLUDED.outcome_count, winning_outcome_index = EXCLUDED.winning_outcome_index, \
           pool_amount = EXCLUDED.pool_amount, bonus_amount = EXCLUDED.bonus_amount, seed_shares = EXCLUDED.seed_shares, \
           seed_cost = EXCLUDED.seed_cost, cost_basis_total = EXCLUDED.cost_basis_total, \
           payout_mode = COALESCE(EXCLUDED.payout_mode, markets.payout_mode), win_pot = COALESCE(EXCLUDED.win_pot, markets.win_pot), \
           win_divisor = COALESCE(EXCLUDED.win_divisor, markets.win_divisor), refund_pot = COALESCE(EXCLUDED.refund_pot, markets.refund_pot), \
           refund_divisor = COALESCE(EXCLUDED.refund_divisor, markets.refund_divisor), seed_due = COALESCE(EXCLUDED.seed_due, markets.seed_due), \
           creator_pubkey = EXCLUDED.creator_pubkey, \
           latitude = COALESCE(EXCLUDED.latitude, markets.latitude), longitude = COALESCE(EXCLUDED.longitude, markets.longitude), \
           resolve_at = EXCLUDED.resolve_at, trading_closes_at = EXCLUDED.trading_closes_at, opened_at = EXCLUDED.opened_at, \
           resolved_at = COALESCE(markets.resolved_at, EXCLUDED.resolved_at), voided_at = COALESCE(markets.voided_at, EXCLUDED.voided_at), \
           slot = EXCLUDED.slot, chain_synced_at = now() \
         WHERE COALESCE(markets.slot, 0) <= EXCLUDED.slot \
           AND (markets.status NOT IN ('resolved', 'voided') OR EXCLUDED.status IN ('resolved', 'voided'))",
        &[
            &r.pubkey, &r.market_id, &r.status, &r.hold_kind, &r.resolution_mode, &r.outcome_count, &r.winning_outcome,
            &r.pool_amount, &r.bonus_amount, &r.seed_shares, &r.seed_cost, &r.cost_basis_total,
            &st.map(|s| s.payout_mode), &st.map(|s| s.win_pot.clone()), &st.map(|s| s.win_divisor.clone()),
            &st.map(|s| s.refund_pot.clone()), &st.map(|s| s.refund_divisor.clone()), &st.map(|s| s.seed_due.clone()),
            &r.creator, &r.latitude, &r.longitude,
            &(r.resolve_at as f64), &(r.trading_closes_at as f64), &(r.opened_ts as f64), &resolved_at, &voided_at, &slot_i,
        ],
    )
    .await?;
    let id: i64 = c
        .query_one(
            "SELECT id FROM markets WHERE market_pubkey = $1",
            &[&r.pubkey],
        )
        .await?
        .get(0);
    for o in &r.outcomes {
        upsert_outcome(db, id, o.index, &o.price, &o.shares_out, slot).await?;
    }
    Ok(id)
}

/// One outcome's chance and q at a slot (later slot wins).
async fn upsert_outcome(
    db: &Db,
    market_db_id: i64,
    index: i16,
    price: &str,
    q: &str,
    slot: u64,
) -> Result<(), IndexError> {
    db.client()
        .execute(
            "INSERT INTO market_outcomes (market_id, outcome_index, label, current_price, shares_out, slot) \
             VALUES ($1, $2, $3, $4::text::numeric, $5::text::numeric, $6) \
             ON CONFLICT (market_id, outcome_index) DO UPDATE SET \
               current_price = EXCLUDED.current_price, shares_out = EXCLUDED.shares_out, slot = EXCLUDED.slot \
             WHERE COALESCE(market_outcomes.slot, 0) <= EXCLUDED.slot",
            &[&market_db_id, &index, &format!("Outcome {}", index + 1), &price, &q, &(slot as i64)],
        )
        .await?;
    Ok(())
}

/// The pool after a trade (spec 0018 AC-5): every outcome's chance and q, and the
/// pot's two parts, from the Traded event at its slot.
pub async fn apply_trade_snapshot(
    db: &Db,
    market_db_id: i64,
    t: &Traded,
    slot: u64,
) -> Result<(), IndexError> {
    let n = trade_outcome_count(t);
    for i in 0..n {
        upsert_outcome(
            db,
            market_db_id,
            i as i16,
            &price_text(t.prices_bps_after[i]),
            &t.q_after[i].to_string(),
            slot,
        )
        .await?;
    }
    db.client()
        .execute(
            "UPDATE markets SET pool_amount = $2::text::numeric, bonus_amount = $3::text::numeric, slot = $4 \
             WHERE id = $1 AND COALESCE(slot, 0) <= $4",
            &[&market_db_id, &t.pool_amount_after.to_string(), &t.bonus_amount_after.to_string(), &(slot as i64)],
        )
        .await?;
    Ok(())
}

pub async fn upsert_position(
    db: &Db,
    market_db_id: i64,
    wallet: &str,
    index: i16,
    shares: u64,
    cost_basis: u64,
    slot: u64,
) -> Result<(), IndexError> {
    db.client()
        .execute(
            "INSERT INTO positions (market_id, wallet_pubkey, outcome_index, shares, cost_basis, slot, updated_at) \
             VALUES ($1, $2, $3, $4::text::numeric, $5::text::numeric, $6, now()) \
             ON CONFLICT (market_id, wallet_pubkey, outcome_index) DO UPDATE SET \
               shares = EXCLUDED.shares, cost_basis = EXCLUDED.cost_basis, slot = EXCLUDED.slot, updated_at = now() \
             WHERE COALESCE(positions.slot, 0) <= EXCLUDED.slot",
            &[&market_db_id, &wallet, &index, &shares.to_string(), &cost_basis.to_string(), &(slot as i64)],
        )
        .await?;
    Ok(())
}

/// A claim closed the position account: its snapshot becomes zero at this slot.
pub async fn zero_positions(
    db: &Db,
    market_db_id: i64,
    wallet: &str,
    slot: u64,
) -> Result<(), IndexError> {
    db.client()
        .execute(
            "UPDATE positions SET shares = 0, cost_basis = 0, slot = $3, updated_at = now() \
             WHERE market_id = $1 AND wallet_pubkey = $2 AND COALESCE(slot, 0) <= $3",
            &[&market_db_id, &wallet, &(slot as i64)],
        )
        .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn upsert_session(
    db: &Db,
    session: &str,
    wallet: &str,
    expires_ts: i64,
    max_spend: u64,
    spent: u64,
    lamports: Option<i64>,
    created_sig: Option<&str>,
    slot: u64,
) -> Result<(), IndexError> {
    db.client()
        .execute(
            "INSERT INTO sessions (session_pubkey, wallet_pubkey, expires_ts, max_spend_e6, spent_e6, sol_lamports, created_tx_sig, slot, updated_at) \
             VALUES ($1, $2, $3, $4::text::numeric, $5::text::numeric, $6, $7, $8, now()) \
             ON CONFLICT (session_pubkey) DO UPDATE SET \
               wallet_pubkey = EXCLUDED.wallet_pubkey, expires_ts = EXCLUDED.expires_ts, max_spend_e6 = EXCLUDED.max_spend_e6, spent_e6 = EXCLUDED.spent_e6, \
               sol_lamports = COALESCE(EXCLUDED.sol_lamports, sessions.sol_lamports), created_tx_sig = COALESCE(sessions.created_tx_sig, EXCLUDED.created_tx_sig), \
               revoked_at = NULL, slot = EXCLUDED.slot, updated_at = now() \
             WHERE COALESCE(sessions.slot, 0) <= EXCLUDED.slot",
            &[&session, &wallet, &expires_ts, &max_spend.to_string(), &spent.to_string(), &lamports, &created_sig, &(slot as i64)],
        )
        .await?;
    Ok(())
}

pub async fn revoke_session(
    db: &Db,
    session: &str,
    wallet: &str,
    spent: u64,
    at: DateTime<Utc>,
    slot: u64,
) -> Result<(), IndexError> {
    db.client()
        .execute(
            "INSERT INTO sessions (session_pubkey, wallet_pubkey, expires_ts, max_spend_e6, spent_e6, sol_lamports, revoked_at, slot, updated_at) \
             VALUES ($1, $2, 0, 0, $3::text::numeric, 0, $4, $5, now()) \
             ON CONFLICT (session_pubkey) DO UPDATE SET \
               revoked_at = EXCLUDED.revoked_at, spent_e6 = EXCLUDED.spent_e6, sol_lamports = 0, \
               slot = GREATEST(COALESCE(sessions.slot, 0), EXCLUDED.slot), updated_at = now()",
            &[&session, &wallet, &spent.to_string(), &at, &(slot as i64)],
        )
        .await?;
    Ok(())
}

/// Sessions whose account no longer exists are revoked (closed on chain).
pub async fn revoke_missing_sessions(db: &Db, live: &[String]) -> Result<u64, IndexError> {
    Ok(db
        .client()
        .execute(
            "UPDATE sessions SET revoked_at = now(), updated_at = now() WHERE revoked_at IS NULL AND NOT (session_pubkey = ANY($1))",
            &[&live],
        )
        .await?)
}

pub async fn insert_trade(
    db: &Db,
    market_db_id: i64,
    t: &Traded,
    sig: &str,
    slot: u64,
    at: DateTime<Utc>,
) -> Result<(), IndexError> {
    let n = trade_outcome_count(t);
    let prices: Vec<u16> = t.prices_bps_after[..n].to_vec();
    let price = price_text(prices.get(t.outcome as usize).copied().unwrap_or(0));
    let platform = t.reserve_fee + t.treasury_fee;
    db.client()
        .execute(
            "INSERT INTO trades (market_id, wallet_pubkey, outcome_index, side, shares, cost, protocol_fee, creator_fee, pool_fee, cost_basis_removed, price, prices_after, tx_sig, slot, created_at) \
             VALUES ($1, $2, $3, $4::text::trade_side, $5::text::numeric, $6::text::numeric, $7::text::numeric, $8::text::numeric, $9::text::numeric, $10::text::numeric, \
                     $11::text::numeric, $12, $13, $14, $15) \
             ON CONFLICT (tx_sig) DO NOTHING",
            &[
                &market_db_id, &t.owner.to_string(), &(t.outcome as i16), &(if t.kind == 0 { "buy" } else { "sell" }),
                &t.shares.to_string(), &t.amount.to_string(), &platform.to_string(), &t.creator_fee.to_string(), &t.pool_fee.to_string(),
                &t.cost_basis_removed.to_string(), &price, &serde_json::json!(prices), &sig, &(slot as i64), &at,
            ],
        )
        .await?;
    Ok(())
}

/// A claim: a winner's payout into `claims`, a void refund into `refunds` (with the
/// market's void reason); the position snapshot then reads zero.
pub async fn insert_claim(
    db: &Db,
    market_db_id: i64,
    c: &crate::chain::events::Claimed,
    sig: &str,
    slot: u64,
    at: DateTime<Utc>,
) -> Result<(), IndexError> {
    let wallet = c.owner.to_string();
    if c.outcome == 255 {
        db.client()
            .execute(
                "INSERT INTO refunds (market_id, wallet_pubkey, amount, reason, cost_basis, tx_sig, slot, created_at) \
                 VALUES ($1, $2, $3::text::numeric, (SELECT void_reason::refund_reason FROM resolutions WHERE market_id = $1), \
                         $4::text::numeric, $5, $6, $7) ON CONFLICT (tx_sig) DO NOTHING",
                &[&market_db_id, &wallet, &c.payout.to_string(), &c.cost_basis.to_string(), &sig, &(slot as i64), &at],
            )
            .await?;
    } else {
        db.client()
            .execute(
                "INSERT INTO claims (market_id, wallet_pubkey, outcome_index, shares_redeemed, payout_amount, cost_basis, tx_sig, slot, created_at) \
                 VALUES ($1, $2, $3, $4::text::numeric, $5::text::numeric, $6::text::numeric, $7, $8, $9) \
                 ON CONFLICT (tx_sig) DO NOTHING",
                &[&market_db_id, &wallet, &(c.outcome as i16), &c.shares_redeemed.to_string(), &c.payout.to_string(), &c.cost_basis.to_string(), &sig, &(slot as i64), &at],
            )
            .await?;
    }
    zero_positions(db, market_db_id, &wallet, slot).await
}

/// The fixed settlement of a finalized pool (spec 0018 "Claims").
pub struct SettlementUpdate {
    pub payout_mode: i16,
    pub win_pot: u64,
    pub win_divisor: u64,
    pub refund_pot: u64,
    pub refund_divisor: u64,
    pub seed_due: u64,
}

/// Mark a market final (resolved or voided) with its settlement; final wins over any snapshot.
pub async fn set_market_final(
    db: &Db,
    market_db_id: i64,
    status: &str,
    winning: Option<i16>,
    st: &SettlementUpdate,
    at: DateTime<Utc>,
) -> Result<(), IndexError> {
    let sql = if status == "resolved" {
        "UPDATE markets SET status = 'resolved', winning_outcome_index = $2, resolved_at = COALESCE(resolved_at, $3), hold_kind = NULL, \
           payout_mode = $4, win_pot = $5::text::numeric, win_divisor = $6::text::numeric, refund_pot = $7::text::numeric, \
           refund_divisor = $8::text::numeric, seed_due = $9::text::numeric WHERE id = $1"
    } else {
        "UPDATE markets SET status = 'voided', winning_outcome_index = $2, voided_at = COALESCE(voided_at, $3), hold_kind = NULL, \
           payout_mode = $4, win_pot = $5::text::numeric, win_divisor = $6::text::numeric, refund_pot = $7::text::numeric, \
           refund_divisor = $8::text::numeric, seed_due = $9::text::numeric WHERE id = $1"
    };
    db.client()
        .execute(
            sql,
            &[
                &market_db_id,
                &winning,
                &at,
                &st.payout_mode,
                &st.win_pot.to_string(),
                &st.win_divisor.to_string(),
                &st.refund_pot.to_string(),
                &st.refund_divisor.to_string(),
                &st.seed_due.to_string(),
            ],
        )
        .await?;
    Ok(())
}

/// A halt, a reopening or a rejected proposal's return: status and hold kind at a slot.
pub async fn set_market_hold(
    db: &Db,
    market_db_id: i64,
    status: u8,
    hold_kind: u8,
    slot: u64,
) -> Result<(), IndexError> {
    db.client()
        .execute(
            "UPDATE markets SET status = $2::text::market_status, hold_kind = $3::text::market_hold_kind, slot = $4 \
             WHERE id = $1 AND COALESCE(slot, 0) <= $4 AND status NOT IN ('resolved', 'voided')",
            &[&market_db_id, &status_label(status), &hold_label(hold_kind), &(slot as i64)],
        )
        .await?;
    Ok(())
}

/// The resolutions row of a finalized market, from the chain event: the outcome
/// and observed value (or the void reason), how it resolved, and the proposal an
/// optimistic market resolved through. The keeper writes the same row for a direct
/// resolve it sent; whichever lands first, the other only fills gaps.
#[allow(clippy::too_many_arguments)]
pub async fn record_final(
    db: &Db,
    market_db_id: i64,
    winning: Option<i16>,
    observed_value: Option<i64>,
    void_reason: Option<u8>,
    path: Option<&str>,
    sig: &str,
    at: DateTime<Utc>,
) -> Result<(), IndexError> {
    db.client()
        .execute(
            "INSERT INTO resolutions (market_id, winning_outcome_index, observed_value, void_reason, path, proposal_id, resolved_at, tx_sig) \
             VALUES ($1, $2, $3::float8, $4, $5::text::resolution_path, \
                     (SELECT id FROM market_proposals WHERE market_id = $1 ORDER BY round DESC LIMIT 1), $6, $7) \
             ON CONFLICT (market_id) DO UPDATE SET winning_outcome_index = EXCLUDED.winning_outcome_index, \
               observed_value = COALESCE(EXCLUDED.observed_value, resolutions.observed_value), \
               void_reason = COALESCE(EXCLUDED.void_reason, resolutions.void_reason), path = COALESCE(EXCLUDED.path, resolutions.path), \
               proposal_id = COALESCE(resolutions.proposal_id, EXCLUDED.proposal_id), resolved_at = EXCLUDED.resolved_at, \
               tx_sig = COALESCE(resolutions.tx_sig, EXCLUDED.tx_sig)",
            &[&market_db_id, &winning, &observed_value.map(|v| v as f64), &void_reason.map(void_reason_label), &path, &at, &sig],
        )
        .await?;
    Ok(())
}

pub async fn get_cursor(db: &Db, name: &str) -> Result<Option<u64>, IndexError> {
    let row = db
        .client()
        .query_opt(
            "SELECT last_slot FROM sync_cursors WHERE name = $1",
            &[&name],
        )
        .await?;
    Ok(row
        .and_then(|r| r.get::<_, Option<i64>>(0))
        .map(|s| s as u64))
}

/// Queue signatures for the backlog drain (idempotent).
pub async fn backlog_queue(db: &Db, sigs: &[String], kind: &str) -> Result<u64, IndexError> {
    if sigs.is_empty() {
        return Ok(0);
    }
    Ok(db
        .client()
        .execute(
            "INSERT INTO mirror_backlog (tx_sig, kind) SELECT s, $2 FROM unnest($1::text[]) AS t(s) ON CONFLICT (tx_sig) DO NOTHING",
            &[&sigs, &kind],
        )
        .await?)
}

pub async fn set_cursor(db: &Db, name: &str, slot: u64) -> Result<(), IndexError> {
    db.client()
        .execute(
            "INSERT INTO sync_cursors (name, last_slot, updated_at) VALUES ($1, $2, now()) \
             ON CONFLICT (name) DO UPDATE SET last_slot = EXCLUDED.last_slot, updated_at = now()",
            &[&name, &(slot as i64)],
        )
        .await?;
    Ok(())
}

// --- mirror_backlog -------------------------------------------------------------

pub async fn backlog_rows(db: &Db, limit: i64) -> Result<Vec<(String, i32)>, IndexError> {
    let rows = db
        .client()
        .query("SELECT tx_sig, attempts FROM mirror_backlog WHERE attempts < 100 ORDER BY first_seen_at LIMIT $1", &[&limit])
        .await?;
    Ok(rows.into_iter().map(|r| (r.get(0), r.get(1))).collect())
}

pub async fn backlog_done(db: &Db, sig: &str) -> Result<(), IndexError> {
    db.client()
        .execute("DELETE FROM mirror_backlog WHERE tx_sig = $1", &[&sig])
        .await?;
    Ok(())
}

pub async fn backlog_failed(db: &Db, sig: &str, error: &str) -> Result<(), IndexError> {
    let short: String = error.chars().take(500).collect();
    db.client()
        .execute(
            "UPDATE mirror_backlog SET attempts = attempts + 1, last_error = $2 WHERE tx_sig = $1",
            &[&sig, &short],
        )
        .await?;
    Ok(())
}

// --- proposals and disputes (spec 0017) ---------------------------------------------

/// Where a decision leaves the proposal (spec 0017 decisions 1..4).
pub fn decided_status(decision: u8) -> &'static str {
    match decision {
        1 => "finalized",
        2 => "overturned",
        3 => "rejected",
        _ => "voided",
    }
}

/// The dispute's decision label for a decision code.
pub fn decision_label(decision: u8) -> &'static str {
    match decision {
        1 => "upheld",
        2 => "overturned",
        3 => "rejected",
        _ => "voided",
    }
}

/// The loser's half that goes to the reserve (both bonds are equal): none on a void.
pub fn protocol_cut(decision: u8, bond: u64) -> u64 {
    if decision == 4 {
        0
    } else {
        bond - bond / 2
    }
}

async fn proposal_bond(db: &Db, market_db_id: i64, round: u32) -> Result<u64, IndexError> {
    let row = db
        .client()
        .query_opt(
            "SELECT bond_amount::text FROM market_proposals WHERE market_id = $1 AND round = $2",
            &[&market_db_id, &(round as i32)],
        )
        .await?;
    Ok(row
        .and_then(|r| r.get::<_, Option<String>>(0))
        .and_then(|s| s.parse().ok())
        .unwrap_or(0))
}

// --- events -> rows -------------------------------------------------------------

/// The markets.id for a market pubkey; a missing row is created from the account
/// (the indexer may read accounts; the submit path may not).
async fn market_id_for(
    db: &Db,
    gw: &RpcGateway,
    market: &Pubkey,
    cache: &mut HashMap<String, i64>,
) -> Result<i64, IndexError> {
    let key = market.to_string();
    if let Some(id) = cache.get(&key) {
        return Ok(*id);
    }
    let found = db
        .client()
        .query("SELECT id FROM markets WHERE market_pubkey = $1", &[&key])
        .await?;
    let id = if let Some(r) = found.first() {
        r.get::<_, i64>(0)
    } else {
        let (slot, raw) = gw
            .account_at(market)
            .await
            .map_err(|e| IndexError::Rpc(e.to_string()))?
            .ok_or_else(|| IndexError::MarketMissing(key.clone()))?;
        let m = decode_market(&raw.data).map_err(|e| IndexError::Rpc(e.to_string()))?;
        upsert_market(db, &market_row(market, &m), slot).await?
    };
    cache.insert(key, id);
    Ok(id)
}

/// The numeric market id (the channel key) of a markets row.
async fn numeric_market_id(db: &Db, db_id: i64) -> Option<u64> {
    let row = db
        .client()
        .query_opt(
            "SELECT market_id::text FROM markets WHERE id = $1",
            &[&db_id],
        )
        .await
        .ok()??;
    row.get::<_, Option<String>>(0)?.parse().ok()
}

/// Tell the fan out about a trade (spec 0012): the trade as an event, the market's
/// odds as state (version = the finalized slot), the wallet's portfolio as a change
/// marker the web refetches on. Best effort; never fails the mirror.
async fn publish_trade(bus: &Bus, market_id: u64, t: &Traded, sig: &str, slot: u64) {
    let n = trade_outcome_count(t);
    let prices: Vec<u16> = t.prices_bps_after[..n].to_vec();
    let q: Vec<String> = t.q_after[..n].iter().map(|v| v.to_string()).collect();
    let wallet = t.owner.to_string();
    let trade = serde_json::json!({
        "market_id": market_id, "wallet": wallet, "outcome": t.outcome, "side": if t.kind == 0 { "buy" } else { "sell" },
        "shares": t.shares.to_string(), "amount": t.amount.to_string(), "prices_bps": prices, "tx_sig": sig, "slot": slot,
    });
    bus.publish(Update {
        channel: Channel::Trades(market_id),
        seq: slot,
        payload: trade.to_string(),
    })
    .await;
    bus.publish(Update {
        channel: Channel::MarketOdds(market_id),
        seq: slot,
        payload: serde_json::json!({
            "market_id": market_id, "prices_bps": prices, "q": q,
            "pool_amount": t.pool_amount_after.to_string(), "bonus_amount": t.bonus_amount_after.to_string(),
        })
        .to_string(),
    })
    .await;
    publish_portfolio(bus, &wallet, sig, slot).await;
}

async fn publish_portfolio(bus: &Bus, wallet: &str, sig: &str, slot: u64) {
    bus.publish(Update {
        channel: Channel::UserPortfolio(wallet.to_string()),
        seq: slot,
        payload: serde_json::json!({ "wallet": wallet, "tx_sig": sig, "slot": slot }).to_string(),
    })
    .await;
}

/// A lifecycle event for the market panel's status block (spec 0017 AC-22).
async fn publish_lifecycle(
    bus: Option<&Bus>,
    db: &Db,
    market_db_id: i64,
    slot: u64,
    payload: serde_json::Value,
) {
    let Some(bus) = bus else { return };
    if let Some(mid) = numeric_market_id(db, market_db_id).await {
        bus.publish(Update {
            channel: Channel::Lifecycle(mid),
            seq: slot,
            payload: payload.to_string(),
        })
        .await;
    }
}

/// An exit order ended: executed (with its payout) or cancelled.
#[allow(clippy::too_many_arguments)]
async fn close_exit_order(
    db: &Db,
    market_id: i64,
    wallet: &str,
    outcome: u8,
    direction: u8,
    status: &str,
    payout: Option<u64>,
    sig: &str,
    slot: u64,
) -> Result<(), IndexError> {
    db.client()
        .execute(
            "UPDATE exit_orders SET status = $5, payout = $6::text::numeric, tx_sig = $7, slot = $8, updated_at = now() \
             WHERE market_id = $1 AND wallet_pubkey = $2 AND outcome_index = $3 AND direction = $4 \
               AND COALESCE(slot, 0) <= $8",
            &[&market_id, &wallet, &(outcome as i16), &(direction as i16), &status,
              &payout.map(|p| p.to_string()), &sig, &(slot as i64)],
        )
        .await?;
    Ok(())
}

/// Write every row a transaction's events produce (idempotent on tx_sig); with a
/// bus, publish the deltas the web's realtime channels carry.
pub async fn apply_events(
    db: &Db,
    gw: &RpcGateway,
    sig: &str,
    slot: u64,
    block_time: Option<i64>,
    events: &[ProgramEvent],
    bus: Option<&Bus>,
) -> Result<(), IndexError> {
    let at = ts(block_time);
    let mut ids: HashMap<String, i64> = HashMap::new();
    for ev in events {
        match ev {
            ProgramEvent::Traded(t) => {
                let id = market_id_for(db, gw, &t.market, &mut ids).await?;
                insert_trade(db, id, t, sig, slot, at).await?;
                upsert_position(
                    db,
                    id,
                    &t.owner.to_string(),
                    t.outcome as i16,
                    t.shares_after,
                    t.cost_basis_after,
                    slot,
                )
                .await?;
                apply_trade_snapshot(db, id, t, slot).await?;
                if let Some(bus) = bus {
                    if let Some(mid) = numeric_market_id(db, id).await {
                        publish_trade(bus, mid, t, sig, slot).await;
                    }
                }
            }
            ProgramEvent::Claimed(c) => {
                let id = market_id_for(db, gw, &c.market, &mut ids).await?;
                insert_claim(db, id, c, sig, slot, at).await?;
                if let Some(bus) = bus {
                    publish_portfolio(bus, &c.owner.to_string(), sig, slot).await;
                }
            }
            ProgramEvent::SessionCreated(s) => {
                upsert_session(
                    db,
                    &s.session_key.to_string(),
                    &s.owner.to_string(),
                    s.expires_ts,
                    s.max_spend_usd,
                    0,
                    None,
                    Some(sig),
                    slot,
                )
                .await?;
            }
            ProgramEvent::SessionRevoked(s) => {
                revoke_session(
                    db,
                    &s.session_key.to_string(),
                    &s.owner.to_string(),
                    s.spent_usd,
                    at,
                    slot,
                )
                .await?;
            }
            ProgramEvent::MarketOpened(o) => {
                // A fresh market: the full snapshot comes from the account read.
                ids.remove(&o.market.to_string());
                market_id_for(db, gw, &o.market, &mut ids).await?;
            }
            ProgramEvent::MarketStatusChanged(s) => {
                let id = market_id_for(db, gw, &s.market, &mut ids).await?;
                set_market_hold(db, id, s.status, s.hold_kind, slot).await?;
                let payload = serde_json::json!({ "event": "status", "status": status_label(s.status), "hold_kind": hold_label(s.hold_kind) });
                publish_lifecycle(bus, db, id, slot, payload).await;
            }
            ProgramEvent::MarketResolved(r) => {
                let id = market_id_for(db, gw, &r.market, &mut ids).await?;
                let st = SettlementUpdate {
                    payout_mode: r.payout_mode as i16,
                    win_pot: r.win_pot,
                    win_divisor: r.win_divisor,
                    refund_pot: r.refund_pot,
                    refund_divisor: r.refund_divisor,
                    seed_due: r.seed_due,
                };
                set_market_final(db, id, "resolved", Some(r.winning_outcome as i16), &st, at)
                    .await?;
                let path = ["direct", "optimistic", "admin"]
                    .get(r.path as usize)
                    .copied();
                record_final(
                    db,
                    id,
                    Some(r.winning_outcome as i16),
                    Some(r.observed_value),
                    None,
                    path,
                    sig,
                    at,
                )
                .await?;
                publish_lifecycle(
                    bus,
                    db,
                    id,
                    slot,
                    serde_json::json!({ "event": "resolved", "outcome": r.winning_outcome }),
                )
                .await;
            }
            ProgramEvent::MarketVoided(v) => {
                let id = market_id_for(db, gw, &v.market, &mut ids).await?;
                let st = SettlementUpdate {
                    payout_mode: 2,
                    win_pot: 0,
                    win_divisor: 0,
                    refund_pot: v.refund_pot,
                    refund_divisor: v.refund_divisor,
                    seed_due: v.seed_due,
                };
                set_market_final(db, id, "voided", None, &st, at).await?;
                record_final(db, id, None, None, Some(v.reason), None, sig, at).await?;
                publish_lifecycle(
                    bus,
                    db,
                    id,
                    slot,
                    serde_json::json!({ "event": "voided", "reason": v.reason }),
                )
                .await;
            }
            ProgramEvent::MarketClosed(_) | ProgramEvent::ReserveFunded(_) => {}
            ProgramEvent::ProposalCreated(p) => {
                let id = market_id_for(db, gw, &p.market, &mut ids).await?;
                db.client()
                    .execute(
                        "INSERT INTO market_proposals (market_id, round, proposal_pubkey, proposer_pubkey, outcome_index, observed_value, \
                                                       evidence_bundle_sha256, bond_amount, proposed_at, challenge_ends_at, is_early, status, tx_sig, slot) \
                         VALUES ($1, $2, $3, $4, $5, $6::text::numeric, $7, $8::text::numeric, to_timestamp($9::float8), to_timestamp($10::float8), $11, 'in_challenge', $12, $13) \
                         ON CONFLICT (market_id, round) DO UPDATE SET proposal_pubkey = EXCLUDED.proposal_pubkey, proposer_pubkey = EXCLUDED.proposer_pubkey, \
                           outcome_index = EXCLUDED.outcome_index, observed_value = EXCLUDED.observed_value, evidence_bundle_sha256 = EXCLUDED.evidence_bundle_sha256, \
                           bond_amount = EXCLUDED.bond_amount, proposed_at = EXCLUDED.proposed_at, challenge_ends_at = EXCLUDED.challenge_ends_at, \
                           is_early = EXCLUDED.is_early, tx_sig = COALESCE(market_proposals.tx_sig, EXCLUDED.tx_sig), slot = EXCLUDED.slot",
                        &[
                            &id, &(p.round as i32), &p.proposal.to_string(), &p.proposer.to_string(), &(p.outcome as i16), &p.observed_value.to_string(),
                            &hex(&p.evidence_hash), &p.bond.to_string(), &(p.proposed_at as f64), &(p.challenge_ends_at as f64), &p.is_early, &sig, &(slot as i64),
                        ],
                    )
                    .await?;
                let payload = serde_json::json!({
                    "event": "proposed", "round": p.round, "outcome": p.outcome, "observed_value": p.observed_value,
                    "challenge_ends_at": p.challenge_ends_at, "bond": p.bond.to_string(), "is_early": p.is_early,
                });
                publish_lifecycle(bus, db, id, slot, payload).await;
            }
            ProgramEvent::ProposalDisputed(d) => {
                let id = market_id_for(db, gw, &d.market, &mut ids).await?;
                let c = db.client();
                c.execute(
                    "UPDATE market_proposals SET status = 'disputed' WHERE market_id = $1 AND round = $2 AND status = 'in_challenge'",
                    &[&id, &(d.round as i32)],
                )
                .await?;
                c.execute(
                    "INSERT INTO market_disputes (proposal_id, disputer_pubkey, bond_amount, reason_sha256, disputed_at, tx_sig, slot) \
                     SELECT p.id, $3, $4::text::numeric, $5, to_timestamp($6::float8), $7, $8 FROM market_proposals p WHERE p.market_id = $1 AND p.round = $2 \
                     ON CONFLICT (proposal_id) DO UPDATE SET disputer_pubkey = EXCLUDED.disputer_pubkey, bond_amount = EXCLUDED.bond_amount, \
                       reason_sha256 = EXCLUDED.reason_sha256, disputed_at = EXCLUDED.disputed_at, \
                       tx_sig = COALESCE(market_disputes.tx_sig, EXCLUDED.tx_sig), slot = EXCLUDED.slot",
                    &[&id, &(d.round as i32), &d.disputer.to_string(), &d.bond.to_string(), &hex(&d.reason_hash), &(d.disputed_at as f64), &sig, &(slot as i64)],
                )
                .await?;
                publish_lifecycle(
                    bus,
                    db,
                    id,
                    slot,
                    serde_json::json!({ "event": "disputed", "round": d.round }),
                )
                .await;
            }
            ProgramEvent::ProposalFinalized(f) => {
                let id = market_id_for(db, gw, &f.market, &mut ids).await?;
                db.client()
                    .execute(
                        "UPDATE market_proposals SET status = 'finalized', finalized_at = to_timestamp($3::float8) WHERE market_id = $1 AND round = $2",
                        &[&id, &(f.round as i32), &(f.timestamp as f64)],
                    )
                    .await?;
            }
            ProgramEvent::DisputeDecided(d) => {
                let id = market_id_for(db, gw, &d.market, &mut ids).await?;
                let bond = proposal_bond(db, id, d.round).await?;
                let cut = protocol_cut(d.decision, bond);
                let c = db.client();
                c.execute(
                    "UPDATE market_proposals SET status = $3::text::proposal_status, finalized_at = to_timestamp($4::float8) WHERE market_id = $1 AND round = $2",
                    &[&id, &(d.round as i32), &decided_status(d.decision), &(d.timestamp as f64)],
                )
                .await?;
                let outcome = (d.outcome != 255).then_some(d.outcome as i16);
                c.execute(
                    "UPDATE market_disputes SET decision = $3::text::dispute_decision, decided_outcome_index = $4, decided_at = to_timestamp($5::float8), \
                       payout_disputer = $6::text::numeric, payout_proposer = $7::text::numeric, protocol_cut = $8::text::numeric \
                     WHERE proposal_id = (SELECT id FROM market_proposals WHERE market_id = $1 AND round = $2)",
                    &[
                        &id, &(d.round as i32), &decision_label(d.decision), &outcome, &(d.timestamp as f64),
                        &d.to_disputer.to_string(), &(d.to_reserve.saturating_sub(cut)).to_string(), &cut.to_string(),
                    ],
                )
                .await?;
                publish_lifecycle(bus, db, id, slot, serde_json::json!({ "event": "decided", "decision": decision_label(d.decision), "outcome": d.outcome }))
                    .await;
            }
            // Exit orders (spec 0019 AC-32): the sale itself is the Traded before it.
            ProgramEvent::ExitOrderPlaced(o) => {
                let id = market_id_for(db, gw, &o.market, &mut ids).await?;
                db.client()
                    .execute(
                        "INSERT INTO exit_orders (market_id, wallet_pubkey, outcome_index, direction, trigger_bps, shares, min_payout, status, payout, tx_sig, slot, updated_at) \
                         VALUES ($1, $2, $3, $4, $5, $6::text::numeric, $7::text::numeric, 'open', NULL, $8, $9, now()) \
                         ON CONFLICT (market_id, wallet_pubkey, outcome_index, direction) DO UPDATE SET \
                           trigger_bps = EXCLUDED.trigger_bps, shares = EXCLUDED.shares, min_payout = EXCLUDED.min_payout, status = 'open', \
                           payout = NULL, tx_sig = EXCLUDED.tx_sig, slot = EXCLUDED.slot, updated_at = now() \
                         WHERE COALESCE(exit_orders.slot, 0) <= EXCLUDED.slot",
                        &[&id, &o.owner.to_string(), &(o.outcome as i16), &(o.direction as i16), &(o.trigger_bps as i32),
                          &o.shares.to_string(), &o.min_payout.to_string(), &sig, &(slot as i64)],
                    )
                    .await?;
            }
            ProgramEvent::ExitOrderCancelled(o) => {
                let id = market_id_for(db, gw, &o.market, &mut ids).await?;
                close_exit_order(
                    db,
                    id,
                    &o.owner.to_string(),
                    o.outcome,
                    o.direction,
                    "cancelled",
                    None,
                    sig,
                    slot,
                )
                .await?;
            }
            ProgramEvent::ExitOrderExecuted(o) => {
                let id = market_id_for(db, gw, &o.market, &mut ids).await?;
                close_exit_order(
                    db,
                    id,
                    &o.owner.to_string(),
                    o.outcome,
                    o.direction,
                    "executed",
                    Some(o.payout),
                    sig,
                    slot,
                )
                .await?;
            }
            ProgramEvent::DisputeExpired(x) => {
                let id = market_id_for(db, gw, &x.market, &mut ids).await?;
                let c = db.client();
                c.execute(
                    "UPDATE market_proposals SET status = 'voided', finalized_at = to_timestamp($3::float8) WHERE market_id = $1 AND round = $2",
                    &[&id, &(x.round as i32), &(x.timestamp as f64)],
                )
                .await?;
                c.execute(
                    "UPDATE market_disputes SET decision = 'timed_out', decided_at = to_timestamp($3::float8), payout_disputer = $4::text::numeric, \
                       payout_proposer = $5::text::numeric, protocol_cut = 0 \
                     WHERE proposal_id = (SELECT id FROM market_proposals WHERE market_id = $1 AND round = $2)",
                    &[&id, &(x.round as i32), &(x.timestamp as f64), &x.to_disputer.to_string(), &x.to_reserve.to_string()],
                )
                .await?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decisions_map_to_the_proposal_status_and_the_reserve_cut() {
        assert_eq!(
            (decided_status(1), decision_label(1)),
            ("finalized", "upheld")
        );
        assert_eq!(
            (decided_status(2), decision_label(2)),
            ("overturned", "overturned")
        );
        assert_eq!(
            (decided_status(3), decision_label(3)),
            ("rejected", "rejected")
        );
        assert_eq!((decided_status(4), decision_label(4)), ("voided", "voided"));
        // Matches the program's split_bonds: the loser's rounded up half goes to the reserve.
        assert_eq!(protocol_cut(1, 10_000_001), 5_000_001);
        assert_eq!(protocol_cut(4, 10_000_000), 0);
        assert_eq!(hex(&[0, 255, 16]), "00ff10");
    }
}
